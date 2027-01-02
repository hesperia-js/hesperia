// The package imports resolve only after this fixture is copied to the installed external app.
// @ts-nocheck
import { createHost, readBuild } from "@hesperia/hosting";
import { join } from "node:path";

const root = process.cwd();
const captured = await readBuild(join(root, ".hesperia", "build"));
const rootHost = await createHost(captured, { mountURL: "/" });
const dashboardHost = await createHost(captured, { mountURL: "/dashboard" });
const rootServer = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: (request) => rootHost.handle(request) ?? new Response(null, { status: 404 }),
});
const dashboardServer = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: (request) => dashboardHost.handle(request) ?? new Response(null, { status: 404 }),
});

console.log(
  JSON.stringify({
    rootURL: rootServer.url.href,
    dashboardURL: dashboardServer.url.href,
    hosting: captured.hosting,
  }),
);
