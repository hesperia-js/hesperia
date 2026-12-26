import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { writeSync } from "node:fs";
import { readFile, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { H3 } from "h3";
import { createTargetedHost, readTargetedBuild } from "@hesperia/hosting";
import { createBunHostServer } from "@hesperia/hosting/bun";
import { createH3BunNativeMiddleware } from "@hesperia/hosting/h3/bun";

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
  let entry = import.meta.resolve(specifier);

  if (entry.startsWith("file:")) entry = fileURLToPath(entry);
  let directory = dirname(await realpath(entry));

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

/** @param {string} resolved */
async function resolvedFile(resolved) {
  return realpath(resolved.startsWith("file:") ? fileURLToPath(resolved) : resolved);
}

const [buildDirectoryArgument, expectedHostingVersion] = process.argv.slice(2);

if (!buildDirectoryArgument || !expectedHostingVersion)
  throw new TypeError("Expected the completed Bun/H3 build and installed Hosting version");

if (Bun.version !== "1.4.4") throw new TypeError("The H3 Bun process must use Bun 1.4.4");

reportPhase("runtime.enter");

const buildDirectory = await realpath(buildDirectoryArgument);
const [hostingManifest, h3Manifest, srvxManifest] = await Promise.all([
  readInstalledManifest("@hesperia/hosting/h3/bun", "@hesperia/hosting"),
  readInstalledManifest("h3", "h3"),
  readInstalledManifest("srvx", "srvx"),
]);

assert.equal(hostingManifest.version, expectedHostingVersion);
assert.equal(h3Manifest.version, "2.0.8");
assert.equal(srvxManifest.version, "1.0.6");

const resolutionEntries = await Promise.all(
  [
    ["@hesperia/hosting/h3/bun", import.meta.resolve("@hesperia/hosting/h3/bun")],
    ["h3", import.meta.resolve("h3")],
    ["srvx", import.meta.resolve("srvx")],
  ].map(async ([specifier, resolved]) => ({ specifier, path: await resolvedFile(resolved) })),
);

const captured = await readTargetedBuild(buildDirectory);

if (!("control" in captured) || captured.control.kind !== "server")
  throw new TypeError("The installed capture must contain a targeted server build");

assert.deepEqual(captured.control.productionTarget.declaration, {
  version: 1,
  runtime: "bun",
  profile: "h3",
});

const resource = await createTargetedHost(captured);

if (resource.kind !== "server")
  throw new TypeError("The Bun/H3 capture did not create a server resource");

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
/** @type {string[]} */
const errors = [];
/** @type {Awaited<ReturnType<typeof createBunHostServer>> | undefined} */
let host;
/** @type {Bun.Server<undefined> | undefined} */
let controlServer;
/** @type {WeakSet<Request>} */
const nativeCallbackRequests = new WeakSet();

/** @param {string} phase */
function reportPhase(phase) {
  try {
    writeSync(2, `[hesperia-h3-bun] ${phase}\n`);
  } catch {
    // Preserve the consumer result if stderr is unavailable.
  }
}

try {
  controlServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);

      if (url.pathname === "/wait-loader") {
        loaderWaiting = true;
        loaderReady.resolve();
        await releaseLoader.promise;
        return new Response("released");
      }

      if (url.pathname === "/state")
        return Response.json({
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
        });

      return new Response(null, { status: 404 });
    },
  });
  const controlOrigin = controlServer.url.origin;
  const app = new H3({
    async onResponse(response, event) {
      const project = event.url.searchParams.get("project");
      const eventRequestKind = nativeCallbackRequests.has(event.req)
        ? "bun-native-callback"
        : "other";

      response.headers.set("x-h3-event-request-kind", eventRequestKind);
      response.headers.set("x-h3-event-url-path", event.url.pathname);

      if (nativeCallbackRequests.has(event.req))
        response.headers.set("x-h3-original-request-path", new URL(event.req.url).pathname);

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
    if (!isNativeRequest(event.req) || !nativeCallbackRequests.has(event.req))
      throw new TypeError("Bun H3 event.req differs from the native callback Request");

    if (event.url.pathname === "/__h3/pre-claim-error") throw new Error("H3_PRE_CLAIM_FAILURE");

    if (
      event.url.pathname === "/app/child" &&
      event.url.searchParams.get("phase") === "before-host"
    ) {
      beforeHostWaiting = true;
      beforeHostReady.resolve();
      await releaseBeforeHost.promise;
    }

    if (event.url.pathname === "/__h3/rewrite-backend")
      event.url.pathname = "/__h3_backend/rewritten";

    if (event.url.pathname === "/app/child") {
      event.req.headers.set("x-h3-set", "set-value");
      event.req.headers.append("x-h3-append", "first");
      event.req.headers.append("x-h3-append", "second");
      event.req.headers.delete("x-h3-delete");
      event.req.headers.set("x-h3-control-origin", controlOrigin);

      if (event.url.searchParams.get("view") === "rewritten")
        event.url.pathname = "/__h3/rewrite-view";
    }

    return next();
  });

  const nativeDispatch = new WeakMap();

  app.use(async (event, next) => {
    const response = await next();

    if (!response) return response;

    if (!(response instanceof Response)) {
      try {
        console.error(
          "Installed Bun H3 non-Response middleware result",
          JSON.stringify({
            requestPath: new URL(event.req.url).pathname,
            eventPath: event.url.pathname,
            nativeDispatch: nativeDispatch.get(event.req) ?? "not-invoked",
            resultType: typeof response,
            symbol:
              typeof response === "symbol"
                ? (Symbol.keyFor(response) ?? response.description)
                : undefined,
          }),
        );
      } catch {
        // Reporting must preserve the original response assertion.
      }
    }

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

  const nativeMiddleware = createH3BunNativeMiddleware(resource);

  app.use((event, next) => {
    nativeDispatch.set(event.req, "invoked");
    return nativeMiddleware(event, () => {
      nativeDispatch.set(event.req, "fell-through");
      return next();
    });
  });
  /** @param {Request} request */
  function observeNativeFetch(request) {
    nativeCallbackRequests.add(request);

    return app.fetch(request);
  }

  host = await createBunHostServer(resource, {
    hostname: "127.0.0.1",
    port: 0,
    fetch: observeNativeFetch,
  });
  app.use(async (event) => {
    if (event.url.pathname === "/__h3_backend/unread-post") {
      const body = await event.req.text();

      return new Response("fallthrough:" + body, { status: 200 });
    }

    if (event.url.pathname === "/__h3_backend/rewritten")
      return new Response("rewritten-backend-fallthrough", { status: 200 });

    if (event.url.pathname === "/app/missing") {
      fallbackCalls++;
      return new Response("backend fallback", { status: 200 });
    }

    return undefined;
  });

  const origin = host.server.url.origin;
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
        originalRequestPath: response.headers.get("x-h3-original-request-path"),
        nodeResponse: response.headers.get("x-h3-node-response"),
        onResponse: response.headers.get("x-h3-on-response"),
        preparedSuccess: response.headers.get("x-h3-prepared-success"),
        preparedError: response.headers.get("x-h3-prepared-error"),
        errorHook: response.headers.get("x-h3-error-hook"),
      },
      cookies: response.headers.getSetCookie(),
      body,
    };
  }

  reportPhase("same.wait");

  const same = await readResponse("/app/child?project=same&view=rewritten", {
    headers: { ...documentRequest.headers, "x-h3-delete": "remove-me" },
  });

  assert.equal(same.status, 200);
  assert.ok(same.body.includes("/app/child|true|set-value|first, second|true|true"));
  assert.equal(same.headers.eventRequestKind, "bun-native-callback");
  assert.equal(same.headers.preparedSuccess, "success-view");
  assert.ok(same.cookies.includes("h3-success-prepared=1; Path=/; HttpOnly"));
  assert.ok(same.cookies.includes("h3-after-next=1; Path=/; HttpOnly"));
  assert.ok(same.cookies.includes("h3-terminal=awaited; Path=/; HttpOnly"));

  let onResponseReturned = false;
  const onResponseGate = readResponse("/app/child?project=on-response-gate", documentRequest).then(
    (result) => {
      onResponseReturned = true;
      return result;
    },
  );

  reportPhase("on-response.wait");

  await onResponseReady.promise;
  const onResponseState = await (await fetch(new URL("/state", controlOrigin))).json();

  assert.equal(onResponseState.onResponseCompleted, false);
  assert.equal(onResponseReturned, false);
  releaseOnResponse.resolve();
  const onResponseResult = await onResponseGate;

  assert.equal(onResponseResult.headers.onResponse, "awaited");
  assert.equal(onResponseReturned, true);

  const rewrittenFallback = await readResponse("/__h3/rewrite-backend");

  assert.equal(rewrittenFallback.status, 200);
  assert.equal(rewrittenFallback.body, "rewritten-backend-fallthrough");
  assert.equal(rewrittenFallback.headers.eventUrlPath, "/__h3_backend/rewritten");
  assert.equal(rewrittenFallback.headers.originalRequestPath, "/__h3/rewrite-backend");

  const transformed = await readResponse("/app/child?project=transform", documentRequest);

  assert.equal(transformed.status, 200);
  assert.match(transformed.body, /H3-REQUEST-STATE/u);

  const replaced = await readResponse("/app/child?project=replace", documentRequest);

  assert.equal(replaced.body, "H3_REPLACED_RESPONSE");

  const consumed = await readResponse("/app/child?project=consume", documentRequest);

  assert.equal(consumed.body, "H3_CONSUMED_RESPONSE");

  const head = await fetch(new URL("/app/child?project=same&view=rewritten", origin), {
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

  const postClaimError = await readResponse("/app/child?project=post-error", documentRequest);

  assert.equal(postClaimError.status, 500);
  assert.equal(postClaimError.headers.errorHook, "handled");
  assert.equal(postClaimError.headers.preparedSuccess, null);
  assert.ok(errors.includes("H3_POST_CLAIM_FAILURE"));

  const afterSelectionAbort = new AbortController();
  const afterSelectionRequest = fetch(new URL("/app/child?project=after-selection", origin), {
    ...documentRequest,
    signal: afterSelectionAbort.signal,
  }).then(
    () => "completed",
    (cause) => (cause instanceof Error ? cause.name : String(cause)),
  );

  reportPhase("after-selection.wait");

  await afterSelectionReady.promise;

  const beforeHostAbort = new AbortController();
  const beforeHostRequest = fetch(
    new URL("/app/child?phase=before-host&project=before-host-final", origin),
    { ...documentRequest, signal: beforeHostAbort.signal },
  ).then(
    () => "completed",
    (cause) => (cause instanceof Error ? cause.name : String(cause)),
  );

  reportPhase("before-host.wait");

  await beforeHostReady.promise;

  const abortController = new AbortController();
  const lateRequest = fetch(new URL("/app/child?hold=loader&project=late-final", origin), {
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

  await beforeHostRequest;
  await lateRequest;
  const afterClose = await (await fetch(new URL("/state", controlOrigin))).json();

  assert.equal(afterClose.lateFinalObserved, true);

  reportPhase("listener.check");

  const listenerAvailableAfterClose = await fetch(origin).then(
    () => true,
    () => false,
  );

  assert.equal(listenerAvailableAfterClose, false);
  assert.equal(afterClose.beforeHostFinalCompleted, true);
  assert.equal(afterClose.afterSelectionCompleted, true);
  assert.ok(afterClose.originalBodyCompleted || afterClose.originalBodyCancelled);

  process.stdout.write(
    JSON.stringify({
      bunVersion: Bun.version,
      hostingVersion: hostingManifest.version,
      h3Version: h3Manifest.version,
      srvxVersion: srvxManifest.version,
      target: captured.control.productionTarget.declaration,
      resolutionCwd: await realpath(process.cwd()),
      resolutionEntries,
      same,
      rewrittenFallback,
      onResponseGate: {
        completedBeforeRelease: onResponseState.onResponseCompleted,
        returnedBeforeRelease: false,
        finalHeader: onResponseResult.headers.onResponse,
      },
      transformed: {
        status: transformed.status,
        includesUppercaseMarker: transformed.body.includes("H3-REQUEST-STATE"),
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
        lateFinalObserved: afterClose.lateFinalObserved,
        beforeHostFinalCompleted: afterClose.beforeHostFinalCompleted,
        afterSelectionCompleted: afterClose.afterSelectionCompleted,
        originalBodyPullStarted: afterClose.originalBodyPullStarted,
        originalBodyCompleted: afterClose.originalBodyCompleted,
        originalBodyCancelled: afterClose.originalBodyCancelled,
        listenerUnavailableAfterClose: !listenerAvailableAfterClose,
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
  else await resource.close().catch(() => {});

  reportPhase("cleanup.control.wait");

  if (controlServer) await controlServer.stop(true);
}
