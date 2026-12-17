import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createTargetedHost, readTargetedBuild } from "@hesperia/hosting";
import { createBunHostServer } from "@hesperia/hosting/bun";
import { createHonoBunNativeMiddleware } from "@hesperia/hosting/hono/bun";
import { prepareBuild, writeBuild } from "@hesperia/tooling";
import { decodeResumeGraph } from "hesperia/runtime";
import { Hono } from "hono";

const root = process.cwd();
const routes = join(root, "src", "routes");
const mountURL = "/mixed";
const target = { version: 1, runtime: "bun", profile: "hono" };
const mediaType = "application/vnd.hesperia.route-data+json;version=1";

await mkdir(routes, { recursive: true });
await writeFile(join(root, "hesperia.config.json"), JSON.stringify({ mountURL, target }));
await writeFile(
  join(root, "app.tsx"),
  `import type { Component, Rendered } from "hesperia";

export default function App(props: Component.Props<{ children: Rendered }>) {
  return <html lang="en"><head><title>Mixed routes</title></head><body>{props.children()}</body></html>;
}
`,
);
await writeFile(
  join(routes, "loader-order.ts"),
  `export const completedParents = new WeakSet<Request>();

export function token(request: Request): string {
  const value = request.headers.get("x-mixed-route-token");
  if (value === null) throw new Error("The loader request has no token");

  return value;
}
`,
);
await writeFile(
  join(routes, "+route.ts"),
  `import { route } from "hesperia/routing";
import { completedParents, token } from "./loader-order.ts";

export default route({
  load: async ({ request }) => {
    const marker = "root:" + token(request);
    await Promise.resolve();
    if (completedParents.has(request)) throw new Error("The root loader ran twice");
    completedParents.add(request);

    return { marker };
  },
});
`,
);

for (const { branch, server } of [
  { branch: "server", server: true },
  { branch: "browser-only", server: false },
]) {
  const directory = join(routes, branch);
  const routeId = JSON.stringify("/" + branch);
  const policy = JSON.stringify({
    clientRender: "required",
    ssr: server ? "required" : "forbidden",
    stream: "forbidden",
    ssg: "forbidden",
    hydration: server ? "required" : "forbidden",
  });

  await mkdir(directory);
  await writeFile(
    join(directory, "+route.ts"),
    `import { route } from "hesperia/routing";
import { completedParents, token } from "../loader-order.ts";

export default route({
  render: ${policy},
  load: ({ request }) => {
    if (!completedParents.delete(request))
      throw new Error("The root loader did not finish on this Request before the leaf");

    return { marker: ${JSON.stringify(branch + ":")} + token(request) };
  },
});
`,
  );
  await writeFile(
    join(directory, "+page.tsx"),
    `import type { Page as HesperiaPage } from "hesperia";

export default function Page(props: HesperiaPage.Props) {
  const parent: string = props.routeData["/"]().marker;
  const leaf: string = props.routeData[${routeId}]().marker;

  return <main><output id="mixed-loader-value">{parent}|{leaf}</output></main>;
}
`,
  );
}

const built = await writeBuild(root, await prepareBuild(root));
const capture = await readTargetedBuild(built);

assert.ok("deployment" in capture, "Expected a V4 deployment capture");
assert.equal(capture.version, 4);
assert.equal(capture.control.kind, "server");
assert.ok("serverFiles" in capture.inventory, "Expected a server inventory");
assert.equal(capture.control.productionTarget.descriptorIdentity, "hesperia.target/bun-hono/1");
assert.deepEqual(capture.control.productionTarget.declaration, target);
assert.equal(capture.inventory.hosting.version, 3);
assert.deepEqual(
  capture.inventory.hosting.serverPages.map(({ routeId, view, projection }) => ({
    routeId,
    view: view ?? "page",
    projection,
  })),
  [
    {
      routeId: "/server",
      view: "page",
      projection: {
        producer: "ssr",
        activation: "hydrate",
        delivery: "complete",
        hydrationMismatch: "client-remount",
      },
    },
  ],
);
assert.ok(capture.inventory.hosting.routeLoadPrograms, "Missing mixed route loader programs");
assert.deepEqual(
  [...capture.inventory.hosting.routeLoadPrograms].sort((left, right) =>
    left.routeId.localeCompare(right.routeId),
  ),
  [
    { view: "page", routeId: "/browser-only", actionRouteIds: ["/", "/browser-only"] },
    { view: "page", routeId: "/server", actionRouteIds: ["/", "/server"] },
  ],
);

