import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { once } from "node:events";
import { writeSync } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import http from "node:http";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Elysia, t } from "elysia";
import { createTargetedHost, readTargetedBuild } from "@hesperia/hosting";
import { createElysiaBunHost } from "@hesperia/hosting/elysia/bun";

const backendPath = "/app/__hesperia_elysia_fixture/backend";
const backendResponseHeader = "x-hesperia-elysia-backend";
const supplierControlHeader = "x-hesperia-supplier-control";
const supplierOriginalMethodHeader = "x-hesperia-original-method";
const supplierOriginalUrlHeader = "x-hesperia-original-url";
const supplierReleaseHeader = "x-hesperia-supplier-release";
const supplierReleaseBody = "hesperia-supplier-release-confirmed";
const supplierProgressBody = "hesperia-supplier-progress-confirmed";
const routeFailureMarker = "EXPRESS_HOST_ROUTE_FAILURE_MARKER";
const supplierFailureMessage = "The supplier control must use an exact loopback HTTP origin";
const cleanupControlHeader = "x-hesperia-fixture-request-cleanup";
const cleanupFailureMarker = "INSTALLED_HOST_DATA_DETACH_FAILURE_MARKER";
const pageMarker = "EXPRESS_INSTALLED_HOST_MARKER";

let phaseCount = 0;

/** @param {string} phase */
function reportPhase(phase) {
  if (phaseCount >= 96) return;

  phaseCount++;

  try {
    writeSync(2, "[hesperia-elysia-phase] " + phase + "\n");
  } catch {
    // A diagnostic write must preserve the original fixture outcome.
  }
}

/** @typedef {{ readonly name?: unknown; readonly version?: unknown }} PackageManifest */
/** @typedef {import("node:http").ClientRequest} NodeClientRequest */
/** @typedef {Extract<Awaited<ReturnType<typeof readTargetedBuild>>, { readonly control: { readonly kind: "server" } }>} ServerCapture */
/** @typedef {Extract<Awaited<ReturnType<typeof createTargetedHost>>, { readonly kind: "server" }>} ServerResource */
/** @typedef {import("elysia").AnyElysia} ElysiaApplication */
/** @typedef {NonNullable<ElysiaApplication["server"]>} ElysiaServer */
/** @typedef {{ readonly promise: Promise<void>; readonly resolve: () => void; readonly reject: (cause: unknown) => void }} Deferred */
/** @typedef {{ readonly distinctResponse: boolean; readonly distinctBody: boolean; readonly status: number; readonly contentType: string | null; readonly routeHeader: string | null }} ProjectedBackendResponse */
/**
 * @typedef {object} SupplierGate
 * @property {string} origin
 * @property {Promise<void>} holdStarted
 * @property {Promise<void>} returned
 * @property {() => void} release
 * @property {() => Promise<void>} close
 * @property {() => { readonly hold: { readonly method: string; readonly url: string } | undefined; readonly returned: { readonly method: string; readonly url: string; readonly release: string | undefined } | undefined; readonly failures: readonly string[] }} snapshot
 */
/**
 * @typedef {object} RunningApplication
 * @property {ServerResource} resource
 * @property {ReturnType<typeof createElysiaBunHost>} host
 * @property {ElysiaApplication} application
 * @property {ElysiaServer} server
 * @property {string} origin
 * @property {Deferred} stopped
 * @property {unknown[]} nativeErrors
 * @property {() => { readonly sameRequest: boolean; readonly sameMappedResponse: boolean; readonly projected: ProjectedBackendResponse | undefined }} observeBackend
 * @property {Deferred} requestSignalAborted
 */
/**
 * @typedef {object} HttpResponse
 * @property {number} status
 * @property {string} body
 * @property {import("node:http").IncomingHttpHeaders} headers
 */
/**
 * @typedef {object} StartedHttpRequest
 * @property {NodeClientRequest} client
 * @property {Promise<HttpResponse>} response
 * @property {Promise<void>} closed
 */

/** @returns {Deferred} */
function deferred() {
  /** @type {() => void} */
  let resolvePromise = () => undefined;
  /** @type {(cause: unknown) => void} */
  let rejectPromise = () => undefined;
  /** @type {Promise<void>} */
  const promise = new Promise((resolve, reject) => {
    resolvePromise = () => resolve();
    rejectPromise = (cause) => reject(cause);
  });

  return { promise, resolve: resolvePromise, reject: rejectPromise };
}

/**
 * @template Value
 * @param {Promise<Value>} promise
 * @returns {Promise<{ readonly status: "fulfilled"; readonly value: Value } | { readonly status: "rejected"; readonly cause: unknown }>}
 */
async function settle(promise) {
  try {
    return { status: "fulfilled", value: await promise };
  } catch (cause) {
    return { status: "rejected", cause };
  }
}

/**
 * @template Value
 * @param {Promise<Value>} promise
 * @param {number} timeoutMs
 * @param {string} label
 * @returns {Promise<Value>}
 */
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

