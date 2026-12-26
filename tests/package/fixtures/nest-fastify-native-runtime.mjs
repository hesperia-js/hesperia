import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { writeSync } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import http, { Server } from "node:http";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import "reflect-metadata";
import { Controller, Module, Post, Req, Res } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { FastifyAdapter } from "@nestjs/platform-fastify";
import { createTargetedHost, readTargetedBuild } from "@hesperia/hosting";
import { createNestFastifyHost } from "@hesperia/hosting/nest/fastify";

/** @typedef {{ readonly name?: unknown; readonly version?: unknown }} PackageManifest */
/** @typedef {Server} NodeServer */
/** @typedef {Extract<Awaited<ReturnType<typeof createTargetedHost>>, { readonly kind: "server" }>} ServerResource */
/** @typedef {Extract<Awaited<ReturnType<typeof readTargetedBuild>>, { readonly control: { readonly kind: "server" } }>} ServerCapture */
/**
 * @typedef {object} SupplierGate
 * @property {NodeServer} server
 * @property {string} origin
 * @property {Promise<void>} holdEntered
 * @property {Promise<void>} progressReturned
 * @property {() => void} release
 * @property {() => void} assertHold
 * @property {() => void} assertCompleted
 * @property {() => Promise<void>} close
 */
/** @typedef {{ readonly status: "fulfilled" } | { readonly status: "rejected"; readonly cause: unknown }} CloseOutcome */

const supplierControlHeader = "x-hesperia-supplier-control";
const supplierOriginalMethodHeader = "x-hesperia-original-method";
const supplierOriginalUrlHeader = "x-hesperia-original-url";
const supplierReleaseHeader = "x-hesperia-supplier-release";
const supplierReleaseBody = "hesperia-supplier-release-confirmed";
const supplierProgressBody = "hesperia-supplier-progress-confirmed";
const backendPath = "/__hesperia_nest_fixture/backend";
const faultMarker = "The supplier control must use an exact loopback HTTP origin";

/** @type {import("node:http").IncomingMessage | undefined} */
let observedBackendRequest;
/** @type {import("node:http").ServerResponse | undefined} */
let observedBackendResponse;
let backendSameRequest = false;
let backendSameResponse = false;
let nativeHandlerObserved = false;
let faultHandlerObserved = false;

let phaseCount = 0;

/** @param {"request" | "application" | "hosting" | "host-failure"} scope @param {string} phase */
function reportPhase(scope, phase) {
  if (phaseCount >= 96) return;

  phaseCount++;

  try {
    writeSync(2, "[hesperia-nest-fastify-phase] " + scope + " " + phase + "\n");
  } catch {
    // Loss of diagnostic output must preserve the fixture outcome.
  }
}

/** @returns {{ readonly promise: Promise<void>; readonly resolve: () => void }} */
function deferred() {
  /** @type {() => void} */
  let resolvePromise = () => undefined;
  /** @type {Promise<void>} */
  const promise = new Promise((resolve) => {
    resolvePromise = () => resolve();
  });

  return { promise, resolve: resolvePromise };
}