const resource = await createTargetedHost(capture);
const failures = [];
let listener;

try {
  assert.equal(resource.kind, "server");
  assert.equal(resource.host.mount.pathname, mountURL);

  const app = new Hono();

  app.use("*", createHonoBunNativeMiddleware(resource));

  listener = await createBunHostServer(resource, {
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request, server) => app.fetch(request, { server }),
  });

  const ssr = await fetch(new URL(mountURL + "/server", listener.server.url), {
    headers: { accept: "text/html", "x-mixed-route-token": "ssr" },
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
  });
  let rendered = "";
  let serverOutputs = 0;

  await new HTMLRewriter()
    .on("output#mixed-loader-value", {
      element() {
        serverOutputs++;
      },
      text(chunk) {
        rendered += chunk.text;
      },
    })
    .transform(ssr)
    .text();

  assert.equal(ssr.status, 200);
  assert.equal(serverOutputs, 1);
  assert.equal(rendered, "root:ssr|server:ssr");

  const browserURL = new URL(mountURL + "/browser-only?term=mixed", listener.server.url);
  const browserDocument = await fetch(browserURL, {
    headers: { accept: "text/html" },
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
  });
  let browserServerOutputs = 0;
  /** @type {string[]} */
  const startupSources = [];

  await new HTMLRewriter()
    .on("output#mixed-loader-value", {
      element() {
        browserServerOutputs++;
      },
    })
    .on('script[type="module"][src]', {
      element(element) {
        const source = element.getAttribute("src");

        assert.ok(source, "Expected a nonempty module source");
        startupSources.push(source);
      },
    })
    .transform(browserDocument)
    .text();

  assert.equal(browserDocument.status, 200);
  assert.match(browserDocument.headers.get("content-type") ?? "", /^text\/html\b/u);
  assert.equal(browserServerOutputs, 0);
  assert.deepEqual(startupSources, [mountURL + "/_hesperia/startup.js"]);

  const [startupSource] = startupSources;

  assert.ok(startupSource);
  const startup = await fetch(new URL(startupSource, listener.server.url), {
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
  });

  assert.equal(startup.status, 200);
  assert.match(startup.headers.get("content-type") ?? "", /^text\/javascript\b/u);
  assert.match(await startup.text(), /\S/u);

  const data = await fetch(browserURL, {
    headers: { accept: mediaType, "x-mixed-route-token": "browser" },
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
  });

  assert.equal(data.status, 200);
  assert.equal(data.headers.get("content-type"), mediaType);

  const envelope = await data.json();

  assert.equal(envelope.version, 1);
  assert.equal(envelope.kind, "route-data");
  assert.equal(envelope.view, "page");
  assert.equal(envelope.routeId, "/browser-only");
  assert.equal(envelope.querySearch, "?term=mixed");
  assert.equal(envelope.transfer.version, 1);
  assert.deepEqual(decodeResumeGraph(envelope.transfer.graph), [
    { producingRouteId: "/", value: { marker: "root:browser" } },
    { producingRouteId: "/browser-only", value: { marker: "browser-only:browser" } },
  ]);
} catch (cause) {
  failures.push(cause);
}

try {
  await (listener ?? resource).close();
} catch (cause) {
  failures.push(cause);
}

if (failures.length > 1)
  throw new AggregateError(failures, "Installed mixed Bun/Hono requests and close failed");

if (failures.length === 1) throw failures[0];
