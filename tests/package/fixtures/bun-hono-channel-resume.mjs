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

/**
 * @param {unknown} value
 * @param {string} key
 * @returns {unknown}
 */
function ownDiagnosticField(value, key) {
  if (typeof value !== "object" || value === null) return undefined;

  const descriptor = Object.getOwnPropertyDescriptor(value, key);

  return descriptor && Object.hasOwn(descriptor, "value") ? descriptor.value : undefined;
}

const prepared = await prepareBuild(root).catch(
  /** @param {unknown} cause */
  (cause) => {
    try {
      if (
        cause instanceof Error &&
        ownDiagnosticField(cause, "message") === "Hesperia checking failed"
      ) {
        const raw = ownDiagnosticField(cause, "diagnostics");

        if (Array.isArray(raw)) {
          const length = ownDiagnosticField(raw, "length");

          if (typeof length === "number" && Number.isSafeInteger(length) && length >= 0) {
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
            /** @type {Array<{index: number, file: string, code: string, severity: string, span?: {start: number, end: number}}>} */
            const diagnostics = [];

            for (let index = 0; index < Math.min(length, 16); index++) {
              const item = ownDiagnosticField(raw, String(index));
              const filename = ownDiagnosticField(item, "filename");
              const candidate =
                typeof filename === "string" && filename.length <= 2048
                  ? relative(root, resolve(root, filename)).split(sep).join("/")
                  : "";
              const file = files.has(candidate) ? candidate : "other";
              const span = ownDiagnosticField(item, "span");
              const start = ownDiagnosticField(span, "start");
              const end = ownDiagnosticField(span, "end");
              const code = ownDiagnosticField(item, "code");
              const severity = ownDiagnosticField(item, "severity");
              const safeCode =
                typeof code === "string" &&
                (codes.has(code) || /^TS[0-9]{1,6}$/.exec(code)?.[0] === code)
                  ? code
                  : "other";
              const positioned =
                file !== "other" &&
                typeof start === "number" &&
                typeof end === "number" &&
                Number.isSafeInteger(start) &&
                Number.isSafeInteger(end) &&
                start >= 0 &&
                end >= start &&
                end <= 10_000_000;

              diagnostics.push({
                index,
                file,
                code: safeCode,
                severity:
                  severity === "error" || severity === "warning" || severity === "info"
                    ? severity
                    : "other",
                span: positioned ? { start, end } : undefined,
              });
            }

            const serialized = JSON.stringify(diagnostics);
            const report =
              serialized.length > 2900 ? serialized.slice(0, 2900) + "... [truncated]" : serialized;

            process.stderr.write("Channel checking diagnostics " + report + "\n");
          }
        }
      }
    } catch {
      // Preserve the original checking failure if reporting fails.
    }

    throw cause;
  },
);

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
