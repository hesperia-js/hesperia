import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFile, realpath, stat } from "node:fs/promises";
import http, { Server } from "node:http";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import "reflect-metadata";
import { Catch, Controller, Module, Post, Req, Res } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { ExpressAdapter } from "@nestjs/platform-express";
import { createTargetedHost, readTargetedBuild } from "@hesperia/hosting";
import { createNestExpressHost } from "@hesperia/hosting/nest/express";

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

/**
 * @param {string} origin
 * @param {string} pathname
 * @returns {URL}
 */
function urlFor(origin, pathname) {
  if (!pathname.startsWith("/")) throw new TypeError("Request paths must begin with /");
  return new URL(pathname, origin);
}

/**
 * Start a real HTTP supplier used by the generated server data binding.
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

  /** @returns {void} */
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

  /** @returns {void} */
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

  /** @returns {void} */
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
   * @param {import("express").Request} request
   * @param {import("express").Response} response
   */
  backend(request, response) {
    const count = Number(request.body.count);

    backendSameRequest = request === observedBackendRequest;
    backendSameResponse = response === observedBackendResponse;
    response.status(200).json({ source: "native-framework-body", count });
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

class NestHostFailureFilter {
  /**
   * @param {unknown} cause
   * @param {import("@nestjs/common").ArgumentsHost} host
   */
  catch(cause, host) {
    const messages = collectErrorMessages(cause);

    faultHandlerObserved = true;
    nativeHandlerObserved = messages.includes(faultMarker);
    const response = host.switchToHttp().getResponse();

    response.status(500).json({ handledBy: "nest-exception-filter", messages });
  }
}
Catch()(NestHostFailureFilter);

/**
 * Create and listen through Nest using the supplied actual Express adapter.
 * @param {ServerResource} resource
 */
async function startNestExpressApplication(resource) {
  const adapter = new ExpressAdapter();
  const host = createNestExpressHost(resource, adapter);
  const applicationModule = class NestHostModule {};

  Module({
    controllers: [NestBackendController],
    providers: [host.provider],
  })(applicationModule);

  const application = await NestFactory.create(applicationModule, adapter, { logger: false });

  host.attach(application);
  application.useGlobalFilters(new NestHostFailureFilter());

  /**
   * @param {import("express").Request} request
   * @param {import("express").Response} response
   * @param {import("express").NextFunction} next
   */
  const observeBackendRequest = (request, response, next) => {
    if (request.url?.startsWith(backendPath)) {
      observedBackendRequest = request;
      observedBackendResponse = response;
    }

    next();
  };

  adapter.getInstance().use(observeBackendRequest);

  const server = application.getHttpServer();

  if (!(server instanceof Server))
    throw new TypeError("Nest did not expose its actual Node HTTP server");

  const serverClosed = once(server, "close").then(() => undefined);

  void serverClosed.catch(() => undefined);
  const serverListening = once(server, "listening").then(() => undefined);

  await application.listen(0, "127.0.0.1");
  await waitWithin(serverListening, 5_000, "The Nest Express listener");

  const address = server.address();

  if (!address || typeof address === "string")
    throw new TypeError("Nest Express did not bind an IPv4 loopback listener");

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
  const resource = await createTargetedHost(captured);

  if (resource.kind !== "server")
    throw new TypeError("The captured Nest close probe did not create a server resource");

  const running = await startNestExpressApplication(resource);
  const gate = await startSupplierGate();
  let released = false;
  /** @type {Promise<unknown> | undefined} */
  let pagePromise;
  /** @type {Promise<void> | undefined} */
  let closePromise;
  /** @type {Promise<CloseOutcome> | undefined} */
  let closeOutcomePromise;

  try {
    pagePromise = fetch(urlFor(running.origin, "/app/"), {
      headers: {
        accept: "text/html",
        [supplierControlHeader]: gate.origin,
      },
    }).then(async (response) => {
      const body = await response.text();

      return { status: response.status, body };
    });
    void pagePromise.catch(() => undefined);
    await waitWithin(gate.holdEntered, 10_000, "The real generated supplier hold");
    gate.assertHold();

    /** @type {boolean | undefined} */
    let cachedClosePromise;

    if (closeOwner === "application") {
      closePromise = running.application.close();
    } else {
      closePromise = running.host.close();
      cachedClosePromise = closePromise === running.host.close();
    }

    closeOutcomePromise = settle(closePromise);
    const pendingBeforeRelease = await isPendingWithin(closePromise, 100);

    gate.release();
    released = true;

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
      throw new TypeError("The held generated page did not complete through the Nest Express Host");

    await waitWithin(gate.progressReturned, 5_000, "The supplier post-body progress request");
    gate.assertCompleted();

    const closeOutcome = await waitWithin(
      closeOutcomePromise,
      10_000,
      "The Nest Express close operation",
    );

    if (closeOutcome.status !== "fulfilled") throw closeOutcome.cause;

    await waitWithin(running.serverClosed, 5_000, "The Nest Express server close event");

    if (running.server.listening)
      throw new TypeError("Nest Express remained listening after its close operation");

    return {
      pendingBeforeRelease,
      returnedObserved: closeOutcome.status === "fulfilled",
      serverClosed: !running.server.listening,
      ...(cachedClosePromise === undefined ? {} : { cachedClosePromise }),
    };
  } finally {
    if (!released) {
      try {
        gate.release();
      } catch {
        // The supplier may already have been released or closed by a failed request.
      }
    }

    if (pagePromise)
      await waitWithin(pagePromise, 5_000, "The generated page cleanup").catch(() => undefined);

    if (closePromise)
      await waitWithin(closePromise, 5_000, "The close cleanup").catch(() => undefined);

    if (running.server.listening) {
      try {
        await waitWithin(running.application.close(), 5_000, "The Nest application cleanup");
      } catch {
        running.server.closeAllConnections();
        await closeServer(running.server).catch(() => undefined);
      }
    }

    await gate.close().catch(() => undefined);
  }
}

/**
 * @param {ServerCapture} captured
 * @returns {Promise<{ readonly status: number; readonly nativeHandlerObserved: boolean; readonly cleanupFailureRetained: boolean; readonly serverClosed: boolean }>}
 */
async function runHostFailure(captured) {
  const resource = await createTargetedHost(captured);

  if (resource.kind !== "server")
    throw new TypeError("The Nest Host-failure probe did not create a server resource");

  const running = await startNestExpressApplication(resource);

  try {
    nativeHandlerObserved = false;
    const failureResponse = await waitWithin(
      fetch(urlFor(running.origin, "/app/"), {
        headers: { accept: "text/html", [supplierControlHeader]: "http://127.0.0.1" },
      }),
      10_000,
      "The Nest Host-failure response",
    );

    await waitWithin(failureResponse.arrayBuffer(), 5_000, "The Nest Host-failure response body");
    const status = failureResponse.status;
    const serverCloseOutcome = await waitWithin(
      settle(running.host.close()),
      10_000,
      "The Nest Host-failure close operation",
    );

    await waitWithin(running.serverClosed, 5_000, "The Nest Host-failure server close event");
    const cleanupFailureRetained =
      serverCloseOutcome.status === "rejected" &&
      collectErrorMessages(serverCloseOutcome.cause).includes(faultMarker);

    return {
      status,
      nativeHandlerObserved,
      cleanupFailureRetained,
      serverClosed: !running.server.listening,
    };
  } finally {
    if (running.server.listening) {
      try {
        await waitWithin(running.host.close(), 5_000, "The Nest Host-failure cleanup");
      } catch {
        running.server.closeAllConnections();
        await closeServer(running.server).catch(() => undefined);
      }
    }
  }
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
    throw new TypeError("Expected a build directory, Hosting version, and module root");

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
      "@nestjs/platform-express",
      "@nestjs/platform-express",
      expectedModuleRoot,
    ),
    readInstalledManifest("express", "express", expectedModuleRoot),
  ]);
  const peerRows = await Promise.all([
    readInstalledManifest("reflect-metadata", "reflect-metadata", expectedModuleRoot),
    readInstalledManifest("rxjs", "rxjs", expectedModuleRoot),
  ]);
  const [hostingPackage, commonPackage, corePackage, platformPackage, expressPackage] = packageRows;
  const [reflectMetadataPackage, rxjsPackage] = peerRows;

  if (
    !hostingPackage ||
    !commonPackage ||
    !corePackage ||
    !platformPackage ||
    !expressPackage ||
    !reflectMetadataPackage ||
    !rxjsPackage
  )
    throw new TypeError("The installed Nest Express package profile is incomplete");

  const versions = {
    "@hesperia/hosting": String(hostingPackage.manifest.version),
    "@nestjs/common": String(commonPackage.manifest.version),
    "@nestjs/core": String(corePackage.manifest.version),
    "@nestjs/platform-express": String(platformPackage.manifest.version),
    express: String(expressPackage.manifest.version),
  };

  assert.equal(versions["@hesperia/hosting"], expectedHostingVersion);
  assert.equal(versions["@nestjs/common"], "12.0.3");
  assert.equal(versions["@nestjs/core"], "12.0.3");
  assert.equal(versions["@nestjs/platform-express"], "12.0.3");
  assert.equal(versions.express, "5.2.1");
  assert.equal(reflectMetadataPackage.manifest.version, "0.2.2");
  assert.equal(rxjsPackage.manifest.version, "7.8.2");

  for (const specifier of ["@hesperia/hosting", "@hesperia/hosting/nest/express"]) {
    const entry = await realpath(fileURLToPath(import.meta.resolve(specifier)));

    assertWithin(hostingPackage.root, entry, specifier);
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
  const applicationResource = await createTargetedHost(captured);

  if (applicationResource.kind !== "server")
    throw new TypeError("The Nest request probe did not create a server resource");

  const application = await startNestExpressApplication(applicationResource);

  /** @type {{ readonly status: number; readonly includesMarker: boolean }} */
  let frontend;
  let faultDocument;
  /** @type {{ readonly status: number; readonly body: { readonly source: string; readonly count: number }; readonly sameRequest: boolean; readonly sameResponse: boolean }} */
  let backend;

  try {
    const frontendResponse = await fetch(urlFor(application.origin, "/app/"), {
      headers: { accept: "text/html" },
    });
    const frontendBody = await frontendResponse.text();

    frontend = {
      status: frontendResponse.status,
      includesMarker: frontendBody.includes("EXPRESS_INSTALLED_HOST_MARKER"),
    };
    assert.equal(frontend.status, 200);
    assert.equal(frontend.includesMarker, true);

    const faultResponse = await fetch(urlFor(application.origin, "/app/fault"), {
      headers: { accept: "text/html" },
    });
    const faultBytes = new Uint8Array(await faultResponse.arrayBuffer());

    faultDocument = {
      status: faultResponse.status,
      contentType: faultResponse.headers.get("content-type"),
      bodySha256: createHash("sha256").update(faultBytes).digest("hex"),
      nativeHandlerObserved: faultHandlerObserved,
      redirected: faultResponse.redirected,
    };

    const backendResponse = await fetch(urlFor(application.origin, backendPath), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ count: 7 }),
    });
    const backendBody = await backendResponse.json();

    assert.equal(backendResponse.status, 200);
    assert.deepEqual(backendBody, { source: "native-framework-body", count: 7 });
    assert.equal(backendSameRequest, true);
    assert.equal(backendSameResponse, true);
    backend = {
      status: backendResponse.status,
      body: backendBody,
      sameRequest: backendSameRequest,
      sameResponse: backendSameResponse,
    };
  } finally {
    await application.host.close();
    await waitWithin(application.serverClosed, 5_000, "The Nest request-probe server close event");
    assert.equal(application.server.listening, false);
  }

  const applicationClose = await runHeldPageClose(captured, "application");
  const hostingClose = await runHeldPageClose(captured, "hosting");
  const hostFailure = await runHostFailure(captured);

  const output = {
    framework: "nest-express",
    nodeVersion: process.version,
    hostingVersion: versions["@hesperia/hosting"],
    versions: {
      "@nestjs/common": versions["@nestjs/common"],
      "@nestjs/core": versions["@nestjs/core"],
      "@nestjs/platform-express": versions["@nestjs/platform-express"],
      express: versions.express,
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
