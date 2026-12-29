import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFile, realpath, stat } from "node:fs/promises";
import http from "node:http";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import fastify from "fastify";
import { createTargetedHost, readTargetedBuild } from "@hesperia/hosting";
import { createFastifyHost } from "@hesperia/hosting/fastify/node";

const backendPath = "/__hesperia_fastify_fixture/backend";
const supplierControlHeader = "x-hesperia-supplier-control";
const supplierOriginalMethodHeader = "x-hesperia-original-method";
const supplierOriginalUrlHeader = "x-hesperia-original-url";
const supplierReleaseHeader = "x-hesperia-supplier-release";
const supplierReleaseBody = "hesperia-supplier-release-confirmed";
const supplierProgressBody = "hesperia-supplier-progress-confirmed";
const supplierFailureMarker = "The supplier control must use an exact loopback HTTP origin";

/** @typedef {{ readonly name?: unknown; readonly version?: unknown }} PackageManifest */
/** @typedef {import("node:http").Server} NodeServer */
/** @typedef {import("node:http").ServerResponse} NodeServerResponse */
/** @typedef {{ readonly promise: Promise<void>; readonly resolve: () => void }} Deferred */
/** @typedef {{ readonly origin: string; readonly holdStarted: Deferred; readonly returned: Deferred; readonly release: () => void; readonly close: () => Promise<void>; readonly assertHealthy: () => void; readonly wasReleased: () => boolean }} SupplierControl */
/** @typedef {{ readonly status: "fulfilled"; readonly value: unknown } | { readonly status: "rejected"; readonly cause: unknown }} Outcome */

/** @returns {Deferred} */
function deferred() {
  /** @type {() => void} */
  let resolvePromise = () => undefined;
  /** @type {Promise<void>} */
  const promise = new Promise((resolvePromiseValue) => {
    resolvePromise = () => resolvePromiseValue();
  });

  return { promise, resolve: resolvePromise };
}