/** @param {Promise<unknown>} promise @param {number} observationMs @returns {Promise<boolean>} */
async function isPendingAfterTurn(promise, observationMs = 0) {
  let settled = false;

  void promise.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );

  await new Promise((resolve) => setTimeout(resolve, observationMs));

  return !settled;
}

/** @param {unknown} cause @param {Set<unknown>} seen @returns {string[]} */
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

/**
 * @param {{ readonly status: "fulfilled"; readonly value: unknown } | { readonly status: "rejected"; readonly cause: unknown } | { readonly status: "pending"; readonly cause: unknown }} outcome
 * @returns {{ readonly status: "fulfilled" | "rejected" | "pending"; readonly messages: readonly string[] }}
 */
function summarizeOutcome(outcome) {
  if (outcome.status === "fulfilled") return { status: "fulfilled", messages: [] };

  return { status: outcome.status, messages: collectErrorMessages(outcome.cause) };
}

/** @param {string} parent @param {string} child @param {string} label */
function assertWithin(parent, child, label) {
  const pathFromParent = relative(parent, child);

  if (
    pathFromParent === ".." ||
    pathFromParent.startsWith(".." + sep) ||
    isAbsolute(pathFromParent)
  )
    throw new TypeError(label + " resolved outside the selected module root");
}

/**
 * @param {string} specifier
 * @param {string} expectedName
 * @param {string} expectedModuleRoot
 * @returns {Promise<{ readonly root: string; readonly manifest: PackageManifest }>}
 */
async function readInstalledManifest(specifier, expectedName, expectedModuleRoot) {
  const entry = await realpath(fileURLToPath(import.meta.resolve(specifier)));

  assertWithin(expectedModuleRoot, entry, specifier);
  let directory = dirname(entry);

  while (true) {
    try {
      /** @type {PackageManifest} */
      const manifest = JSON.parse(await readFile(join(directory, "package.json"), "utf8"));

      if (manifest.name === expectedName) {
        assertWithin(expectedModuleRoot, directory, expectedName);
        return { root: directory, manifest };
      }
    } catch (cause) {
      if (!(cause instanceof Error) || !("code" in cause) || cause.code !== "ENOENT") throw cause;
    }

    const parent = dirname(directory);

    if (parent === directory) break;

    directory = parent;
  }

  throw new TypeError("Could not find the installed " + expectedName + " package manifest");
}

/**
 * @param {Awaited<ReturnType<typeof readTargetedBuild>>} capture
 * @returns {capture is ServerCapture}
 */
function isServerCapture(capture) {
  return "control" in capture && capture.control.kind === "server";
}

/**
 * Load one exact production server capture and select its actual SSR delivery plan.
 * @param {string} directory
 * @param {"complete" | "progressive"} delivery
 * @returns {Promise<{ readonly capture: ServerCapture; readonly selectedPage: ServerCapture["control"]["hosting"]["serverPages"][number] | undefined }>}
 */
async function readServerCapture(directory, delivery) {
  const buildDirectory = await realpath(directory);

  if (!(await stat(buildDirectory)).isDirectory())
    throw new TypeError("A captured Elysia build directory must be a directory");

  const capture = await readTargetedBuild(buildDirectory);

  if (!isServerCapture(capture))
    throw new TypeError("The Elysia fixture requires a captured server build");

  const binding = capture.control.productionTarget;

  if (
    binding.descriptorIdentity !== "hesperia.target/bun-elysia/1" ||
    binding.declaration.version !== 1 ||
    binding.declaration.runtime !== "bun" ||
    binding.declaration.profile !== "elysia"
  )
    throw new TypeError("The captured build does not select the Bun/Elysia target");

  const selectedPage = capture.control.hosting.serverPages.find(
    (page) => page.projection.producer === "ssr" && page.projection.delivery === delivery,
  );

  return { capture, selectedPage };
}

/**
 * Start a real Elysia application around one captured Hosting resource.
 * @param {ServerCapture} capture
 * @param {{ readonly observeSupplierAbort?: boolean }} [options]
 * @returns {Promise<RunningApplication>}
 */
