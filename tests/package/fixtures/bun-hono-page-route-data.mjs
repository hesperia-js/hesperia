import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { request as startHttpRequest } from "node:http";
import { join } from "node:path";
import { createTargetedHost, readTargetedBuild } from "@hesperia/hosting";
import { createBunHostServer } from "@hesperia/hosting/bun";
import { createHonoBunNativeMiddleware } from "@hesperia/hosting/hono/bun";
import { prepareBuild, writeBuild } from "@hesperia/tooling";
import { Hono } from "hono";

const root = process.cwd();
const routes = join(root, "src", "routes");
const mountURL = "/shop";
const target = { version: 1, runtime: "bun", profile: "hono" };
const requestWitness = "hesperia:installed-bun-hono-page:original-requests";
const disconnectToken = "disconnect";
/** @typedef {{ status: "fulfilled" } | { status: "rejected", cause: unknown }} Outcome */
/**
 * @type {{
 *   loaderStarted: PromiseWithResolvers<{request: Request, outcome: Promise<Outcome>}>,
 *   aborted: PromiseWithResolvers<{request: Request, cause: unknown}>,
 *   dispatch: PromiseWithResolvers<Outcome & {request: Request}>,
 *   fetchSettled: PromiseWithResolvers<unknown>,
 *   release: PromiseWithResolvers<void>
 * }}
 */
const disconnect = {
  loaderStarted: Promise.withResolvers(),
  aborted: Promise.withResolvers(),
  dispatch: Promise.withResolvers(),
  fetchSettled: Promise.withResolvers(),
  release: Promise.withResolvers(),
};
let loaderSettled = false;
let closeSettledBeforeLoader = false;

/**
 * @template T
 * @param {Promise<T>} promise
 * @param {string} label
 */
async function waitFor(promise, label) {
  /** @type {PromiseWithResolvers<never>} */
  const deadline = Promise.withResolvers();
  const timer = setTimeout(() => deadline.reject(new Error(label + " did not settle")), 5_000);

  try {
    return await Promise.race([promise, deadline.promise]);
  } finally {
    clearTimeout(timer);
  }
}

/** @param {Request} request */
function holdDisconnectLoader(request) {
  const signal = request.signal;

  assert.equal(signal.aborted, false);

  const onAbort = () => disconnect.aborted.resolve({ request, cause: signal.reason });

  signal.addEventListener("abort", onAbort, { once: true });

  const original = disconnect.release.promise.then(() => {
    signal.throwIfAborted();
    throw new Error("The loader was released before the native Request aborted");
  });
  /** @param {Outcome} outcome */
  const settled = (outcome) => {
    loaderSettled = true;
    signal.removeEventListener("abort", onAbort);

    return outcome;
  };
  const outcome = original.then(
    () => settled({ status: "fulfilled" }),
    (cause) => settled({ status: "rejected", cause }),
  );

  disconnect.loaderStarted.resolve({ request, outcome });

  return original;
}

/**
 * @param {import("@hesperia/hosting/bun").BunHostServer} listener
 * @param {URL} url
 */
