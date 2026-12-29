import assert from "node:assert/strict";
import { isAbsolute } from "node:path";
import { createInterface } from "node:readline";
import { createTargetedHost, readTargetedBuild } from "@hesperia/hosting";
import { createBunHostServer } from "@hesperia/hosting/bun";
import { createHonoBunNativeMiddleware } from "@hesperia/hosting/hono/bun";
import { prepareBuild, writeBuild } from "@hesperia/tooling";
import { Hono } from "hono";

const [root, ...extra] = process.argv.slice(2);

if (!root || !isAbsolute(root) || extra.length)
  throw new TypeError("Expected one absolute app root");

const directory = await writeBuild(root, await prepareBuild(root));
const capture = await readTargetedBuild(directory);

assert.ok("deployment" in capture);
assert.equal(capture.control.kind, "server");
assert.equal(capture.control.productionTarget.descriptorIdentity, "hesperia.target/bun-hono/1");

const resource = await createTargetedHost(capture);
const failures = [];
let listener;

try {
  assert.equal(resource.kind, "server");
  const app = new Hono();

  app.use("*", createHonoBunNativeMiddleware(resource));
  listener = await createBunHostServer(resource, {
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, server) {
      return app.fetch(request, { server });
    },
  });
  const origin = new URL(listener.server.url).origin;

  process.stdout.write(JSON.stringify({ kind: "channel-resume-listener", origin }) + "\n");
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

  if (!received) throw new Error("Channel listener control closed before shutdown");
} catch (cause) {
  failures.push(cause);
}

try {
  await (listener ?? resource).close();
} catch (cause) {
  failures.push(cause);
}

if (failures.length > 1)
  throw new AggregateError(failures, "Channel listener and close failed", { cause: failures[0] });

if (failures.length === 1) throw failures[0];