async function createRunningApplication(capture, options = {}) {
  const resource = await createTargetedHost(capture);

  if (resource.kind !== "server")
    throw new TypeError("The Bun/Elysia capture did not create a server resource");

  const application = new Elysia();
  const started = deferred();
  const stopped = deferred();
  const requestSignalAborted = deferred();
  /** @type {unknown[]} */
  const nativeErrors = [];
  /** @type {Request | undefined} */
  let backendRequest;
  /** @type {Response | undefined} */
  let backendResponse;
  /** @type {Response | undefined} */
  let mappedBackendResponse;
  /** @type {ProjectedBackendResponse | undefined} */
  let projectedBackendResponse;
  let sameRequest = false;

  // Observe public Elysia lifecycle callbacks before the adapter adds its Host-owned onStop join.
  application.onStart((startedApplication) => {
    if (!startedApplication.server) {
      started.reject(new TypeError("Elysia onStart did not expose its live Bun server"));
      return;
    }

    started.resolve();
  });
  application.onStop(() => stopped.resolve());

  application.onError((context) => {
    const { error } = context;

    nativeErrors.push(error);
    context.set.status = 500;

    return new Response(JSON.stringify({ messages: collectErrorMessages(error) }), {
      status: 500,
      headers: { "content-type": "application/json" },
    });
  });

  application.post(backendPath, { body: t.Object({ count: t.Number() }) }, ({ request, body }) => {
    backendRequest = request;
    const response = new Response(
      JSON.stringify({ source: "native-framework-body", count: body.count }),
      { headers: { "content-type": "application/json", [backendResponseHeader]: "route" } },
    );

    backendResponse = response;

    return response;
  });

  application.wrap((fetch) => async (request, ...args) => {
    const url = new URL(request.url);

    if (
      options.observeSupplierAbort &&
      url.pathname === "/app/" &&
      request.headers.has(supplierControlHeader)
    )
      request.signal.addEventListener("abort", () => requestSignalAborted.resolve(), {
        once: true,
      });

    const response = await fetch(request, ...args);

    if (url.pathname === backendPath) {
      sameRequest = request === backendRequest;

      if (mappedBackendResponse) {
        const mappedBody = mappedBackendResponse.body;
        const publishedBody = response.body;

        projectedBackendResponse = {
          distinctResponse: response !== mappedBackendResponse,
          distinctBody:
            mappedBody !== null && publishedBody !== null && publishedBody !== mappedBody,
          status: response.status,
          contentType: response.headers.get("content-type"),
          routeHeader: response.headers.get(backendResponseHeader),
        };
      }
    }

    return response;
  });

  const host = createElysiaBunHost(resource, application);

  // Elysia applies the later wrapper inside Hosting, before Runtime projects the final body.
  application.wrap((fetch) => (request, ...args) => {
    if (new URL(request.url).pathname !== backendPath) return fetch(request, ...args);

    const response = fetch(request, ...args);

    if (response instanceof Response) {
      mappedBackendResponse = response;

      return response;
    }

    // Register the observer before Hosting receives the original fetch promise.
    void response.then(
      (mapped) => {
        mappedBackendResponse = mapped;
      },
      () => undefined,
    );

    return response;
  });

  reportPhase("listener-start");

  try {
    application.listen({ hostname: "127.0.0.1", port: 0 });
    await waitWithin(started.promise, 15_000, "The Elysia native listener startup");
  } catch (cause) {
    try {
      reportPhase("startup-cleanup");

      await waitWithin(host.close(), 5_000, "Elysia startup cleanup");
    } catch {
      // Preserve the original startup failure.
    }

    throw cause;
  }

  const server = host.server;

  if (!server) throw new TypeError("The Elysia Hosting integration did not expose its live server");

  return {
    resource,
    host,
    application,
    server,
    origin: server.url.origin,
    stopped,
    nativeErrors,
    observeBackend: () => ({
      sameRequest,
      sameMappedResponse:
        backendResponse !== undefined && mappedBackendResponse === backendResponse,
      projected: projectedBackendResponse,
    }),
    requestSignalAborted,
  };
}

/** @param {string} origin @returns {Promise<boolean>} */
async function refusesFreshConnection(origin) {
  return new Promise((resolve) => {
    let settled = false;
    /** @param {boolean} refused */
    const finish = (refused) => {
      if (settled) return;

      settled = true;
      resolve(refused);
    };

    const request = http.get(new URL(origin), { agent: false }, (response) => {
      response.resume();
      finish(false);
    });

    request.setTimeout(1_000, () => {
      request.destroy();
      finish(false);
    });
    request.once("error", (cause) => {
      finish(
        typeof cause === "object" &&
          cause !== null &&
          "code" in cause &&
          cause.code === "ECONNREFUSED",
      );
    });
  });
}

/**
 * Confirm stop using the pre-stop server reference, the post-native onStop observation,
 * Elysia's cleared server reference, and a fresh refused HTTP connection.
 * @param {RunningApplication} running
 * @returns {Promise<{ readonly serverStopped: boolean; readonly onStopObserved: boolean; readonly applicationServerCleared: boolean; readonly freshConnectionRefused: boolean }>}
 */
async function inspectServerStop(running) {
  let onStopObserved = false;

  try {
    reportPhase("on-stop");

    await waitWithin(running.stopped.promise, 5_000, "The Elysia post-native onStop hook");
    onStopObserved = true;
  } catch {
    // A missing post-native hook is recorded as an incomplete stop observation.
  }

  const applicationServerCleared = running.application.server === undefined;

  reportPhase("fresh-connection");

  const freshConnectionRefused = await refusesFreshConnection(running.origin);

  return {
    serverStopped:
      running.server !== undefined &&
      onStopObserved &&
      applicationServerCleared &&
      freshConnectionRefused,
    onStopObserved,
    applicationServerCleared,
    freshConnectionRefused,
  };
}

/**
 * Start a real loopback HTTP client request and retain its native response and close observations.
 * @param {string} url
 * @param {Record<string, string>} headers
 * @param {string} [method]
 * @param {string} [body]
 * @returns {StartedHttpRequest}
 */