/** @template Value @param {Promise<Value>} promise @returns {Promise<CloseOutcome>} */
async function settle(promise) {
  try {
    await promise;
    return { status: "fulfilled" };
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

/** @param {Promise<unknown>} promise @param {number} timeoutMs @returns {Promise<boolean>} */
async function isPendingWithin(promise, timeoutMs) {
  let settled = false;

  void promise.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  await new Promise((resolve) => setTimeout(resolve, timeoutMs));
  return !settled;
}

/** @param {unknown} cause @param {Set<unknown>} seen @returns {string[]} */
function collectErrorMessages(cause, seen = new Set()) {
  if (cause instanceof Error) {
    if (seen.has(cause)) return [];
    seen.add(cause);
    const messages = [cause.message];

    if (cause instanceof AggregateError)
      for (const nested of cause.errors) messages.push(...collectErrorMessages(nested, seen));

    if ("cause" in cause && cause.cause !== undefined)
      messages.push(...collectErrorMessages(cause.cause, seen));

    return messages;
  }

  return [String(cause)];
}

/** @param {string} base @param {string} candidate @param {string} label */
function assertWithin(base, candidate, label) {
  const pathFromBase = relative(base, candidate);

  if (pathFromBase === ".." || pathFromBase.startsWith(".." + sep) || isAbsolute(pathFromBase))
    throw new TypeError(label + " resolved outside the expected module root");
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

/** @param {string} origin @param {string} pathname @returns {URL} */
function urlFor(origin, pathname) {
  if (!pathname.startsWith("/")) throw new TypeError("Request paths must begin with /");
  return new URL(pathname, origin);
}

/**
 * Start the real HTTP supplier used by the captured generated server data binding.
 * @returns {Promise<SupplierGate>}
 */
async function startSupplierGate() {
  const holdEntered = deferred();
  const progressReturned = deferred();
  /** @type {import("node:http").ServerResponse | undefined} */
  let heldResponse;
  /** @type {{ readonly method: string; readonly path: string; readonly originalMethod: string | null; readonly originalUrl: string | null } | undefined} */
  let holdRecord;
  /** @type {{ readonly method: string; readonly path: string; readonly originalMethod: string | null; readonly originalUrl: string | null; readonly release: string | null } | undefined} */
  let progressRecord;
  /** @type {unknown} */
  let controlFailure;

  const server = http.createServer((request, response) => {
    if (request.method === "POST" && request.url === "/supplier/hold") {
      if (heldResponse) {
        controlFailure = new TypeError("The generated page issued more than one supplier hold");
        response.statusCode = 500;
        response.end("duplicate supplier hold");
        return;
      }

      const originalMethod = request.headers[supplierOriginalMethodHeader];
      const originalUrl = request.headers[supplierOriginalUrlHeader];

      holdRecord = {
        method: request.method,
        path: request.url,
        originalMethod: typeof originalMethod === "string" ? originalMethod : null,
        originalUrl: typeof originalUrl === "string" ? originalUrl : null,
      };
      heldResponse = response;
      response.statusCode = 200;
      response.setHeader("content-type", "text/plain; charset=utf-8");
      response.once("close", () => {
        if (!response.writableEnded)
          controlFailure = new Error("The supplier response closed before release");
      });
      holdEntered.resolve();
      return;
    }

    if (request.method === "POST" && request.url === "/supplier/returned") {
      const originalMethod = request.headers[supplierOriginalMethodHeader];
      const originalUrl = request.headers[supplierOriginalUrlHeader];
      const release = request.headers[supplierReleaseHeader];

      progressRecord = {
        method: request.method,
        path: request.url,
        originalMethod: typeof originalMethod === "string" ? originalMethod : null,
        originalUrl: typeof originalUrl === "string" ? originalUrl : null,
        release: typeof release === "string" ? release : null,
      };
      response.statusCode = 200;
      response.setHeader("content-type", "text/plain; charset=utf-8");
      response.end(supplierProgressBody);
      progressReturned.resolve();
      return;
    }

    controlFailure = new TypeError(
      "Unexpected supplier request: " + String(request.method) + " " + String(request.url),
    );
    response.statusCode = 404;
    response.end("unexpected supplier request");
  });

  const listening = once(server, "listening");

  server.listen(0, "127.0.0.1");
  await waitWithin(
    listening.then(() => undefined),
    5_000,
    "The supplier control listener",
  );
  const address = server.address();

  if (!address || typeof address === "string")
    throw new TypeError("The supplier control did not bind an IPv4 loopback listener");

  const origin = "http://127.0.0.1:" + address.port;

  function assertHold() {
    if (controlFailure !== undefined) throw controlFailure;

    if (
      !holdRecord ||
      holdRecord.method !== "POST" ||
      holdRecord.path !== "/supplier/hold" ||
      holdRecord.originalMethod !== "GET" ||
      !holdRecord.originalUrl?.endsWith("/app/")
    )
      throw new TypeError("The generated Host request did not enter the real supplier hold");
  }

  function assertCompleted() {
    assertHold();
    if (controlFailure !== undefined) throw controlFailure;

    if (
      !progressRecord ||
      progressRecord.method !== "POST" ||
      progressRecord.path !== "/supplier/returned" ||
      progressRecord.originalMethod !== "GET" ||
      progressRecord.originalUrl !== holdRecord?.originalUrl ||
      progressRecord.release !== supplierReleaseBody
    )
      throw new TypeError(
        "The generated page did not report progress after consuming the supplier body",
      );
  }

  function release() {
    if (!heldResponse || heldResponse.destroyed || heldResponse.writableEnded)
      throw new TypeError("The actual supplier response is not available for release");

    heldResponse.end(supplierReleaseBody);
  }

  return {
    server,
    origin,
    holdEntered: holdEntered.promise,
    progressReturned: progressReturned.promise,
    release,
    assertHold,
    assertCompleted,
    close: () => closeServer(server),
  };
}

/** @param {NodeServer} server @returns {Promise<void>} */
function closeServer(server) {
  return new Promise((resolve, reject) => {
    if (!server.listening) {
      resolve();
      return;
    }

    server.close((cause) => {
      if (cause) reject(cause);
      else resolve();
    });
  });
}

class NestBackendController {
  /**
   * @param {import("fastify").FastifyRequest} request
   * @param {import("fastify").FastifyReply} response
   */
  backend(request, response) {
    const body = request.body;

    if (typeof body !== "object" || body === null || !("count" in body))
      throw new TypeError("The Nest Fastify backend requires a count in its JSON body");

    const count = body.count;

    if (typeof count !== "number")
      throw new TypeError("The Nest Fastify backend count must be a JSON number");

    backendSameRequest = request.raw === observedBackendRequest;
    backendSameResponse = response.raw === observedBackendResponse;
    return response.code(200).send({ source: "native-framework-body", count });
  }
}
Controller("__hesperia_nest_fixture")(NestBackendController);
const backendDescriptor = Object.getOwnPropertyDescriptor(
  NestBackendController.prototype,
  "backend",
);

if (!backendDescriptor) throw new TypeError("The Nest backend handler has no method descriptor");
Post("backend")(NestBackendController.prototype, "backend", backendDescriptor);
Req()(NestBackendController.prototype, "backend", 0);
Res()(NestBackendController.prototype, "backend", 1);

/** @param {object} application */
function readApplicationCloseBinding(application) {
  for (let owner = application; owner !== null; owner = Object.getPrototypeOf(owner)) {
    const descriptor = Object.getOwnPropertyDescriptor(owner, "close");

    if (descriptor) return { owner, descriptor };
  }

  throw new TypeError("The Nest application has no close implementation");
}

/**
 * Create and listen through Nest using the exact supplied Fastify adapter.
 * @param {ServerResource} resource
 */
async function startNestFastifyApplication(resource) {
  const adapter = new FastifyAdapter({ logger: false });
  const host = createNestFastifyHost(resource, adapter);
  const applicationModule = class NestHostModule {};

  Module({
    controllers: [NestBackendController],
    providers: [host.provider],
  })(applicationModule);

  const application = await NestFactory.create(applicationModule, adapter, { logger: false });
  // Nest returns a fresh callable on each read through its application proxy.
  const originalClose = readApplicationCloseBinding(application);

  host.attach(application);

  const attachedClose = readApplicationCloseBinding(application);

  assert.equal(
    attachedClose.owner,
    originalClose.owner,
    "Nest Fastify Hosting changed the close owner",
  );
  assert.deepEqual(
    attachedClose.descriptor,
    originalClose.descriptor,
    "Nest Fastify Hosting replaced the application close method",
  );

  const instance = adapter.getInstance();

  instance.addHook("onRequest", (request, reply, done) => {
    if (request.raw.url?.startsWith(backendPath)) {
      observedBackendRequest = request.raw;
      observedBackendResponse = reply.raw;
    }

    done();
  });
  instance.addHook("onError", (request, _reply, cause, done) => {
    if (request.raw.url === "/app/fault") faultHandlerObserved = true;

    if (request.raw.url === "/app/")
      nativeHandlerObserved = collectErrorMessages(cause).includes(faultMarker);

    done();
  });

  const server = application.getHttpServer();

  if (
    !(server instanceof Server) ||
    server !== adapter.getHttpServer() ||
    instance.server !== server
  )
    throw new TypeError("Nest did not retain the Fastify adapter's actual Node HTTP server");

  const serverClosed = once(server, "close").then(() => undefined);

  void serverClosed.catch(() => undefined);
  const serverListening = once(server, "listening").then(() => undefined);

  await application.listen(0, "127.0.0.1");
  await waitWithin(serverListening, 5_000, "The Nest Fastify listener");

  const address = server.address();

  if (!address || typeof address === "string")
    throw new TypeError("Nest Fastify did not bind an IPv4 loopback listener");

  return {
    application,
    host,
    server,
    serverClosed,
    origin: "http://127.0.0.1:" + address.port,
  };
}

/**
 * @param {ServerCapture} captured
 * @param {"application" | "hosting"} closeOwner
 * @returns {Promise<{ readonly pendingBeforeRelease: boolean; readonly returnedObserved: boolean; readonly serverClosed: boolean; readonly cachedClosePromise?: boolean }>}
 */
async function runHeldPageClose(captured, closeOwner) {
  reportPhase(closeOwner, "resource.begin");
  const resource = await createTargetedHost(captured);

  if (resource.kind !== "server")
    throw new TypeError("The captured Nest close probe did not create a server resource");

  reportPhase(closeOwner, "listener.begin");
  const running = await startNestFastifyApplication(resource);

  reportPhase(closeOwner, "supplier-listener.begin");
  const gate = await startSupplierGate();
  let released = false;
  /** @type {Promise<unknown> | undefined} */
  let pagePromise;
  /** @type {Promise<void> | undefined} */
  let closePromise;
  /** @type {Promise<CloseOutcome> | undefined} */
  let closeOutcomePromise;

  try {
    reportPhase(closeOwner, "page-fetch.begin");
    pagePromise = fetch(urlFor(running.origin, "/app/"), {
      headers: {
        accept: "text/html",
        [supplierControlHeader]: gate.origin,
      },
    }).then(async (response) => ({
      status: response.status,
      body: await response.text(),
      headers: response.headers,
    }));
    void pagePromise.catch(() => undefined);
    reportPhase(closeOwner, "hold.wait");
    await waitWithin(gate.holdEntered, 10_000, "The real generated supplier hold");
    gate.assertHold();
    reportPhase(closeOwner, "hold.verified");

    let cachedClosePromise;

    reportPhase(closeOwner, "close-call.begin");

    if (closeOwner === "application") {
      closePromise = running.application.close();
    } else {
      closePromise = running.host.close();
      cachedClosePromise = closePromise === running.host.close();
    }

    closeOutcomePromise = settle(closePromise);
    reportPhase(closeOwner, "close-pending.wait");
    const pendingBeforeRelease = await isPendingWithin(closePromise, 100);

    reportPhase(closeOwner, "release.begin");
    gate.release();
    released = true;
    reportPhase(closeOwner, "release.returned");

    reportPhase(closeOwner, "page-result.wait");
    const page = await waitWithin(pagePromise, 10_000, "The held generated page response");

    if (
      !page ||
      typeof page !== "object" ||
      !("status" in page) ||
      page.status !== 200 ||
      !("body" in page) ||
      typeof page.body !== "string" ||
      !page.body.includes("EXPRESS_INSTALLED_HOST_MARKER")
    )
      throw new TypeError("The held generated page did not complete through the Nest Fastify Host");

    reportPhase(closeOwner, "progress.wait");
    await waitWithin(gate.progressReturned, 5_000, "The supplier post-body progress request");
    gate.assertCompleted();
    reportPhase(closeOwner, "progress.verified");

    reportPhase(closeOwner, "close-result.wait");
    const closeOutcome = await waitWithin(
      closeOutcomePromise,
      10_000,
      "The Nest Fastify close operation",
    );

    if (closeOutcome.status !== "fulfilled") throw closeOutcome.cause;

    reportPhase(closeOwner, "server-close.wait");
    await waitWithin(running.serverClosed, 5_000, "The Nest Fastify server close event");
    reportPhase(closeOwner, "server-close.observed");

    if (running.server.listening)
      throw new TypeError("Nest Fastify remained listening after its close operation");

    assert.ok("headers" in page && page.headers instanceof Headers);
    assert.equal(page.headers.get("x-route-control"), "retained");
    assert.equal(page.headers.get("connection"), "close");

    return {
      pendingBeforeRelease,
      returnedObserved: closeOutcome.status === "fulfilled",
      serverClosed: !running.server.listening,
      ...(cachedClosePromise === undefined ? {} : { cachedClosePromise }),
    };
  } finally {
    reportPhase(closeOwner, "cleanup.begin");

    if (!released) {
      try {
        reportPhase(closeOwner, "cleanup-release.begin");
        gate.release();
      } catch {
        // The supplier may already have been released or closed by a failed request.
      }
    }

    reportPhase(closeOwner, "cleanup-page.check");

    if (pagePromise) await pagePromise.catch(() => undefined);
    reportPhase(closeOwner, "cleanup-close.check");

    if (closePromise) await closePromise.catch(() => undefined);

    if (running.server.listening) {
      try {
        reportPhase(closeOwner, "cleanup-app-close.wait");
        await running.application.close();
      } catch {
        reportPhase(closeOwner, "cleanup-server-close.wait");
        await closeServer(running.server).catch(() => undefined);
      }
    }

    reportPhase(closeOwner, "cleanup-supplier-close.wait");
    await gate.close().catch(() => undefined);
    reportPhase(closeOwner, "cleanup.complete");
  }
}

/**
 * @param {ServerCapture} captured
 * @returns {Promise<{ readonly status: number; readonly nativeHandlerObserved: boolean; readonly cleanupFailureRetained: boolean; readonly serverClosed: boolean }>}
 */
async function runHostFailure(captured) {
  reportPhase("host-failure", "resource.begin");
  const resource = await createTargetedHost(captured);

  if (resource.kind !== "server")
    throw new TypeError("The Nest Host-failure probe did not create a server resource");

  reportPhase("host-failure", "listener.begin");
  const running = await startNestFastifyApplication(resource);

  nativeHandlerObserved = false;
  reportPhase("host-failure", "page-fetch.begin");
  const failureResponse = await fetch(urlFor(running.origin, "/app/"), {
    headers: { accept: "text/html", [supplierControlHeader]: "http://127.0.0.1" },
  });

  reportPhase("host-failure", "page-body.wait");
  await failureResponse.arrayBuffer();
  reportPhase("host-failure", "page-body.read");
  const status = failureResponse.status;

  reportPhase("host-failure", "host-close.wait");
  const closeOutcome = await settle(running.host.close());

  reportPhase("host-failure", "server-close.wait");
  await waitWithin(running.serverClosed, 5_000, "The Nest Fastify Host-failure server close event");
  reportPhase("host-failure", "server-close.observed");
  const cleanupFailureRetained =
    closeOutcome.status === "rejected" &&
    collectErrorMessages(closeOutcome.cause).includes(faultMarker);

  return {
    status,
    nativeHandlerObserved,
    cleanupFailureRetained,
    serverClosed: !running.server.listening,
  };
}

/**
 * @param {Awaited<ReturnType<typeof readTargetedBuild>>} capture
 * @returns {capture is ServerCapture}
 */
function isServerCapture(capture) {
  return "control" in capture && capture.control.kind === "server";
}

async function run() {
  const [buildDirectoryArgument, expectedHostingVersion, expectedModuleRootArgument] =
    process.argv.slice(2);

  if (!buildDirectoryArgument || !expectedHostingVersion || !expectedModuleRootArgument)
    throw new TypeError("Expected a build directory, Hosting version, and Node module root");

  if (process.version !== "v22.23.2")
    throw new TypeError("Expected Node v22.23.2, found " + process.version);

  const expectedModuleRoot = await realpath(expectedModuleRootArgument);

  if (!(await stat(expectedModuleRoot)).isDirectory())
    throw new TypeError("The expected module root must be a directory");

  const packageRows = await Promise.all([
    readInstalledManifest("@hesperia/hosting", "@hesperia/hosting", expectedModuleRoot),
    readInstalledManifest("@nestjs/common", "@nestjs/common", expectedModuleRoot),
    readInstalledManifest("@nestjs/core", "@nestjs/core", expectedModuleRoot),
    readInstalledManifest(
      "@nestjs/platform-fastify",
      "@nestjs/platform-fastify",
      expectedModuleRoot,
    ),
    readInstalledManifest("fastify", "fastify", expectedModuleRoot),
  ]);
  const versions = Object.fromEntries(
    packageRows.map(({ manifest }) => [String(manifest.name), String(manifest.version)]),
  );

  assert.equal(versions["@hesperia/hosting"], expectedHostingVersion);
  assert.equal(versions["@nestjs/common"], "12.0.3");
  assert.equal(versions["@nestjs/core"], "12.0.3");
  assert.equal(versions["@nestjs/platform-fastify"], "12.0.3");
  assert.equal(versions.fastify, "5.12.4");

  for (const specifier of ["@hesperia/hosting", "@hesperia/hosting/nest/fastify"]) {
    const entry = await realpath(fileURLToPath(import.meta.resolve(specifier)));

    assertWithin(packageRows[0].root, entry, specifier);
  }

  for (const specifier of [
    "@nestjs/common",
    "@nestjs/core",
    "@nestjs/platform-fastify",
    "fastify",
  ]) {
    const entry = await realpath(fileURLToPath(import.meta.resolve(specifier)));

    assertWithin(expectedModuleRoot, entry, specifier);
  }

  const buildDirectory = await realpath(buildDirectoryArgument);

  if (!(await stat(buildDirectory)).isDirectory())
    throw new TypeError("The completed build path must be a directory");

  const captured = await readTargetedBuild(buildDirectory);

  if (!isServerCapture(captured))
    throw new TypeError("The completed capture must contain a targeted server build");

  const target = captured.control.productionTarget.declaration;

  if (target.runtime !== "node" || target.profile !== "fetch")
    throw new TypeError("The completed capture must select the Node/fetch profile");

  backendSameRequest = false;
  backendSameResponse = false;
  observedBackendRequest = undefined;
  observedBackendResponse = undefined;
  reportPhase("request", "resource.begin");
  const applicationResource = await createTargetedHost(captured);

  if (applicationResource.kind !== "server")
    throw new TypeError("The Nest request probe did not create a server resource");

  reportPhase("request", "listener.begin");
  const application = await startNestFastifyApplication(applicationResource);

  let frontend;
  let faultDocument;
  let backend;

  try {
    reportPhase("request", "frontend-fetch.begin");
    const frontendResponse = await fetch(urlFor(application.origin, "/app/"), {
      headers: { accept: "text/html" },
    });

    reportPhase("request", "frontend-body.wait");
    const frontendBody = await frontendResponse.text();

    reportPhase("request", "frontend-body.read");
    assert.equal(frontendResponse.headers.get("x-route-control"), "retained");
    assert.equal(frontendResponse.headers.get("connection"), "keep-alive");

    frontend = {
      status: frontendResponse.status,
      includesMarker: frontendBody.includes("EXPRESS_INSTALLED_HOST_MARKER"),
    };

    reportPhase("request", "fault-fetch.begin");
    const faultResponse = await fetch(urlFor(application.origin, "/app/fault"), {
      headers: { accept: "text/html" },
    });

    reportPhase("request", "fault-body.wait");
    const faultBytes = new Uint8Array(await faultResponse.arrayBuffer());

    reportPhase("request", "fault-body.read");

    faultDocument = {
      status: faultResponse.status,
      contentType: faultResponse.headers.get("content-type"),
      bodySha256: createHash("sha256").update(faultBytes).digest("hex"),
      nativeHandlerObserved: faultHandlerObserved,
      redirected: faultResponse.redirected,
    };

    reportPhase("request", "backend-fetch.begin");
    const backendResponse = await fetch(urlFor(application.origin, backendPath), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ count: 7 }),
    });

    reportPhase("request", "backend-body.wait");
    const backendBody = await backendResponse.json();

    reportPhase("request", "backend-body.read");

    backend = {
      status: backendResponse.status,
      body: backendBody,
      sameRequest: backendSameRequest,
      sameResponse: backendSameResponse,
    };
  } finally {
    reportPhase("request", "host-close.wait");
    await application.host.close();
    reportPhase("request", "server-close.wait");
    await waitWithin(application.serverClosed, 5_000, "The Nest request-probe server close event");
    assert.equal(application.server.listening, false);
    reportPhase("request", "server-close.verified");
  }

  const applicationClose = await runHeldPageClose(captured, "application");
  const hostingClose = await runHeldPageClose(captured, "hosting");
  const hostFailure = await runHostFailure(captured);

  const output = {
    framework: "nest-fastify",
    nodeVersion: process.version,
    hostingVersion: versions["@hesperia/hosting"],
    versions: {
      "@nestjs/common": versions["@nestjs/common"],
      "@nestjs/core": versions["@nestjs/core"],
      "@nestjs/platform-fastify": versions["@nestjs/platform-fastify"],
      fastify: versions.fastify,
    },
    target: {
      version: target.version,
      runtime: target.runtime,
      profile: target.profile,
    },
    frontend,
    faultDocument,
    backend,
    applicationClose,
    hostingClose,
    hostFailure,
  };

  process.stdout.write(JSON.stringify(output) + "\n");
}

void run().catch((cause) => {
  const message = cause instanceof Error ? (cause.stack ?? cause.message) : String(cause);

  process.stderr.write(message + "\n");
  process.exitCode = 1;
});
