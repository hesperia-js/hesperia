import assert from "node:assert/strict";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import { createTargetedHost, readTargetedBuild } from "@hesperia/hosting";
import { createBunHostServer } from "@hesperia/hosting/bun";
import { createHonoBunNativeMiddleware } from "@hesperia/hosting/hono/bun";
import { prepareBuild, writeBuild } from "@hesperia/tooling";
import { Hono } from "hono";

const [root, ...extra] = process.argv.slice(2);

if (!root || !isAbsolute(root) || extra.length)
  throw new TypeError("Expected one absolute app root");

const prepared = await prepareBuild(root).catch((cause) => {
  if (
    cause instanceof Error &&
    cause.message === "Hesperia checking failed" &&
    Array.isArray(cause.diagnostics)
  ) {
    try {
      const files = new Set([
        "app.tsx",
        "app.config.ts",
        "api.ts",
        "service-all_pb.ts",
        "server-data-binding.ts",
        "src/routes/+loading.tsx",
        "src/routes/+page.tsx",
        "src/routes/+route.ts",
        "src/routes/persistent/+layout.tsx",
        "src/routes/persistent/+page.tsx",
        "src/routes/persistent/next/+page.tsx",
        "src/routes/persistent/panel.tsx",
      ]);
      const codes = new Set(["HES-TS-PROJECT", "EXPORTED_MEMBER_TYPE_UNAVAILABLE"]);
      const diagnostics = cause.diagnostics.slice(0, 16).map((item, index) => {
        const candidate =
          typeof item?.filename === "string" && item.filename.length <= 2048
            ? relative(root, resolve(root, item.filename)).split(sep).join("/")
            : "";
        const file = files.has(candidate) ? candidate : "other";
        const start = item?.span?.start;
        const end = item?.span?.end;
        const code = item?.code;
        const knownCode =
          codes.has(code) ||
          (typeof code === "string" && /^TS[0-9]{1,6}$/.exec(code)?.[0] === code);

        const positioned =
          file !== "other" &&
          Number.isSafeInteger(start) &&
          Number.isSafeInteger(end) &&
          start >= 0 &&
          end >= start &&
          end <= 10_000_000;

        return {
          index,
          file,
          code: knownCode ? code : "other",
          severity:
            item?.severity === "error" || item?.severity === "warning" || item?.severity === "info"
              ? item.severity
              : "other",
          span: positioned ? { start, end } : undefined,
        };
      });

      const serialized = JSON.stringify(diagnostics);
      const report =
        serialized.length > 2900 ? serialized.slice(0, 2900) + "... [truncated]" : serialized;

      process.stderr.write("Channel checking diagnostics " + report + "\n");
    } catch {
      // Preserve the original checking failure if reporting fails.
    }
  }

  throw cause;
});

const directory = await writeBuild(root, prepared);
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