async function checkLoaderDisconnect(listener, url) {
  const socketClosed = Promise.withResolvers();
  let receivedResponse = false;
  const client = startHttpRequest(
    url,
    {
      agent: false,
      headers: { accept: "text/html", "x-installed-loader-test": disconnectToken },
    },
    (response) => {
      receivedResponse = true;
      response.resume();
    },
  );

  client.once("error", () => undefined);
  client.once("socket", (socket) => socket.once("close", socketClosed.resolve));
  client.end();

  try {
    const loader = await waitFor(disconnect.loaderStarted.promise, "The original loader entry");

    assert.ok(client.socket && !client.socket.destroyed, "The client must still own a live socket");
    assert.equal(loader.request.signal.aborted, false);
    assert.equal(loaderSettled, false);
    assert.equal(receivedResponse, false);

    client.destroy();
    await waitFor(socketClosed.promise, "The client socket close");

    const abort = await waitFor(disconnect.aborted.promise, "The original Bun Request abort");
    const dispatch = await waitFor(disconnect.dispatch.promise, "The Hono dispatch outcome");

    assert.equal(abort.request, loader.request);
    assert.equal(dispatch.request, loader.request);
    assert.equal(loader.request.signal.aborted, true);
    assert.notEqual(abort.cause, undefined);
    assert.equal(abort.cause, loader.request.signal.reason);
    assert.equal(dispatch.status, "rejected");
    assert.equal(dispatch.cause, abort.cause);
    assert.equal(receivedResponse, false);

    await waitFor(disconnect.fetchSettled.promise, "The original Hono Fetch operation");

    const deadline = performance.now() + 5_000;

    while (listener.server.pendingRequests !== 0) {
      assert.ok(
        performance.now() < deadline,
        "Bun still counts the disconnected request as pending",
      );

      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    const closing = listener.close();
    let closeSettled = false;
    const observeClose = () => {
      closeSettled = true;
      closeSettledBeforeLoader = !loaderSettled;
    };

    void closing.then(observeClose, observeClose);
    assert.equal(listener.close(), closing);

    await new Promise((resolve) => setTimeout(resolve, 0));

    assert.equal(loaderSettled, false);
    assert.equal(closeSettled, false, "Host close must retain the original pending loader");

    disconnect.release.resolve();

    const outcome = await waitFor(loader.outcome, "The original disconnected loader settlement");

    assert.equal(outcome.status, "rejected");
    assert.equal(outcome.cause, abort.cause);
  } finally {
    client.destroy();
    disconnect.release.resolve();
  }
}

await mkdir(routes, { recursive: true });
await writeFile(join(root, "hesperia.config.json"), JSON.stringify({ mountURL, target }));
await writeFile(
  join(root, "app.tsx"),
  `import type { Component, Rendered } from "hesperia";

export default function App(props: Component.Props<{ children: Rendered }>) {
  return <html lang="en"><head><title>Installed Page</title></head><body>{props.children()}</body></html>;
}
`,
);
await writeFile(
  join(routes, "guard-helper.ts"),
  `import type { Route } from "hesperia/routing";

export const browserGuard: Route.Guard<"/"> = () => {
  if (typeof window === "undefined") throw new Error("Browser guard ran on the server");
  return false;
};
`,
);
await writeFile(
  join(routes, "loader-order.ts"),
  `const requestWitness = Symbol.for(${JSON.stringify(requestWitness)});
const completedParents = new WeakMap<Request, string>();

interface RequestWitness {
  readonly originalRequests: WeakSet<Request>;
  readonly childRequests: Request[];
  readonly holdDisconnectLoader: (request: Request) => Promise<never>;
}

function readRequestWitness(): RequestWitness {
  const witness = Reflect.get(globalThis, requestWitness) as RequestWitness | undefined;
  if (witness === undefined) throw new Error("The installed loader request witness is missing");
  return witness;
}

export function assertOriginalRequest(
  request: Request,
  witness = readRequestWitness(),
): void {
  if (!witness.originalRequests.has(request))
    throw new Error("A loader did not receive the original Bun and Hono Request");
}

export function holdDisconnectLoader(request: Request): Promise<never> {
  const witness = readRequestWitness();
  assertOriginalRequest(request, witness);

  return witness.holdDisconnectLoader(request);
}

export function requestToken(request: Request): string {
  const token = request.headers.get("x-installed-loader-test");
  if (token === null) throw new Error("The nested loader request has no test token");
  return token;
}

export function completeParent(request: Request, token: string): void {
  if (completedParents.has(request)) throw new Error("The parent ran twice for this request");
  completedParents.set(request, token);
}

export function takeCompletedParent(request: Request): string {
  const witness = readRequestWitness();
  witness.childRequests.push(request);
  assertOriginalRequest(request, witness);
  const token = requestToken(request);
  if (completedParents.get(request) !== token)
    throw new Error("The parent loader did not finish on this Request before the child");
  completedParents.delete(request);
  return token;
}
`,
);
await writeFile(
  join(routes, "+route.ts"),
  `import { route, type Route } from "hesperia/routing";
import { browserGuard } from "./guard-helper.ts";
import { assertOriginalRequest, completeParent, holdDisconnectLoader, requestToken } from "./loader-order.ts";

async function loadPage({ request, routeId }: Route.LoadContext) {
  assertOriginalRequest(request);
  if (routeId === "/nested") {
    const token = requestToken(request);
    if (token === "terminal")
      return new Response("installed parent selected response", { status: 409 });

    await Promise.resolve();
    completeParent(request, token);
  }

  return { marker: "installed loader value" };
}

export default route({
  guard: browserGuard,
  headers: { "x-route-root": "root" },
  render: {
    clientRender: "required",
    ssr: "required",
    stream: "forbidden",
    ssg: "forbidden",
    hydration: "required",
  },
  load: (context) => {
    if (
      context.routeId === "/nested" &&
      context.request.headers.get("x-installed-loader-test") === ${JSON.stringify(disconnectToken)}
    )
      return holdDisconnectLoader(context.request);

    return loadPage(context);
  },
});
`,
);
await writeFile(
  join(routes, "+page.tsx"),
  `import type { Page as HesperiaPage } from "hesperia";

function missingProps(): never { throw new Error("The Host must supply Page props"); }

function Screen(props: HesperiaPage.Props = missingProps()) {
  const marker: string = props.routeData["/"]().marker;
  return <main><output id="installed-loader-value">{marker}</output></main>;
}

export { Screen as default };
`,
);

await mkdir(join(routes, "nested"), { recursive: true });
await writeFile(
  join(routes, "nested", "+route.ts"),
  `import { route } from "hesperia/routing";
import { takeCompletedParent } from "../loader-order.ts";

export default route({
  render: {
    clientRender: "required",
    ssr: "required",
    stream: "forbidden",
    ssg: "forbidden",
    hydration: "required",
  },
  load: async ({ request }) => {
    const token = takeCompletedParent(request);
    if (token === "present-undefined") return undefined;
    return { childMarker: "installed child loader value " + token };
  },
});
`,
);
await writeFile(
  join(routes, "nested", "+page.tsx"),
  `import type { Page as HesperiaPage, Rendered } from "hesperia";

function NestedScreen(props: HesperiaPage.Props): Rendered;
function NestedScreen(props: HesperiaPage.Props) {
  type Child = ReturnType<Parameters<typeof NestedScreen>[0]["routeData"]["/nested"]>;
  const parentMarker: string = props.routeData["/"]().marker;
  if (!Object.hasOwn(props.routeData, "/nested")) throw new Error("Missing child loader result");
  const child: Child = props.routeData["/nested"]();
  const childMarker: string = child === undefined
    ? "installed child loader returned undefined"
    : child.childMarker;
  return <main><output id="installed-nested-loader-value">{parentMarker}|{childMarker}</output></main>;
}

export { NestedScreen as default };
`,
);

const buildDirectory = await writeBuild(root, await prepareBuild(root));
const capture = await readTargetedBuild(buildDirectory);

assert.ok("deployment" in capture, "Expected a V4 deployment capture");
assert.equal(capture.version, 4);
assert.equal(capture.control.kind, "server");
assert.ok("serverFiles" in capture.inventory, "Expected a server inventory");
assert.equal(capture.control.productionTarget.descriptorIdentity, "hesperia.target/bun-hono/1");
assert.deepEqual(capture.control.productionTarget.declaration, target);
assert.equal(capture.inventory.hosting.version, 3);
assert.deepEqual(capture.inventory.hosting.routeLoadPrograms, [
  { view: "page", routeId: "/", actionRouteIds: ["/"] },
  { view: "page", routeId: "/nested", actionRouteIds: ["/", "/nested"] },
]);

const resource = await createTargetedHost(capture);
const failures = [];
const requestWitnessKey = Symbol.for(requestWitness);
let requestWitnessInstalled = false;
let listener;
/** @type {Request[]} */
const childRequests = [];
const nestedCases = [
  { token: "first", expectedMarker: "installed child loader value first" },
  { token: "second", expectedMarker: "installed child loader value second" },
  { token: "present-undefined", expectedMarker: "installed child loader returned undefined" },
];

try {
  assert.equal(resource.kind, "server");
  assert.equal(resource.host.mount.pathname, mountURL);

  const app = new Hono();
  const dispatch = createHonoBunNativeMiddleware(resource);
  const originalRequests = new WeakSet();

  assert.equal(Object.hasOwn(globalThis, requestWitnessKey), false);
  Object.defineProperty(globalThis, requestWitnessKey, {
    configurable: true,
    value: { originalRequests, childRequests, holdDisconnectLoader },
  });
  requestWitnessInstalled = true;

  /** @type {string[]} */
  const middlewarePaths = [];

  app.use("*", (context, next) => {
    assert.ok(originalRequests.has(context.req.raw));
    middlewarePaths.push(context.req.path);

    const request = context.req.raw;
    const operation = dispatch(context, next);

    if (request.headers.get("x-installed-loader-test") === disconnectToken) {
      void operation.then(
        () => disconnect.dispatch.resolve({ request, status: "fulfilled" }),
        (cause) => disconnect.dispatch.resolve({ request, status: "rejected", cause }),
      );
    }

    return operation;
  });
  app.get("/backend-status", (context) => context.json({ owner: "hono" }));

  listener = await createBunHostServer(resource, {
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, server) {
      originalRequests.add(request);

      const response = app.fetch(request, { server });

      if (request.headers.get("x-installed-loader-test") === disconnectToken) {
        void Promise.resolve(response).then(
          disconnect.fetchSettled.resolve,
          disconnect.fetchSettled.resolve,
        );
      }

      return response;
    },
  });

  const response = await fetch(new URL(mountURL, listener.server.url), {
    headers: { accept: "text/html" },
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
  });

  let outputs = 0;
  let rendered = "";

  await new HTMLRewriter()
    .on("output#installed-loader-value", {
      element() {
        outputs++;
      },
      text(chunk) {
        rendered += chunk.text;
      },
    })
    .transform(response)
    .text();

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-route-root"), "root");
  assert.equal(outputs, 1);
  assert.equal(rendered, "installed loader value");

  const listenerURL = listener.server.url;
  const nestedURL = new URL(mountURL + "/nested", listenerURL);

  const nestedResults = await Promise.allSettled(
    nestedCases.map(async ({ token, expectedMarker }) => {
      const nestedResponse = await fetch(nestedURL, {
        headers: { accept: "text/html", "x-installed-loader-test": token },
        redirect: "manual",
        signal: AbortSignal.timeout(10_000),
      });

      let nestedOutputs = 0;
      let nestedRendered = "";

      await new HTMLRewriter()
        .on("output#installed-nested-loader-value", {
          element() {
            nestedOutputs++;
          },
          text(chunk) {
            nestedRendered += chunk.text;
          },
        })
        .transform(nestedResponse)
        .text();

      assert.equal(nestedResponse.status, 200);
      assert.equal(nestedOutputs, 1);
      assert.equal(nestedRendered, "installed loader value|" + expectedMarker);
    }),
  );

  for (const result of nestedResults) {
    if (result.status === "rejected") failures.push(result.reason);
  }

  const terminal = await fetch(nestedURL, {
    headers: { accept: "text/html", "x-installed-loader-test": "terminal" },
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
  });
  const terminalBody = await terminal.text();

  assert.equal(terminal.status, 409);
  assert.equal(terminalBody, "installed parent selected response");

  const backend = await fetch(new URL("/backend-status", listener.server.url), {
    headers: { accept: "application/json" },
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
  });
  const backendBody = await backend.json();

  assert.equal(backend.status, 200);
  assert.deepEqual(backendBody, { owner: "hono" });
  assert.deepEqual(middlewarePaths, [
    mountURL,
    ...nestedCases.map(() => nestedURL.pathname),
    nestedURL.pathname,
    "/backend-status",
  ]);

  await checkLoaderDisconnect(listener, nestedURL);
} catch (cause) {
  failures.push(cause);
}

try {
  await (listener ?? resource).close();

  if (failures.length === 0) {
    assert.equal(closeSettledBeforeLoader, false);

    const childTokens = childRequests
      .map((request) => request.headers.get("x-installed-loader-test"))
      .sort();

    assert.deepEqual(childTokens, nestedCases.map(({ token }) => token).sort());
  }
} catch (cause) {
  failures.push(cause);
}

if (requestWitnessInstalled && !Reflect.deleteProperty(globalThis, requestWitnessKey))
  failures.push(new Error("The installed loader request witness could not be retired"));

if (failures.length > 1)
  throw new AggregateError(failures, "Installed Page request and close failed");

if (failures.length === 1) throw failures[0];
