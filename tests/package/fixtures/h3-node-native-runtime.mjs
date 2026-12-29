import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { once } from "node:events";
import { writeSync } from "node:fs";
import { readFile, realpath } from "node:fs/promises";
import http from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { H3 } from "h3";
import { NodeResponse } from "srvx/node";
import { createTargetedHost, readTargetedBuild } from "@hesperia/hosting";
import { createH3NodeHostServer } from "@hesperia/hosting/h3/node";

const nativeRequestUrlGetter = Object.getOwnPropertyDescriptor(Request.prototype, "url")?.get;

if (!nativeRequestUrlGetter) throw new TypeError("The native Request url getter is unavailable");

/** @param {unknown} value */
const isNativeRequest = (value) => {
  try {
    Reflect.apply(nativeRequestUrlGetter, value, []);
    return true;
  } catch {
    return false;
  }
};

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

/** @param {Promise<unknown>} promise */
async function settle(promise) {
  try {
    await promise;
    return { status: "fulfilled" };
  } catch (cause) {
    return {
      status: "rejected",
      error: cause instanceof Error ? { name: cause.name, message: cause.message } : String(cause),
    };
  }
}

/** @param {string} specifier @param {string} expectedName */
async function readInstalledManifest(specifier, expectedName) {
  let directory = dirname(await realpath(fileURLToPath(import.meta.resolve(specifier))));

  while (true) {
    try {
      const manifest = JSON.parse(await readFile(join(directory, "package.json"), "utf8"));

      if (manifest.name === expectedName) return manifest;
    } catch (cause) {
      if (!(cause instanceof Error) || !("code" in cause) || cause.code !== "ENOENT") throw cause;
    }

    const parent = dirname(directory);

    if (parent === directory) break;
    directory = parent;
  }

  throw new TypeError("Could not find the installed " + expectedName + " manifest");
}

const [buildDirectoryArgument, expectedHostingVersion] = process.argv.slice(2);

if (!buildDirectoryArgument || !expectedHostingVersion)
  throw new TypeError("Expected the completed Node/H3 build and installed Hosting version");

reportPhase("runtime.enter");

const buildDirectory = await realpath(buildDirectoryArgument);
const [hostingManifest, h3Manifest, srvxManifest] = await Promise.all([
  readInstalledManifest("@hesperia/hosting/h3/node", "@hesperia/hosting"),
  readInstalledManifest("h3", "h3"),
  readInstalledManifest("srvx/node", "srvx"),
]);

assert.equal(hostingManifest.version, expectedHostingVersion);
assert.equal(h3Manifest.version, "2.0.8");
assert.equal(srvxManifest.version, "1.0.6");

const captured = await readTargetedBuild(buildDirectory);

if (!("control" in captured) || captured.control.kind !== "server")
  throw new TypeError("The installed capture must contain a targeted server build");

assert.deepEqual(captured.control.productionTarget.declaration, {
  version: 1,
  runtime: "node",
  profile: "fetch",
});

const resource = await createTargetedHost(captured);

if (resource.kind !== "server")
  throw new TypeError("The Node/H3 capture did not create a server resource");

const loaderReady = deferred();
const releaseLoader = deferred();
const lateFinalReady = deferred();
const releaseLateFinal = deferred();
const onResponseReady = deferred();
const releaseOnResponse = deferred();
const afterSelectionReady = deferred();
const releaseAfterSelection = deferred();
const beforeHostReady = deferred();
const releaseBeforeHost = deferred();
const beforeHostFinalReady = deferred();
const releaseBeforeHostFinal = deferred();
let loaderWaiting = false;
let lateFinalWaiting = false;
let beforeHostWaiting = false;
let beforeHostFinalCompleted = false;
let onResponseWaiting = false;
let onResponseCompleted = false;
let afterSelectionWaiting = false;
let afterSelectionCompleted = false;
let closeSettled = false;
let lateFinalObserved = false;
let originalBodyPullStarted = false;
let originalBodyCompleted = false;
let originalBodyCancelled = false;
let fallbackCalls = 0;
/** @type {ReturnType<typeof createH3NodeHostServer> | undefined} */
let host;
/** @type {import("node:http").Server | undefined} */
let controlServer;

