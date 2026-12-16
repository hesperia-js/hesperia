import assert from "node:assert/strict";
import { isAbsolute } from "node:path";
import { createInterface } from "node:readline";
import { createTargetedHost, readTargetedBuild } from "@hesperia/hosting";
import { createBunHostServer } from "@hesperia/hosting/bun";
import { createHonoBunNativeMiddleware } from "@hesperia/hosting/hono/bun";
import { prepareBuild, ProjectError, writeBuild } from "@hesperia/tooling";
import { Hono } from "hono";

const [root, ...extra] = process.argv.slice(2);

if (!root || !isAbsolute(root) || extra.length !== 0)
  throw new TypeError("Expected one absolute authored application root");

let buildDirectory;

try {
  buildDirectory = await writeBuild(root, await prepareBuild(root));
} catch (error) {
  try {
    if (error instanceof ProjectError)
      console.error(
        "Installed Query project diagnostics",
        JSON.stringify(
          error.diagnostics.slice(0, 6).map(({ code, filename, message }) => ({
            code,
            filename: filename?.replaceAll(root, "<app>").slice(-140),
            message: message.slice(0, 320),
          })),
        ),
      );
  } catch {
    // Reporting must preserve the original build rejection.
  }

  throw error;
}

const capture = await readTargetedBuild(buildDirectory);

assert.ok("deployment" in capture, "Expected a V4 deployment capture");
assert.equal(capture.version, 4);
assert.equal(capture.control.kind, "server");
assert.ok("serverFiles" in capture.inventory, "Expected a server inventory");
assert.equal(capture.control.productionTarget.descriptorIdentity, "hesperia.target/bun-hono/1");
assert.deepEqual(capture.control.productionTarget.declaration, {
  version: 1,
  runtime: "bun",
  profile: "hono",
});

const supplierMarker = "Private Query binding requires the original request URL";
let foundSupplier = false;

for (const [path, file] of capture.inventory.serverFiles) {
  if (/\.m?js$/u.test(path) && (await file.text()).includes(supplierMarker)) {
    foundSupplier = true;
    break;
  }
}

assert.ok(foundSupplier, "Expected the Query supplier in the server's JavaScript");

for (const files of [capture.inventory.files, capture.inventory.publicFiles]) {
  for (const [path, file] of files) {
    assert.ok(
      !(await file.text()).includes(supplierMarker),
      `Exposed the Query supplier in ${path}`,
    );
  }
}

const resource = await createTargetedHost(capture);
const failures = [];
let listener;

try {
  assert.equal(resource.kind, "server");

  const app = new Hono();
  const dispatch = createHonoBunNativeMiddleware(resource);

  app.use("*", dispatch);
  listener = await createBunHostServer(resource, {
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, server) {
      return app.fetch(request, { server });
    },
  });

  const origin = new URL(listener.server.url).origin;

  process.stdout.write(`${JSON.stringify({ kind: "q15-listener", origin })}\n`);

  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  let received = false;

  try {
    for await (const _line of lines) {
      received = true;
      break;
    }
  } finally {
    lines.close();
  }

  if (!received) throw new Error("The listener control closed before the shutdown line");
} catch (cause) {
  failures.push(cause);
}

try {
  await (listener ?? resource).close();
} catch (cause) {
  failures.push(cause);
}

if (failures.length > 1)
  throw new AggregateError(failures, "Installed Query listener and close failed", {
    cause: failures[0],
  });

if (failures.length === 1) throw failures[0];