function startHttpRequest(url, headers = {}, method = "GET", body) {
  /** @type {(value: HttpResponse) => void} */
  let resolveResponse = () => undefined;
  /** @type {(cause: unknown) => void} */
  let rejectResponse = () => undefined;
  /** @type {Promise<HttpResponse>} */
  const response = new Promise((resolve, reject) => {
    resolveResponse = resolve;
    rejectResponse = reject;
  });
  /** @type {() => void} */
  let resolveClosed = () => undefined;
  /** @type {Promise<void>} */
  const closed = new Promise((resolve) => {
    resolveClosed = resolve;
  });

  const client = http.request(new URL(url), { method, headers }, (incoming) => {
    /** @type {Buffer[]} */
    const chunks = [];

    incoming.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    incoming.once("error", rejectResponse);
    incoming.once("end", () => {
      resolveResponse({
        status: incoming.statusCode ?? 0,
        body: Buffer.concat(chunks).toString("utf8"),
        headers: incoming.headers,
      });
    });
  });

  client.once("error", rejectResponse);
  client.once("close", resolveClosed);
  void response.catch(() => undefined);
  client.end(body);

  return { client, response, closed };
}

/** @returns {Promise<SupplierGate>} */
async function startSupplierGate() {
  const holdStarted = deferred();
  const returned = deferred();
  /** @type {import("node:http").ServerResponse | undefined} */
  let heldResponse;
  /** @type {{ readonly method: string; readonly url: string } | undefined} */
  let holdRecord;
  /** @type {{ readonly method: string; readonly url: string; readonly release: string | undefined } | undefined} */
  let returnedRecord;
  /** @type {string[]} */
  const failures = [];
  /** @type {Promise<void> | undefined} */
  let closePromise;
  let releaseCount = 0;
  const server = http.createServer((request, response) => {
    if (request.method === "POST" && request.url === "/supplier/hold") {
      if (heldResponse) {
        failures.push("duplicate supplier hold");
        response.statusCode = 409;
        response.end("duplicate supplier hold");
        return;
      }

      const originalMethod = request.headers[supplierOriginalMethodHeader];
      const originalUrl = request.headers[supplierOriginalUrlHeader];

      holdRecord = {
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

      returnedRecord = {
        method: typeof originalMethod === "string" ? originalMethod : "",
        url: typeof originalUrl === "string" ? originalUrl : "",
        release: typeof release === "string" ? release : undefined,
      };
      request.resume();

      if (returnedRecord.release !== supplierReleaseBody)
        failures.push("supplier release token did not match its original held response");

      response.statusCode = 200;
      response.end(supplierProgressBody);
      returned.resolve();
      return;
    }

    response.statusCode = 404;
    response.end("unexpected supplier request");
  });

  const listening = once(server, "listening");

  server.listen(0, "127.0.0.1");
  await waitWithin(listening, 5_000, "The supplier control listener");
  const address = server.address();

  if (!address || typeof address === "string")
    throw new TypeError("The supplier control listener did not bind an IPv4 TCP address");

  return {
    origin: "http://127.0.0.1:" + address.port,
    holdStarted: holdStarted.promise,
    returned: returned.promise,
    release() {
      if (releaseCount > 0) return;

      releaseCount++;
      const response = heldResponse;

      if (!response) {
        failures.push("supplier release was requested before the hold response existed");
        return;
      }

      heldResponse = undefined;
      response.statusCode = 200;
      response.end(supplierReleaseBody);
    },
    close() {
      if (closePromise) return closePromise;

      closePromise = new Promise((resolve, reject) => {
        try {
          server.close((cause) => {
            if (cause) reject(cause);
            else resolve();
          });
        } catch (cause) {
          reject(cause);
        }
      });

      return closePromise;
    },
    snapshot() {
      return { hold: holdRecord, returned: returnedRecord, failures };
    },
  };
}

/**
 * @template Value
 * @param {Promise<Value>} promise
 * @param {number} timeoutMs
 * @param {string} label
 * @returns {Promise<{ readonly status: "fulfilled"; readonly value: Value } | { readonly status: "rejected"; readonly cause: unknown } | { readonly status: "pending"; readonly cause: unknown }>}
 */
async function settleWithin(promise, timeoutMs, label) {
  try {
    return await waitWithin(settle(promise), timeoutMs, label);
  } catch (cause) {
    return { status: "pending", cause };
  }
}

/**
 * Observe application.stop() while a genuine server-data-binding fetch is held by the loopback
 * supplier. The result records whether shutdown stayed pending until the actual upstream release.
 * @param {RunningApplication} running
 * @param {SupplierGate} supplier
 */
async function runApplicationClose(running, supplier) {
  const heldRequest = startHttpRequest(running.origin + "/app/", {
    [supplierControlHeader]: supplier.origin,
    accept: "text/html",
  });

  reportPhase("application-hold");

  await waitWithin(supplier.holdStarted, 15_000, "The captured data-binding supplier hold");

  reportPhase("application-stop-observe");

  const originalStop = running.application.stop();

  if (originalStop === undefined)
    throw new TypeError("The live Elysia application did not return its original stop promise");

  const stopPromise = originalStop;
  const stopObservation = settle(stopPromise);
  const pendingBeforeRelease = await isPendingAfterTurn(stopObservation, 0);

  supplier.release();

  reportPhase("application-response");

  const heldOutcome = await settleWithin(
    heldRequest.response,
    20_000,
    "The held native page response",
  );

  reportPhase("application-stop");

  const stopOutcome = await settleWithin(stopPromise, 20_000, "The original Elysia app.stop()");

  reportPhase("application-return");

  const returnedObserved = await settleWithin(
    supplier.returned,
    5_000,
    "The supplier returned endpoint",
  );
  const supplierRecord = supplier.snapshot();
  const stopped = await inspectServerStop(running);

  return {
    pendingBeforeRelease,
    returnedObserved:
      returnedObserved.status === "fulfilled" &&
      supplierRecord.returned !== undefined &&
      supplierRecord.failures.length === 0,
    heldStatus: heldOutcome.status === "fulfilled" ? heldOutcome.value.status : null,
    heldIncludesMarker:
      heldOutcome.status === "fulfilled" && heldOutcome.value.body.includes(pageMarker),
    stopStatus: summarizeOutcome(stopOutcome).status,
    stopMessages: summarizeOutcome(stopOutcome).messages,
    serverStopped: stopped.serverStopped,
    serverClosed: stopped.serverStopped,
    onStopObserved: stopped.onStopObserved,
    applicationServerCleared: stopped.applicationServerCleared,
    freshConnectionRefused: stopped.freshConnectionRefused,
  };
}

/**
 * Start Hosting close while a genuine server-data-binding fetch is held. The two close calls
 * must return the same promise, and the actual native listener must stay pending until release.
 * @param {RunningApplication} running
 * @param {SupplierGate} supplier
 */
async function runHostingClose(running, supplier) {
  const heldRequest = startHttpRequest(running.origin + "/app/", {
    [supplierControlHeader]: supplier.origin,
    accept: "text/html",
  });

  reportPhase("hosting-hold");

  await waitWithin(supplier.holdStarted, 15_000, "The captured data-binding supplier hold");

  reportPhase("hosting-close-observe");

  const closePromise = running.host.close();
  const repeatedClosePromise = running.host.close();
  const closeObservation = settle(closePromise);
  const pendingBeforeRelease = await isPendingAfterTurn(closeObservation, 0);

  supplier.release();

  reportPhase("hosting-response");

  const heldOutcome = await settleWithin(
    heldRequest.response,
    20_000,
    "The held native page response",
  );

  reportPhase("hosting-close");

  const closeOutcome = await settleWithin(closePromise, 20_000, "The Hosting close operation");

  reportPhase("hosting-return");

  const returnedObserved = await settleWithin(
    supplier.returned,
    5_000,
    "The supplier returned endpoint",
  );
  const supplierRecord = supplier.snapshot();
  const stopped = await inspectServerStop(running);
  const closeSummary = summarizeOutcome(closeOutcome);
  const heldResponse = heldOutcome.status === "fulfilled" ? heldOutcome.value : undefined;
  const heldStatus = heldResponse?.status ?? null;
  const heldIncludesMarker = heldResponse?.body.includes(pageMarker) ?? false;

  return {
    cachedClosePromise: repeatedClosePromise === closePromise,
    pendingBeforeRelease,
    returnedObserved:
      returnedObserved.status === "fulfilled" &&
      supplierRecord.returned !== undefined &&
      supplierRecord.failures.length === 0,
    heldStatus,
    heldIncludesMarker,
    heldFailure:
      heldStatus === 200 && heldIncludesMarker
        ? undefined
        : {
            outcome: heldOutcome.status,
            status: heldStatus,
            contentType: heldResponse?.headers["content-type"] ?? null,
            bodyPrefix: heldResponse?.body.slice(0, 2_048) ?? null,
            messages: summarizeOutcome(heldOutcome)
              .messages.slice(0, 8)
              .map((message) => message.slice(0, 512)),
            nativeErrors: running.nativeErrors
              .slice(0, 8)
              .flatMap((cause) => collectErrorMessages(cause))
              .slice(0, 8)
              .map((message) => message.slice(0, 512)),
          },
    closeStatus: closeSummary.status,
    closeMessages: closeSummary.messages,
    serverStopped: stopped.serverStopped,
    serverClosed: stopped.serverStopped,
    onStopObserved: stopped.onStopObserved,
    applicationServerCleared: stopped.applicationServerCleared,
    freshConnectionRefused: stopped.freshConnectionRefused,
  };
}

/**
 * Record a physical native connection refusal after the actual Elysia onStop observation.
 * @param {RunningApplication} running
 * @returns {Promise<void>}
 */
async function cleanupRunningApplication(running) {
  try {
    reportPhase("application-cleanup");

    await waitWithin(running.host.close(), 8_000, "Elysia Hosting cleanup");
  } catch (cause) {
    process.stderr.write(JSON.stringify({ elysiaCleanup: collectErrorMessages(cause) }) + "\n");
  }
}

/** @param {SupplierGate} supplier */
async function cleanupSupplier(supplier) {
  try {
    supplier.release();
  } catch {
    // The actual hold record, if any, remains the source of release state.
  }

  try {
    reportPhase("supplier-cleanup");

    await waitWithin(supplier.close(), 5_000, "Supplier control cleanup");
  } catch (cause) {
    process.stderr.write(JSON.stringify({ supplierCleanup: collectErrorMessages(cause) }) + "\n");
  }
}

/**
 * Parse a committed progressive frame from the actual response HTML.
 * @param {string} html
 */
function inspectProgressiveFrame(html) {
  const frameMatch =
    /<script type="application\/json" data-hesperia-progressive-frame="(\d+)" data-hesperia-progressive-response="([^"]+)">([\s\S]*?)<\/script>/.exec(
      html,
    );

  if (!frameMatch)
    return { hasProgressiveRecord: false, matchingCommit: false, kind: null, sequence: null };

  let frame;

  try {
    frame = JSON.parse(frameMatch[3]);
  } catch {
    return { hasProgressiveRecord: false, matchingCommit: false, kind: null, sequence: null };
  }

  const matchingCommit = [
    ...html.matchAll(
      /<template data-hesperia-progressive-commit="(\d+)" data-hesperia-progressive-response="([^"]+)"><\/template>/g,
    ),
  ].some((match) => match[1] === frameMatch[1] && match[2] === frameMatch[2]);
  const validFrame =
    typeof frame === "object" &&
    frame !== null &&
    frame.kind === "shell" &&
    frame.version === 2 &&
    frame.sequence === Number(frameMatch[1]) &&
    frame.responseIdentity === frameMatch[2];

  return {
    hasProgressiveRecord: validFrame && matchingCommit,
    matchingCommit,
    kind: typeof frame === "object" && frame !== null && "kind" in frame ? frame.kind : null,
    sequence:
      typeof frame === "object" && frame !== null && "sequence" in frame ? frame.sequence : null,
  };
}