/** @template Value @param {Promise<Value>} promise @param {number} timeoutMs @param {string} label @returns {Promise<Value>} */
async function waitWithin(promise, timeoutMs, label) {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;

  try {
    /** @type {Promise<never>} */
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(label + " did not settle within " + timeoutMs + " ms")),
        timeoutMs,
      );
    });

    return await Promise.race([promise, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** @template Value @param {Promise<Value>} promise @returns {Promise<Outcome>} */
function observe(promise) {
  return promise.then(
    (value) => ({ status: "fulfilled", value }),
    (cause) => ({ status: "rejected", cause }),
  );
}

/** @param {string} specifier @param {string} expectedName */
async function readInstalledManifest(specifier, expectedName) {
  const entry = await realpath(fileURLToPath(import.meta.resolve(specifier)));
  let directory = dirname(entry);

  while (true) {
    try {
      /** @type {PackageManifest} */
      const manifest = JSON.parse(await readFile(join(directory, "package.json"), "utf8"));

      if (manifest.name === expectedName) return { root: directory, manifest };
    } catch (cause) {
      if (!(cause instanceof Error) || !("code" in cause) || cause.code !== "ENOENT") throw cause;
    }

    const parent = dirname(directory);

    if (parent === directory) break;
    directory = parent;
  }

  throw new TypeError("Could not find the installed " + expectedName + " package manifest");
}

/** @param {string} parent @param {string} child */
function isInside(parent, child) {
  const fromParent = relative(parent, child);

  return (
    fromParent === "" ||
    (fromParent !== ".." && !fromParent.startsWith(".." + sep) && !isAbsolute(fromParent))
  );
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param {unknown} cause @param {Set<Error>} seen */
function collectErrorMessages(cause, seen = new Set()) {
  if (!(cause instanceof Error)) return [String(cause)];
  if (seen.has(cause)) return [];
  seen.add(cause);
  const messages = [cause.message];

  if (cause instanceof AggregateError)
    for (const nested of cause.errors) messages.push(...collectErrorMessages(nested, seen));

  if ("cause" in cause && cause.cause !== undefined)
    messages.push(...collectErrorMessages(cause.cause, seen));

  return messages;
}

/** @param {NodeServer} server @returns {Promise<void>} */
function closeServer(server) {
  /** @type {Promise<void>} */
  const closing = new Promise((resolvePromise, rejectPromise) => {
    try {
      server.close((cause) => {
        if (cause) rejectPromise(cause);
        else resolvePromise();
      });
    } catch (cause) {
      rejectPromise(cause);
    }
  });

  return closing;
}

/** @returns {Promise<SupplierControl>} */
async function startSupplierControl() {
  const holdStarted = deferred();
  const returned = deferred();
  /** @type {NodeServerResponse | undefined} */
  let heldResponse;
  /** @type {{ readonly method: string; readonly url: string } | undefined} */
  let holdRequest;
  /** @type {{ readonly method: string; readonly url: string; readonly release: string | undefined } | undefined} */
  let returnRequest;
  /** @type {unknown[]} */
  const failures = [];
  /** @type {Promise<void> | undefined} */
  let closePromise;
  let released = false;
  const server = http.createServer((request, response) => {
    if (request.method === "POST" && request.url === "/supplier/hold") {
      if (heldResponse) {
        failures.push(new TypeError("The supplier hold endpoint received more than one request"));
        response.statusCode = 409;
        response.end("duplicate supplier hold");
        return;
      }

      const originalMethod = request.headers[supplierOriginalMethodHeader];
      const originalUrl = request.headers[supplierOriginalUrlHeader];

      holdRequest = {
        method: typeof originalMethod === "string" ? originalMethod : "",
        url: typeof originalUrl === "string" ? originalUrl : "",
      };
      heldResponse = response;
      request.resume();
      holdStarted.resolve();
      return;
    }

    if (request.method === "POST" && request.url === "/supplier/returned") {
      const originalMethod = request.headers[supplierOriginalMethodHeader];
      const originalUrl = request.headers[supplierOriginalUrlHeader];
      const release = request.headers[supplierReleaseHeader];

      returnRequest = {
        method: typeof originalMethod === "string" ? originalMethod : "",
        url: typeof originalUrl === "string" ? originalUrl : "",
        release: typeof release === "string" ? release : undefined,
      };
      request.resume();
      response.statusCode = 200;
      response.end(supplierProgressBody);
      returned.resolve();
      return;
    }

    response.statusCode = 404;
    response.end("unexpected supplier control request");
  });
  const listening = once(server, "listening");

  server.listen(0, "127.0.0.1");
  await waitWithin(listening, 5_000, "The Fastify fixture supplier control listener");
  const address = server.address();

  if (!address || typeof address === "string")
    throw new TypeError("The supplier control server did not bind an IPv4 TCP listener");

  function release() {
    if (released) return;
    released = true;

    if (!heldResponse || heldResponse.writableEnded || heldResponse.destroyed)
      throw new TypeError("The supplier hold response was not available for release");

    heldResponse.statusCode = 200;
    heldResponse.end(supplierReleaseBody);
  }

  function close() {
    if (!closePromise) {
      closePromise = closeServer(server);
      void closePromise.catch(() => undefined);
    }

    return closePromise;
  }

  function assertHealthy() {
    if (failures.length) throw new AggregateError(failures, "The supplier control service failed");
    assert.deepEqual(holdRequest, { method: "GET", url: "http://hesperia.test/app/" });
    assert.deepEqual(returnRequest, {
      method: "GET",
      url: "http://hesperia.test/app/",
      release: supplierReleaseBody,
    });
  }

  return {
    origin: "http://127.0.0.1:" + address.port,
    holdStarted,
    returned,
    release,
    close,
    assertHealthy,
    wasReleased: () => released,
  };
}

/** @param {number} port @param {string} controlOrigin @returns {Promise<{ readonly status: number; readonly body: string }>} */
function requestHeldPage(port, controlOrigin) {
  /** @type {Promise<{ readonly status: number; readonly body: string }>} */
  const result = new Promise((resolvePromise, rejectPromise) => {
    const request = http.get(
      {
        hostname: "127.0.0.1",
        port,
        path: "/app/",
        headers: {
          host: "hesperia.test",
          accept: "text/html",
          [supplierControlHeader]: controlOrigin,
        },
      },
      (response) => {
        /** @type {Buffer[]} */
        const chunks = [];

        response.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
        response.once("error", rejectPromise);
        response.once("end", () =>
          resolvePromise({
            status: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );

    request.once("error", rejectPromise);
  });

  return result;
}

/**
 * Run one real Fastify supplier hold with the requested shutdown initiator.
 * @param {Awaited<ReturnType<typeof readTargetedBuild>>} captured - The public captured Node build.
 * @param {"application" | "hosting"} initiator - Which public close surface starts shutdown.
 * @param {boolean} includePublicRequests - Whether to exercise SSR and the Fastify JSON route first.
 */
async function runSupplierCloseProbe(captured, initiator, includePublicRequests = false) {
  const resource = await createTargetedHost(captured);

  if (resource.kind !== "server")
    throw new TypeError("The captured Node/fetch build did not create a server resource");

  const app = fastify({ logger: false });
  /** @type {WeakMap<import("node:http").IncomingMessage, { readonly request: import("node:http").IncomingMessage; readonly response: import("node:http").ServerResponse }>} */
  const pairs = new WeakMap();
  /** @type {{ readonly faultDocument: { readonly status: number; readonly contentType: string | null; readonly bodySha256: string; readonly nativeHandlerObserved: boolean; readonly redirected: boolean }; readonly frontend: { readonly status: number; readonly includesMarker: boolean }; readonly backend: { readonly status: number; readonly body: { readonly source: string; readonly count: number }; readonly sameRequest: boolean; readonly sameResponse: boolean } } | undefined} */
  let publicRequests;
  let faultHandlerObserved = false;

  if (includePublicRequests) {
    app.addHook("onError", (request, _reply, _cause, done) => {
      if (request.raw.url === "/app/fault") faultHandlerObserved = true;
      done();
    });
    app.addHook("onRequest", (request, reply, done) => {
      if (request.raw.url === backendPath)
        pairs.set(request.raw, { request: request.raw, response: reply.raw });

      done();
    });
    app.post(backendPath, async (request, reply) => {
      const payload = request.body;

      if (!isRecord(payload) || payload.source !== "native-framework-body" || payload.count !== 7)
        return reply.code(400).send({ error: "Fastify did not parse the expected JSON body" });

      const observed = pairs.get(request.raw);

      return reply.send({
        source: payload.source,
        count: payload.count,
        sameRequest: observed?.request === request.raw,
        sameResponse: observed?.response === reply.raw,
      });
    });
  }

  const host = createFastifyHost(resource, app);
  const preCloseReached = deferred();

  app.addHook("preClose", (done) => {
    preCloseReached.resolve();
    done();
  });
  const supplier = await startSupplierControl();
  let closeStarted = false;
  /** @type {Promise<{ readonly status: number; readonly body: string }> | undefined} */
  let heldRequest;

  try {
    const serverClosed = once(app.server, "close");

    void serverClosed.catch(() => undefined);
    const origin = await app.listen({ port: 0, host: "127.0.0.1" });
    const address = app.server.address();

    if (!address || typeof address === "string")
      throw new TypeError("Fastify did not expose its bound IPv4 TCP listener");

    if (includePublicRequests) {
      const frontendResponse = await fetch(new URL("/app/", origin), {
        headers: { accept: "text/html" },
      });
      const frontendText = await frontendResponse.text();

      assert.equal(frontendResponse.status, 200);
      assert(frontendText.includes("EXPRESS_INSTALLED_HOST_MARKER"));

      const faultResponse = await fetch(new URL("/app/fault", origin), {
        headers: { accept: "text/html" },
      });
      const faultBytes = new Uint8Array(await faultResponse.arrayBuffer());

      const faultDocument = {
        status: faultResponse.status,
        contentType: faultResponse.headers.get("content-type"),
        bodySha256: createHash("sha256").update(faultBytes).digest("hex"),
        nativeHandlerObserved: faultHandlerObserved,
        redirected: faultResponse.redirected,
      };

      const backendResponse = await fetch(new URL(backendPath, origin), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ source: "native-framework-body", count: 7 }),
      });
      const backendBody = await backendResponse.json();

      assert.equal(backendResponse.status, 200);
      assert.deepEqual(backendBody, {
        source: "native-framework-body",
        count: 7,
        sameRequest: true,
        sameResponse: true,
      });
      publicRequests = {
        faultDocument,
        frontend: { status: frontendResponse.status, includesMarker: true },
        backend: {
          status: backendResponse.status,
          body: { source: backendBody.source, count: backendBody.count },
          sameRequest: backendBody.sameRequest,
          sameResponse: backendBody.sameResponse,
        },
      };
    }

    heldRequest = requestHeldPage(address.port, supplier.origin);
    void heldRequest.catch(() => undefined);
    await waitWithin(supplier.holdStarted.promise, 10_000, "The Fastify page supplier hold");

    /** @type {Promise<Outcome> | undefined} */
    let closeOutcomePromise;
    /** @type {Promise<void> | undefined} */
    let hostingClose;
    /** @type {Promise<void> | undefined} */
    let repeatedHostingClose;

    if (initiator === "application") {
      const applicationClose = app.close();

      closeStarted = true;
      closeOutcomePromise = observe(applicationClose);
    } else {
      hostingClose = host.close();
      closeStarted = true;
      repeatedHostingClose = host.close();
      assert.strictEqual(repeatedHostingClose, hostingClose);
      closeOutcomePromise = observe(hostingClose);
    }

    await waitWithin(preCloseReached.promise, 5_000, "Fastify preClose hook observation");

    if (!closeOutcomePromise)
      throw new TypeError("The selected close path did not return an observable promise");

    let closeSettled = false;
    const closeOutcomeObserved = closeOutcomePromise.then((outcome) => {
      closeSettled = true;
      return outcome;
    });

    await new Promise((resolvePromise) => setImmediate(resolvePromise));
    const pendingBeforeRelease = !closeSettled;

    assert(
      pendingBeforeRelease,
      initiator + " close settled before the configured supplier was released",
    );

    supplier.release();
    await waitWithin(supplier.returned.promise, 10_000, "The supplier post-body progress request");
    supplier.assertHealthy();

    const closeOutcome = await waitWithin(closeOutcomeObserved, 20_000, initiator + " close");

    if (closeOutcome.status !== "fulfilled") throw closeOutcome.cause;
    await waitWithin(serverClosed, 5_000, "Fastify native server close event");

    if (heldRequest) {
      const heldResponse = await waitWithin(heldRequest, 5_000, "The held Fastify page response");

      assert.equal(heldResponse.status, 200);
      assert(heldResponse.body.includes("EXPRESS_INSTALLED_HOST_MARKER"));
    }

    await supplier.close();

    const closeResult = {
      pendingBeforeRelease,
      returnedObserved: closeOutcome.status === "fulfilled",
      serverClosed: !app.server.listening,
      ...(initiator === "hosting"
        ? { cachedClosePromise: hostingClose === repeatedHostingClose }
        : {}),
    };

    return { publicRequests, close: closeResult };
  } finally {
    if (!supplier.wasReleased()) {
      try {
        await waitWithin(supplier.holdStarted.promise, 1_000, "The supplier hold before cleanup");
        supplier.release();
      } catch {
        // Continue cleanup when the supplier request never reached its hold endpoint.
      }
    }

    if (!closeStarted) {
      try {
        if (initiator === "application") await app.close();
        else await host.close();
      } catch {
        // Preserve the probe failure while starting framework and Host cleanup.
      }
    }

    try {
      await host.close();
    } catch {
      // The probe observes close failures on its primary path.
    }

    if (heldRequest)
      await waitWithin(heldRequest, 5_000, "The held Fastify page cleanup").catch(() => undefined);

    try {
      await supplier.close();
    } catch {
      // Preserve the primary probe result.
    }
  }
}

/** @param {Awaited<ReturnType<typeof readTargetedBuild>>} captured */
async function runHostFailureProbe(captured) {
  const resource = await createTargetedHost(captured);

  if (resource.kind !== "server")
    throw new TypeError(
      "The captured Node/fetch build did not create a server resource for the Host failure probe",
    );

  const app = fastify({ logger: false });
  /** @type {unknown[]} */
  const nativeFailures = [];

  app.setErrorHandler((cause, _request, reply) => {
    nativeFailures.push(cause);
    return reply.code(500).send({
      handledBy: "fastify-error-handler",
      messages: collectErrorMessages(cause),
    });
  });
  const preCloseReached = deferred();
  const host = createFastifyHost(resource, app);

  app.addHook("preClose", (done) => {
    preCloseReached.resolve();
    done();
  });

  try {
    const serverClosed = once(app.server, "close");

    void serverClosed.catch(() => undefined);
    const origin = await app.listen({ port: 0, host: "127.0.0.1" });
    const response = await fetch(new URL("/app/", origin), {
      headers: { accept: "text/html", [supplierControlHeader]: "http://127.0.0.1" },
    });
    /** @type {{ readonly handledBy?: unknown; readonly messages?: unknown }} */
    const body = await response.json();
    const responseMessages = Array.isArray(body.messages) ? body.messages : [];

    assert.equal(response.status, 500);
    assert.equal(body.handledBy, "fastify-error-handler");
    assert(responseMessages.includes(supplierFailureMarker));

    const applicationClose = app.close();
    const appCloseOutcomePromise = observe(applicationClose);

    await waitWithin(
      preCloseReached.promise,
      5_000,
      "Fastify preClose hook observation after the Host failure",
    );
    const hostCloseOutcomePromise = observe(host.close());
    const [appCloseOutcome, hostCloseOutcome] = await Promise.all([
      waitWithin(appCloseOutcomePromise, 20_000, "Fastify close after the Host supplier rejection"),
      waitWithin(
        hostCloseOutcomePromise,
        20_000,
        "Hosting close after the Host supplier rejection",
      ),
    ]);

    await waitWithin(serverClosed, 5_000, "Fastify server close after the Host supplier rejection");

    assert(
      appCloseOutcome.status === "rejected" &&
        collectErrorMessages(appCloseOutcome.cause).includes(supplierFailureMarker),
      "Fastify application close must observe the retained Host supplier rejection",
    );
    const cleanupFailureRetained =
      hostCloseOutcome.status === "rejected" &&
      collectErrorMessages(hostCloseOutcome.cause).includes(supplierFailureMarker);

    return {
      status: response.status,
      nativeHandlerObserved: nativeFailures.some((cause) =>
        collectErrorMessages(cause).includes(supplierFailureMarker),
      ),
      cleanupFailureRetained,
      serverClosed: !app.server.listening,
    };
  } finally {
    try {
      await app.close();
    } catch {
      // The close result is already observed on the main failure path.
    }

    try {
      await host.close();
    } catch {
      // The Host failure probe retains the original cleanup failure in its result.
    }
  }
}

async function main() {
  const [buildArgument, expectedHostingVersion, expectedModuleRootArgument] = process.argv.slice(2);

  if (!buildArgument || !expectedHostingVersion || !expectedModuleRootArgument)
    throw new TypeError(
      "Expected build directory, Hosting version, and Node module root arguments",
    );

  if (!isAbsolute(buildArgument) || !isAbsolute(expectedModuleRootArgument))
    throw new TypeError("The build directory and module root arguments must be absolute paths");

  const buildDirectory = resolve(buildArgument);
  const expectedModuleRoot = await realpath(resolve(expectedModuleRootArgument));

  if (!(await stat(buildDirectory)).isDirectory())
    throw new TypeError("The completed build path must be a directory");

  const [hostingPackage, fastifyPackage] = await Promise.all([
    readInstalledManifest("@hesperia/hosting", "@hesperia/hosting"),
    readInstalledManifest("fastify", "fastify"),
  ]);

  assert.equal(hostingPackage.manifest.version, expectedHostingVersion);
  assert.equal(fastifyPackage.manifest.version, "5.12.4");

  const publicEntries = await Promise.all([
    realpath(fileURLToPath(import.meta.resolve("@hesperia/hosting"))),
    realpath(fileURLToPath(import.meta.resolve("@hesperia/hosting/fastify/node"))),
  ]);

  for (const entry of [...publicEntries, fastifyPackage.root])
    if (!isInside(expectedModuleRoot, entry))
      throw new TypeError(
        "The installed Hosting and Fastify public imports resolved outside the admitted module root",
      );

  for (const entry of publicEntries)
    if (!isInside(hostingPackage.root, entry))
      throw new TypeError("The installed Hosting public imports resolved outside one package root");

  const captured = await readTargetedBuild(buildDirectory);

  if (!("control" in captured) || captured.control.kind !== "server")
    throw new TypeError("The completed capture must contain a targeted server build");

  const target = captured.control.productionTarget.declaration;

  if (target.runtime !== "node" || target.profile !== "fetch")
    throw new TypeError("The completed capture must select the Node/fetch profile");

  const applicationProbe = await runSupplierCloseProbe(captured, "application", true);

  if (!applicationProbe.publicRequests)
    throw new TypeError("The Fastify public request probe did not return its route observations");

  const hostingProbe = await runSupplierCloseProbe(captured, "hosting");
  const hostFailure = await runHostFailureProbe(captured);

  return {
    framework: "fastify",
    nodeVersion: process.version,
    hostingVersion: hostingPackage.manifest.version,
    versions: { fastify: fastifyPackage.manifest.version },
    target,
    ...applicationProbe.publicRequests,
    applicationClose: applicationProbe.close,
    hostingClose: hostingProbe.close,
    hostFailure,
  };
}

main().then(
  (result) => process.stdout.write(JSON.stringify(result) + "\n"),
  (cause) => {
    const detail = cause instanceof Error ? (cause.stack ?? cause.message) : String(cause);

    process.stderr.write(detail + "\n");
    process.exitCode = 1;
  },
);