/** @param {string} phase */
function reportPhase(phase) {
  try {
    writeSync(2, `[hesperia-h3-node] ${phase}\n`);
  } catch {
    // Preserve the consumer result if stderr is unavailable.
  }
}

try {
  controlServer = http.createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");

    if (url.pathname === "/wait-loader") {
      loaderWaiting = true;
      loaderReady.resolve();
      await releaseLoader.promise;
      response.writeHead(200, { "content-type": "text/plain" }).end("released");
      return;
    }

    if (url.pathname === "/state") {
      response.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({
          loaderWaiting,
          lateFinalWaiting,
          beforeHostWaiting,
          beforeHostFinalCompleted,
          onResponseWaiting,
          onResponseCompleted,
          afterSelectionWaiting,
          afterSelectionCompleted,
          closeSettled,
          lateFinalObserved,
          originalBodyPullStarted,
          originalBodyCompleted,
          originalBodyCancelled,
        }),
      );
      return;
    }

    response.writeHead(404).end();
  });
  controlServer.listen(0, "127.0.0.1");
  await once(controlServer, "listening");
  const controlAddress = controlServer.address();

  if (!controlAddress || typeof controlAddress === "string")
    throw new TypeError("The H3 control service did not bind an IPv4 TCP listener");

  const controlOrigin = "http://127.0.0.1:" + controlAddress.port;
  /** @type {string[]} */
  const errors = [];

  const app = new H3({
    async onResponse(response, event) {
      const project = event.url.searchParams.get("project");
      const eventRequestKind = isNativeRequest(event.req) ? "web" : "node-wrapper";

      response.headers.set("x-h3-event-request-kind", eventRequestKind);
      response.headers.set("x-h3-event-url-path", event.url.pathname);

      if (project === "on-response-gate") {
        onResponseWaiting = true;
        onResponseReady.resolve();
        await releaseOnResponse.promise;
      }

      if (project === "before-host-final") {
        beforeHostFinalReady.resolve();
        await releaseBeforeHostFinal.promise;
        beforeHostFinalCompleted = true;
      }

      if (project === "after-selection") {
        afterSelectionWaiting = true;
        afterSelectionReady.resolve();
        await releaseAfterSelection.promise;
        afterSelectionCompleted = true;
      }

      response.headers.set("x-h3-on-response", "awaited");
      response.headers.append("set-cookie", "h3-terminal=awaited; Path=/; HttpOnly");
      if (project === "on-response-gate") onResponseCompleted = true;
      if (project === "late-final") lateFinalObserved = true;
    },

    onError(error, event) {
      errors.push(error instanceof Error ? error.message : String(error));
      event.res.errHeaders.set("x-h3-error-hook", "handled");
      event.res.errHeaders.append("set-cookie", "h3-error-hook=1; Path=/; HttpOnly");
    },
  });

  app.use(async (event, next) => {
    if (event.url.pathname === "/__h3/pre-claim-error") throw new Error("H3_PRE_CLAIM_FAILURE");

    if (event.url.pathname === "/__h3/before-host") {
      beforeHostWaiting = true;
      beforeHostReady.resolve();
      await releaseBeforeHost.promise;
      event.url.pathname = "/app/child";
    } else if (event.url.pathname === "/__h3/rewrite") {
      event.url.pathname = "/app/child";
    }

    if (event.url.pathname === "/app/child") {
      event.req.headers.set("x-h3-set", "set-value");
      event.req.headers.append("x-h3-append", "first");
      event.req.headers.append("x-h3-append", "second");
      event.req.headers.delete("x-h3-delete");
      event.req.headers.set("x-h3-control-origin", controlOrigin);
    }

    return next();
  });

  app.use(async (event, next) => {
    const response = await next();

    if (!response) return response;
    assert.ok(response instanceof Response, "Expected a response from the installed middleware");

    const project = event.url.searchParams.get("project");

    if (project !== "post-error") {
      if (response.status >= 400) {
        event.res.errHeaders.set("x-h3-prepared-error", "error-view");
        event.res.errHeaders.append("set-cookie", "h3-error-prepared=1; Path=/; HttpOnly");
      } else {
        event.res.headers.set("x-h3-prepared-success", "success-view");
        event.res.headers.append("set-cookie", "h3-success-prepared=1; Path=/; HttpOnly");
      }
    }

    const headers = new Headers(response.headers);

    headers.set("x-h3-after-next", "ran");
    headers.append("set-cookie", "h3-after-next=1; Path=/; HttpOnly");

    if (project === "post-error") throw new Error("H3_POST_CLAIM_FAILURE");

    if (project === "late-final") {
      if (!response.body) throw new TypeError("The claimed H3 response has no body to forward");
      const originalReader = response.body.getReader();
      let cancelStarted = false;
      const finalBody = new ReadableStream(
        {
          async pull(controller) {
            if (!originalBodyPullStarted) reportPhase("original.read.begin");

            originalBodyPullStarted = true;
            const next = await originalReader.read();

            if (cancelStarted) reportPhase("original.read.resumed-during-cancel");

            if (next.done) {
              originalReader.releaseLock();
              originalBodyCompleted = true;

              reportPhase("original.read.complete");

              controller.close();
              return;
            }

            controller.enqueue(next.value);
          },
          async cancel(reason) {
            cancelStarted = true;

            try {
              reportPhase("original.cancel.begin");

              await originalReader.cancel(reason);
            } catch (cause) {
              reportPhase("original.cancel.rejected");

              throw cause;
            } finally {
              originalReader.releaseLock();
            }

            originalBodyCancelled = true;

            reportPhase("original.cancel.complete");
          },
        },
        { highWaterMark: 0 },
      );

      lateFinalWaiting = true;
      lateFinalReady.resolve();
      await releaseLateFinal.promise;
      return new Response(finalBody, { status: response.status, headers });
    }

    if (project === "node-response") {
      headers.set("x-h3-node-response", "srvx-node-response");
      return new NodeResponse(response.body, { status: response.status, headers });
    }

    if (project === "replace" || project === "consume") {
      if (project === "consume") await response.arrayBuffer();

      const body = project === "replace" ? "H3_REPLACED_RESPONSE" : "H3_CONSUMED_RESPONSE";

      headers.set("content-length", String(Buffer.byteLength(body)));
      return new Response(body, { status: 200, headers });
    }

    if (project === "transform") {
      const body = (await response.text()).toUpperCase();

      headers.set("content-length", String(Buffer.byteLength(body)));
      return new Response(body, { status: response.status, headers });
    }

    if (project === "same")
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });

    return response;
  });

  host = createH3NodeHostServer(resource, app, { keepAliveTimeout: 5_000 });
  app.use(async (event) => {
    if (event.url.pathname === "/__h3_backend/unread-post") {
      const body = await event.req.text();

      return new Response("fallthrough:" + body, { status: 200 });
    }

    if (event.url.pathname === "/app/missing") {
      fallbackCalls++;
      return new Response("backend fallback", { status: 200 });
    }

    return undefined;
  });

  let nativeServerClosed = false;

  host.server.once("close", () => {
    nativeServerClosed = true;
    reportPhase("native-server.closed");
  });
  host.server.listen(0, "127.0.0.1");
  await once(host.server, "listening");
  const address = host.server.address();

  if (!address || typeof address === "string")
    throw new TypeError("The Node/H3 host did not bind an IPv4 TCP listener");

  const origin = "http://127.0.0.1:" + address.port;
  const documentRequest = { headers: { accept: "text/html" } };

  /** @param {string} pathname @param {RequestInit} [init] */
  async function readResponse(pathname, init = {}) {
    const response = await fetch(new URL(pathname, origin), init);
    const body = await response.text();

    return {
      status: response.status,
      headers: {
        afterNext: response.headers.get("x-h3-after-next"),
        eventRequestKind: response.headers.get("x-h3-event-request-kind"),
        eventUrlPath: response.headers.get("x-h3-event-url-path"),
        onResponse: response.headers.get("x-h3-on-response"),
        preparedSuccess: response.headers.get("x-h3-prepared-success"),
        preparedError: response.headers.get("x-h3-prepared-error"),
        errorHook: response.headers.get("x-h3-error-hook"),
        nodeResponse: response.headers.get("x-h3-node-response"),
      },
      cookies: response.headers.getSetCookie(),
      body,
    };
  }

  reportPhase("same.wait");

  const same = await readResponse("/__h3/rewrite?project=same", {
    headers: { ...documentRequest.headers, "x-h3-delete": "remove-me" },
  });

  assert.equal(same.status, 200);
  assert.ok(same.body.includes("/app/child|true|set-value|first, second|true|true"));
  assert.deepEqual(same.headers, {
    afterNext: "ran",
    eventRequestKind: "node-wrapper",
    eventUrlPath: "/app/child",
    nodeResponse: null,
    onResponse: "awaited",
    preparedSuccess: "success-view",
    preparedError: null,
    errorHook: null,
  });
  assert.ok(same.cookies.includes("h3-success-prepared=1; Path=/; HttpOnly"));
  assert.ok(same.cookies.includes("h3-after-next=1; Path=/; HttpOnly"));
  assert.ok(same.cookies.includes("h3-terminal=awaited; Path=/; HttpOnly"));

  let onResponseReturned = false;
  const onResponseGate = readResponse(
    "/__h3/rewrite?project=on-response-gate",
    documentRequest,
  ).then((result) => {
    onResponseReturned = true;
    return result;
  });

  reportPhase("on-response.wait");

  await onResponseReady.promise;
  const onResponseState = await (await fetch(new URL("/state", controlOrigin))).json();

  assert.equal(onResponseState.onResponseCompleted, false);
  assert.equal(onResponseReturned, false);
  releaseOnResponse.resolve();
  const onResponseResult = await onResponseGate;

  assert.equal(onResponseResult.headers.onResponse, "awaited");
  assert.equal(onResponseReturned, true);

  const transformed = await readResponse("/__h3/rewrite?project=transform", documentRequest);

  assert.equal(transformed.status, 200);
  assert.match(transformed.body, /H3-REQUEST-STATE/u);

  const nodeResponse = await readResponse("/__h3/rewrite?project=node-response", documentRequest);

  assert.equal(nodeResponse.status, 200);
  assert.ok(nodeResponse.body.includes("/app/child|true|set-value"));
  assert.equal(nodeResponse.headers.nodeResponse, "srvx-node-response");

  const replaced = await readResponse("/__h3/rewrite?project=replace", documentRequest);

  assert.equal(replaced.body, "H3_REPLACED_RESPONSE");

  const consumed = await readResponse("/__h3/rewrite?project=consume", documentRequest);

  assert.equal(consumed.body, "H3_CONSUMED_RESPONSE");

  const head = await fetch(new URL("/__h3/rewrite?project=same", origin), {
    ...documentRequest,
    method: "HEAD",
  });
  const headBody = await head.arrayBuffer();

  assert.equal(head.status, 200);
  assert.equal(headBody.byteLength, 0);

  const unreadPost = await readResponse("/__h3_backend/unread-post", {
    method: "POST",
    body: "unread-post-body",
  });

  assert.equal(unreadPost.body, "fallthrough:unread-post-body");

  const claimedNotFound = await readResponse("/app/missing", documentRequest);

  assert.equal(claimedNotFound.status, 404);
  assert.match(claimedNotFound.body, /H3_NOT_FOUND/u);
  assert.equal(fallbackCalls, 0);
  assert.equal(claimedNotFound.headers.preparedError, "error-view");
  assert.ok(claimedNotFound.cookies.includes("h3-error-prepared=1; Path=/; HttpOnly"));

  const preClaimError = await readResponse("/__h3/pre-claim-error");

  assert.equal(preClaimError.status, 500);
  assert.equal(preClaimError.headers.errorHook, "handled");
  assert.ok(preClaimError.cookies.includes("h3-error-hook=1; Path=/; HttpOnly"));
  assert.ok(errors.includes("H3_PRE_CLAIM_FAILURE"));

  const postClaimError = await readResponse("/__h3/rewrite?project=post-error", documentRequest);

  assert.equal(postClaimError.status, 500);
  assert.equal(postClaimError.headers.errorHook, "handled");
  assert.equal(postClaimError.headers.preparedSuccess, null);
  assert.ok(errors.includes("H3_POST_CLAIM_FAILURE"));

  const heldPaths = new Map([
    ["/__h3/rewrite?project=after-selection", "after-selection"],
    ["/__h3/before-host?project=before-host-final", "before-host-final"],
    ["/__h3/rewrite?hold=loader&project=late-final", "late-final"],
  ]);

  host.server.prependListener("request", (incoming) => {
    const path = incoming.url ?? "";
    const project = heldPaths.get(path);

    if (!project) return;

    heldPaths.delete(path);

    incoming.socket.once("close", () => reportPhase(project + ".socket.closed"));
    reportPhase(project + ".request");
  });

  const afterSelectionAbort = new AbortController();
  const afterSelectionRequest = fetch(new URL("/__h3/rewrite?project=after-selection", origin), {
    ...documentRequest,
    signal: afterSelectionAbort.signal,
  }).then(
    () => "completed",
    (cause) => (cause instanceof Error ? cause.name : String(cause)),
  );

  reportPhase("after-selection.wait");

  await afterSelectionReady.promise;

  const beforeHostAbort = new AbortController();
  const beforeHostRequest = fetch(new URL("/__h3/before-host?project=before-host-final", origin), {
    ...documentRequest,
    signal: beforeHostAbort.signal,
  }).then(
    () => "completed",
    (cause) => (cause instanceof Error ? cause.name : String(cause)),
  );

  reportPhase("before-host.wait");

  await beforeHostReady.promise;

  const abortController = new AbortController();
  const lateRequest = fetch(new URL("/__h3/rewrite?hold=loader&project=late-final", origin), {
    ...documentRequest,
    signal: abortController.signal,
  }).then(
    () => "completed",
    (cause) => (cause instanceof Error ? cause.name : String(cause)),
  );

  reportPhase("loader.wait");

  await loaderReady.promise;
  afterSelectionAbort.abort();
  beforeHostAbort.abort();
  abortController.abort();

  const closePromise = host.close();

  function reportReaderStateAtClose() {
    reportPhase("close.settled");

    if (originalBodyCompleted) reportPhase("close.read.done");

    if (originalBodyCancelled) reportPhase("close.cancel.fulfilled");
  }

  closePromise.then(
    () => {
      closeSettled = true;

      reportReaderStateAtClose();
    },
    () => {
      closeSettled = true;

      reportReaderStateAtClose();
    },
  );

  reportPhase("close.called");

  assert.strictEqual(host.close(), closePromise);
  const beforeHostRelease = await (await fetch(new URL("/state", controlOrigin))).json();

  assert.equal(beforeHostRelease.closeSettled, false);
  releaseBeforeHost.resolve();

  reportPhase("before-host-final.wait");

  await beforeHostFinalReady.promise;
  const beforeHostFinalRelease = await (await fetch(new URL("/state", controlOrigin))).json();

  assert.equal(beforeHostFinalRelease.closeSettled, false);
  releaseBeforeHostFinal.resolve();
  const afterSelectionRelease = await (await fetch(new URL("/state", controlOrigin))).json();

  assert.equal(afterSelectionRelease.closeSettled, false);
  assert.equal(afterSelectionRelease.afterSelectionCompleted, false);
  releaseAfterSelection.resolve();

  const beforeLoaderRelease = await (await fetch(new URL("/state", controlOrigin))).json();

  assert.equal(beforeLoaderRelease.closeSettled, false);
  releaseLoader.resolve();

  reportPhase("late-final.wait");

  await lateFinalReady.promise;
  const beforeFinalSelection = await (await fetch(new URL("/state", controlOrigin))).json();

  assert.equal(beforeFinalSelection.closeSettled, false);
  assert.equal(beforeFinalSelection.originalBodyPullStarted, false);
  assert.equal(beforeFinalSelection.originalBodyCompleted, false);
  assert.equal(beforeFinalSelection.originalBodyCancelled, false);

  reportPhase("late-final.release");

  releaseLateFinal.resolve();

  const closeOutcome = await settle(closePromise);

  reportPhase("close." + closeOutcome.status);

  await lateRequest;
  const afterClose = await (await fetch(new URL("/state", controlOrigin))).json();

  assert.equal(nativeServerClosed, true);
  assert.equal(afterClose.lateFinalObserved, true);
  assert.equal(afterClose.beforeHostFinalCompleted, true);
  assert.equal(afterClose.afterSelectionCompleted, true);
  assert.ok(afterClose.originalBodyCompleted || afterClose.originalBodyCancelled);

  await beforeHostRequest;
  await afterSelectionRequest;

  reportPhase("cleanup.control.wait");

  const completedControl = controlServer;

  await new Promise((resolve, reject) => {
    completedControl.close((cause) => (cause ? reject(cause) : resolve(undefined)));
  });

  process.stdout.write(
    JSON.stringify({
      nodeVersion: process.version,
      hostingVersion: hostingManifest.version,
      h3Version: h3Manifest.version,
      srvxVersion: srvxManifest.version,
      target: captured.control.productionTarget.declaration,
      same,
      onResponseGate: {
        completedBeforeRelease: onResponseState.onResponseCompleted,
        returnedBeforeRelease: false,
        finalHeader: onResponseResult.headers.onResponse,
      },
      transformed: {
        status: transformed.status,
        includesUppercaseMarker: transformed.body.includes("H3-REQUEST-STATE"),
      },
      nodeResponse: {
        status: nodeResponse.status,
        bodyIncludesLoaderState: nodeResponse.body.includes("/app/child|true|set-value"),
        header: nodeResponse.headers.nodeResponse,
      },
      replaced: { status: replaced.status, body: replaced.body },
      consumed: { status: consumed.status, body: consumed.body },
      head: { status: head.status, bodyBytes: headBody.byteLength },
      unreadPost: { status: unreadPost.status, body: unreadPost.body },
      claimedNotFound,
      preClaimError,
      postClaimError,
      close: {
        cachedPromise: true,
        settledBeforeHostEntry: beforeHostRelease.closeSettled,
        settledBeforeHostFinalResponse: beforeHostFinalRelease.closeSettled,
        settledBeforeLoaderRelease: beforeLoaderRelease.closeSettled,
        settledBeforeFinalSelection: beforeFinalSelection.closeSettled,
        status: closeOutcome.status,
        error: closeOutcome.error,
        nativeServerClosed,
        lateFinalObserved: afterClose.lateFinalObserved,
        beforeHostFinalCompleted: afterClose.beforeHostFinalCompleted,
        afterSelectionCompleted: afterClose.afterSelectionCompleted,
        originalBodyPullStarted: afterClose.originalBodyPullStarted,
        originalBodyCompleted: afterClose.originalBodyCompleted,
        originalBodyCancelled: afterClose.originalBodyCancelled,
      },
      beforeHostRequestOutcome: await beforeHostRequest,
      afterSelectionRequestOutcome: await afterSelectionRequest,
      lateRequestOutcome: await lateRequest,
    }) + "\n",
  );
} catch (cause) {
  reportPhase("failed.before-cleanup");

  throw cause;
} finally {
  releaseLoader.resolve();
  releaseLateFinal.resolve();
  releaseOnResponse.resolve();
  releaseBeforeHost.resolve();
  releaseBeforeHostFinal.resolve();
  releaseAfterSelection.resolve();

  reportPhase("cleanup.host.wait");

  if (host) await host.close().catch(() => {});
  const remainingControl = controlServer;

  if (remainingControl?.listening)
    await new Promise((resolve) => remainingControl.close(() => resolve(undefined)));
}