async function run() {
  const [
    completeBuildArgument,
    expectedHostingVersion,
    moduleRootArgument,
    progressiveBuildArgument,
  ] = process.argv.slice(2);

  if (
    !completeBuildArgument ||
    !expectedHostingVersion ||
    !moduleRootArgument ||
    !progressiveBuildArgument
  )
    throw new TypeError(
      "Expected complete build, Hosting version, module root, and progressive build",
    );

  if (typeof Bun === "undefined" || Bun.version !== "1.4.4")
    throw new TypeError("The Elysia fixture requires Bun 1.4.4");

  reportPhase("installed-packages");

  const moduleRoot = await realpath(moduleRootArgument);
  const [hostingPackage, elysiaPackage, edenPackage] = await Promise.all([
    readInstalledManifest("@hesperia/hosting", "@hesperia/hosting", moduleRoot),
    readInstalledManifest("elysia", "elysia", moduleRoot),
    readInstalledManifest("@elysia/eden", "@elysia/eden", moduleRoot),
  ]);

  assert.equal(hostingPackage.manifest.version, expectedHostingVersion);
  assert.equal(elysiaPackage.manifest.version, "2.0.0-rc.1");
  assert.equal(edenPackage.manifest.version, "2.0.0-rc.1");

  for (const specifier of [
    "@hesperia/hosting",
    "@hesperia/hosting/elysia/bun",
    "elysia",
    "@elysia/eden",
  ]) {
    const entry = await realpath(fileURLToPath(import.meta.resolve(specifier)));

    assertWithin(moduleRoot, entry, specifier);
  }

  reportPhase("captures");

  const [
    { capture: completeCapture, selectedPage: completePage },
    { capture: progressiveCapture, selectedPage: progressivePage },
  ] = await Promise.all([
    readServerCapture(completeBuildArgument, "complete"),
    readServerCapture(progressiveBuildArgument, "progressive"),
  ]);

  const completeTarget = completeCapture.control.productionTarget.declaration;
  const progressiveTarget = progressiveCapture.control.productionTarget.declaration;
  /** @type {RunningApplication[]} */
  const applications = [];
  /** @type {SupplierGate[]} */
  const suppliers = [];

  try {
    reportPhase("complete-start");

    const main = await createRunningApplication(completeCapture);

    applications.push(main);

    reportPhase("frontend-fetch");

    const frontendResponse = await fetch(main.origin + "/app/", {
      headers: { accept: "text/html" },
    });

    reportPhase("frontend-body");

    const frontendBody = await frontendResponse.text();

    reportPhase("backend-post");

    const backendRequest = startHttpRequest(
      main.origin + backendPath,
      { accept: "application/json", "content-type": "application/json" },
      "POST",
      JSON.stringify({ count: 7 }),
    );
    const backendOutcome = await settleWithin(
      backendRequest.response,
      10_000,
      "The native Elysia JSON POST route",
    );
    const backendText = backendOutcome.status === "fulfilled" ? backendOutcome.value.body : "";
    let backendBody = backendText;

    try {
      backendBody = JSON.parse(backendText);
    } catch {
      // Preserve the actual non-JSON response body in the result.
    }

    const backendObservation = main.observeBackend();
    const backendHeaders =
      backendOutcome.status === "fulfilled" ? backendOutcome.value.headers : undefined;

    reportPhase("application-supplier");

    const applicationCloseSupplier = await startSupplierGate();

    suppliers.push(applicationCloseSupplier);
    const applicationClose = await runApplicationClose(main, applicationCloseSupplier);

    reportPhase("hosting-supplier");

    const hostingCloseSupplier = await startSupplierGate();

    suppliers.push(hostingCloseSupplier);

    reportPhase("hosting-start");

    const hostingCloseApp = await createRunningApplication(completeCapture);

    applications.push(hostingCloseApp);
    const hostingClose = await runHostingClose(hostingCloseApp, hostingCloseSupplier);

    /** @param {string} pathname @param {Record<string, string>} [headers] */
    const probeFailure = async (pathname, headers = {}) => {
      reportPhase("failure-start");

      const running = await createRunningApplication(completeCapture);

      applications.push(running);

      reportPhase("failure-fetch");

      const response = await fetch(running.origin + pathname, {
        headers: { accept: "text/html", ...headers },
      });

      reportPhase("failure-body");

      const body = await response.text();

      reportPhase("failure-close");

      const close = running.host.close();
      const cachedClosePromise = running.host.close() === close;
      const closeOutcome = await settleWithin(close, 20_000, "The Elysia Host failure close");
      const closeSummary = summarizeOutcome(closeOutcome);
      const stop = await inspectServerStop(running);

      return {
        body,
        closeOutcome,
        nativeErrors: running.nativeErrors,
        report: {
          status: response.status,
          contentType: response.headers.get("content-type")?.split(";", 1)[0] ?? null,
          nativeErrorCount: running.nativeErrors.length,
          cachedClosePromise,
          closeStatus: closeSummary.status,
          closeMessages: closeSummary.messages,
          ...stop,
        },
      };
    };

    reportPhase("authored-failure");

    const authoredFailure = await probeFailure("/app/fault");

    reportPhase("host-failure");

    const hostFailure = await probeFailure("/app/", {
      [supplierControlHeader]: "https://127.0.0.1:1",
    });

    reportPhase("cleanup-failure");

    const cleanupFailure = await probeFailure("/app/", {
      [cleanupControlHeader]: "fail-detach",
    });
    const cleanupNativeCauses = new Set();
    const cleanupCloseCauses = new Set();

    for (const cause of cleanupFailure.nativeErrors)
      collectErrorMessages(cause, cleanupNativeCauses);

    if (cleanupFailure.closeOutcome.status === "rejected")
      collectErrorMessages(cleanupFailure.closeOutcome.cause, cleanupCloseCauses);

    const originalCleanupCause = [...cleanupNativeCauses].find(
      (cause) => cause instanceof Error && cause.message === cleanupFailureMarker,
    );

    reportPhase("progressive-start");

    const progressiveApp = await createRunningApplication(progressiveCapture);

    applications.push(progressiveApp);

    reportPhase("progressive-fetch");

    const progressiveResponse = await fetch(progressiveApp.origin + "/app/", {
      headers: { accept: "text/html" },
    });

    reportPhase("progressive-body");

    const progressiveBody = await progressiveResponse.text();
    const progressiveWire = inspectProgressiveFrame(progressiveBody);

    reportPhase("progressive-close");

    const progressiveClose = await settleWithin(
      progressiveApp.host.close(),
      20_000,
      "The progressive Elysia Hosting close",
    );
    const progressiveStop = await inspectServerStop(progressiveApp);

    reportPhase("cancellation-supplier");

    const cancellationSupplier = await startSupplierGate();

    suppliers.push(cancellationSupplier);

    reportPhase("cancellation-start");

    const cancellationApp = await createRunningApplication(progressiveCapture, {
      observeSupplierAbort: true,
    });

    applications.push(cancellationApp);

    reportPhase("cancellation-hold");

    const cancellationRequest = startHttpRequest(cancellationApp.origin + "/app/", {
      [supplierControlHeader]: cancellationSupplier.origin,
      accept: "text/html",
    });

    await waitWithin(
      cancellationSupplier.holdStarted,
      15_000,
      "The progressive request supplier hold",
    );
    const clientClosed = cancellationRequest.closed;

    reportPhase("cancellation-client-close");

    cancellationRequest.client.destroy(new Error("Native Elysia client abort before response"));
    const clientCloseOutcome = await settleWithin(clientClosed, 5_000, "The native client close");

    reportPhase("cancellation-signal");

    const signalAbortOutcome = await settleWithin(
      cancellationApp.requestSignalAborted.promise,
      5_000,
      "The actual Elysia Request abort signal",
    );

    reportPhase("cancellation-host-close");

    const cancellationClosePromise = cancellationApp.host.close();
    const cancellationCloseObservation = settle(cancellationClosePromise);
    const cancellationPendingBeforeRelease = await isPendingAfterTurn(
      cancellationCloseObservation,
      0,
    );

    reportPhase("cancellation-release");

    cancellationSupplier.release();

    reportPhase("cancellation-response");

    const cancellationResponseOutcome = await settleWithin(
      cancellationRequest.response,
      10_000,
      "The cancelled native Elysia request",
    );

    reportPhase("cancellation-return");

    const cancellationReturnedOutcome = await settleWithin(
      cancellationSupplier.returned,
      5_000,
      "The cancellation supplier return",
    );

    reportPhase("cancellation-close-join");

    const cancellationCloseOutcome = await settleWithin(
      cancellationClosePromise,
      20_000,
      "The cancelled progressive Hosting close",
    );
    const cancellationStop = await inspectServerStop(cancellationApp);

    reportPhase("release-suppliers");

    for (const supplier of suppliers) supplier.release();

    const result = {
      framework: "elysia",
      runtimeVersion: process.version,
      bunVersion: Bun.version,
      hostingVersion: hostingPackage.manifest.version,
      versions: {
        elysia: elysiaPackage.manifest.version,
        eden: edenPackage.manifest.version,
      },
      target: completeTarget,
      frontend: {
        status: frontendResponse.status,
        includesMarker: frontendBody.includes(pageMarker),
      },
      backend: {
        status: backendOutcome.status === "fulfilled" ? backendOutcome.value.status : null,
        outcomeStatus: backendOutcome.status,
        body: backendBody,
        contentType: backendHeaders?.["content-type"] ?? null,
        routeHeader: backendHeaders?.[backendResponseHeader] ?? null,
        ...backendObservation,
      },
      applicationClose,
      hostingClose,
      authoredFailure: {
        ...authoredFailure.report,
        genericErrorBody: authoredFailure.body.includes("<h1>Internal Server Error</h1>"),
        authoredCauseLeaked: authoredFailure.body.includes(routeFailureMarker),
      },
      hostFailure: {
        ...hostFailure.report,
        nativeHandlerObserved: hostFailure.nativeErrors.some((error) =>
          collectErrorMessages(error).includes(supplierFailureMessage),
        ),
        responseIncludesCause: hostFailure.body.includes(supplierFailureMessage),
      },
      cleanupFailure: {
        ...cleanupFailure.report,
        nativeHandlerObserved: originalCleanupCause !== undefined,
        cleanupFailureRetained:
          originalCleanupCause !== undefined && cleanupCloseCauses.has(originalCleanupCause),
        responseIncludesCause: cleanupFailure.body.includes(cleanupFailureMarker),
      },
      progressive: {
        status: progressiveResponse.status,
        hasProgressiveRecord: progressiveWire.hasProgressiveRecord,
        routeId: progressivePage?.routeId ?? null,
        selectedPlanDelivery: progressivePage?.projection.delivery ?? null,
        frame: progressiveWire,
        includesMarker: progressiveBody.includes(pageMarker),
        closeStatus: summarizeOutcome(progressiveClose).status,
        closeMessages: summarizeOutcome(progressiveClose).messages,
        serverStopped: progressiveStop.serverStopped,
      },
      cancellation: {
        pendingBeforeRelease: cancellationPendingBeforeRelease,
        clientCloseObserved: clientCloseOutcome.status === "fulfilled",
        requestSignalAborted: signalAbortOutcome.status === "fulfilled",
        responseStatus:
          cancellationResponseOutcome.status === "fulfilled"
            ? cancellationResponseOutcome.value.status
            : null,
        responseStatusKind: cancellationResponseOutcome.status,
        returnedObserved: cancellationReturnedOutcome.status === "fulfilled",
        closeStatus: summarizeOutcome(cancellationCloseOutcome).status,
        closeMessages: summarizeOutcome(cancellationCloseOutcome).messages,
        serverStopped: cancellationStop.serverStopped,
        serverClosed: cancellationStop.serverStopped,
        onStopObserved: cancellationStop.onStopObserved,
        applicationServerCleared: cancellationStop.applicationServerCleared,
        freshConnectionRefused: cancellationStop.freshConnectionRefused,
      },
      selectedPages: {
        complete: completePage?.routeId ?? null,
        progressive: progressivePage?.routeId ?? null,
      },
      progressiveTarget,
    };

    reportPhase("result-ready");

    return result;
  } finally {
    for (const supplier of suppliers) await cleanupSupplier(supplier);

    for (const application of applications) await cleanupRunningApplication(application);
  }
}

run()
  .then((result) => {
    reportPhase("write-result");

    const written = process.stdout.write(JSON.stringify(result) + "\n");

    reportPhase("await-exit");

    return written;
  })
  .catch((cause) => {
    process.stderr.write(
      JSON.stringify({ fixtureFailure: collectErrorMessages(cause) }, null, 2) + "\n",
    );
    process.exitCode = 1;
  });
