import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import { grpcBrowser } from "@hesperia/grpc/browser-build";
import { createTargetedHost, readTargetedBuild } from "@hesperia/hosting";
import { createBunHostServer } from "@hesperia/hosting/bun";
import { createHonoBunNativeMiddleware } from "@hesperia/hosting/hono/bun";
import { prepareBuild, writeBuild } from "@hesperia/tooling";
import { Hono } from "hono";

const startupStarted = performance.now();

/** @param {string} message */
function writeChannelDiagnostic(message) {
  try {
    process.stderr.write(message + "\n");
  } catch {
    // A reporting error must not replace the startup error.
  }
}

/** @typedef {{ filename: string, digest: string }} ChannelSourceIdentity */
/** @typedef {{ kind: string, filename?: string, digest?: string }} ChannelEdgeResult */

/** @param {Blob | undefined} blob */
async function boundedClosureStamp(blob) {
  if (!blob) return { state: "absent" };
  if (blob.size > 64 * 1024 * 1024) return { state: "too-large", bytes: blob.size };

  const hash = createHash("sha256");
  const reader = blob.stream().getReader();

  try {
    for (;;) {
      const chunk = await reader.read();

      if (chunk.done) break;
      hash.update(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }

  return { state: "hashed", bytes: blob.size, sha256: hash.digest("hex") };
}

/**
 * @param {string} filename
 * @param {number} matches
 * @param {ReadonlyArray<{ index: number, row: ChannelSourceIdentity }>} selected
 * @param {ReadonlyArray<{ result: ChannelEdgeResult }>} edges
 * @param {Blob | undefined} producer
 * @param {Blob} readback
 */
async function reportServerInventoryMismatch(
  filename,
  matches,
  selected,
  edges,
  producer,
  readback,
) {
  try {
    const input = basename(filename);

    if (!["registry.js", "from-binary.js", "proto-int64.js"].includes(input)) return;

    const [before, after] = await Promise.all([
      boundedClosureStamp(producer),
      boundedClosureStamp(readback),
    ]);
    const inventoriesAgree =
      before.state === "hashed" && after.state === "hashed"
        ? before.bytes === after.bytes && before.sha256 === after.sha256
        : null;
    const [left, right] = selected;

    if (!left || !right) return;

    const files = await Promise.allSettled(
      selected.map(({ row }) => stat(row.filename, { bigint: true })),
    );
    const [leftFile, rightFile] = files;
    const fileIdentity =
      leftFile?.status === "fulfilled" &&
      rightFile?.status === "fulfilled" &&
      leftFile.value.ino > 0n &&
      rightFile.value.ino > 0n
        ? leftFile.value.dev === rightFile.value.dev && leftFile.value.ino === rightFile.value.ino
          ? "equal"
          : "distinct"
        : "unavailable";

    const rowEvidence = selected.map(({ index, row }) => {
      const firstEdges = [];
      let edgeCount = 0;

      for (const [edgeIndex, { result }] of edges.entries()) {
        if (
          result.kind !== "resolved" ||
          result.filename !== row.filename ||
          result.digest !== row.digest
        )
          continue;

        edgeCount++;
        if (firstEdges.length < 2) firstEdges.push(edgeIndex);
      }

      return { index, edgeCount, firstEdges };
    });

    writeChannelDiagnostic(
      "Channel server inventory " +
        JSON.stringify({
          input,
          matches,
          before,
          after,
          inventoriesAgree,
          rawSpellingEqual: left.row.filename === right.row.filename,
          lexicalKeyEqual:
            resolve(left.row.filename).replaceAll("\\", "/").toLowerCase() ===
            resolve(right.row.filename).replaceAll("\\", "/").toLowerCase(),
          recordedDigestEqual: left.row.digest === right.row.digest,
          syncRealpathMatchesInput: selected.map(({ row }) => {
            try {
              return realpathSync.native(row.filename) === filename;
            } catch {
              return null;
            }
          }),
          fileIdentity,
          rows: rowEvidence,
        }),
    );
  } catch {
    writeChannelDiagnostic("Channel server inventory unavailable");
  }
}

/** @param {string} event */
function reportStartup(event) {
  writeChannelDiagnostic("Channel startup " + event);
}

/** @param {"create-host-start" | "create-host-complete" | "listener-ready"} checkpoint */
function reportStartupTiming(checkpoint) {
  const elapsedMs = Math.round(performance.now() - startupStarted);

  reportStartup(`timing ${checkpoint} elapsedMs=${elapsedMs}`);
}

/**
 * @param {unknown} cause
 * @returns {never}
 */
function failStartup(cause) {
  reportStartup("failure other");
  throw cause;
}

reportStartup("phase imports-ready");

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

reportStartup("phase prepare");

const prepared = await prepareBuild(root).catch(
  /** @param {unknown} cause */
  (cause) => {
    let firstFailure = "other";
    let checkingReport;

    try {
      const failureMessage = ownDiagnosticField(cause, "message");
      const duplicate =
        typeof failureMessage === "string" &&
        /^Duplicate gRPC browser package owner: (@hesperia\/grpc|@connectrpc\/connect|@bufbuild\/protobuf) \[directory=(same|distinct|unavailable) issuer=(@hesperia\/grpc|@connectrpc\/connect|@bufbuild\/protobuf|non-package|other-package|unobserved) request=(root|codegenv2|wkt|other-subpath|relative|other|unobserved)\]$/u.exec(
          failureMessage,
        );

      if (duplicate && duplicate[0] === failureMessage)
        firstFailure = `duplicate-owner ${duplicate[1]} directory=${duplicate[2]} issuer=${duplicate[3]} request=${duplicate[4]}`;

      if (cause instanceof Error && failureMessage === "Hesperia checking failed") {
        firstFailure = "checking";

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
            const codes = new Set([
              "HES-TS-PROJECT",
              "EXPORTED_MEMBER_TYPE_UNAVAILABLE",
              "HES-NATIVE-BINDING-SESSION_INACTIVE",
              "HES-NATIVE-BINDING-PROJECT_UNAVAILABLE",
              "HES-NATIVE-BINDING-RESULT_ORIGIN_UNOWNED",
              "HES-NATIVE-BINDING-LIVE_WITNESS_UNAVAILABLE",
              "HES-NATIVE-BINDING-LIVE_WITNESS_INCOMPLETE",
              "HES-NATIVE-BINDING-ROOT_SELECTOR_UNOWNED",
              "HES-NATIVE-BINDING-ROOT_SELECTOR_AMBIGUOUS",
              "HES-NATIVE-BINDING-PROGRAM_SOURCE_MISSING",
              "HES-NATIVE-BINDING-PROGRAM_SOURCE_MISMATCH",
              "HES-NATIVE-BINDING-RESOLVER_UNAVAILABLE",
              "HES-NATIVE-BINDING-RESOLVER_SNAPSHOT_UNAVAILABLE",
              "HES-NATIVE-BINDING-GENERATED_ALIAS_ORIGIN_UNAVAILABLE",
              "HES-NATIVE-BINDING-GENERATED_ALIAS_ANCHOR_UNAVAILABLE",
              "HES-NATIVE-BINDING-PATH_IDENTITY_NOT_CAPTURED",
              "HES-NATIVE-BINDING-RESOLUTION_EDGE_NOT_CAPTURED",
              "HES-NATIVE-BINDING-RESOLUTION_FAILED",
              "HES-NATIVE-BINDING-RESOLUTION_MANIFEST_ASSOCIATION_UNAVAILABLE",
              "HES-NATIVE-BINDING-NON_LITERAL_REQUEST",
              "HES-NATIVE-BINDING-UNSUPPORTED_REQUEST",
              "HES-NATIVE-BINDING-SYMBOL_MISSING",
              "HES-NATIVE-BINDING-DECLARATION_MISSING",
              "HES-NATIVE-BINDING-DECLARATION_AMBIGUOUS",
              "HES-NATIVE-BINDING-DECLARATION_SOURCE_UNAVAILABLE",
              "HES-NATIVE-BINDING-EXPORTED_MEMBER_MISSING",
              "HES-NATIVE-BINDING-EXPORTED_MEMBER_TYPE_UNAVAILABLE",
              "HES-NATIVE-BINDING-EXPORTED_MEMBER_SHAPE_UNSUPPORTED",
              "HES-NATIVE-BINDING-EXPORTED_MEMBER_DECLARATION_UNAVAILABLE",
              "HES-NATIVE-BINDING-EXPORTED_MEMBER_DECLARATION_AMBIGUOUS",
              "HES-NATIVE-BINDING-EXPORTED_MEMBER_MISMATCH",
              "HES-NATIVE-BINDING-NATIVE_OWNER_ASSOCIATION_UNAVAILABLE",
              "HES-NATIVE-BINDING-NATIVE_OWNER_ASSOCIATION_MISMATCH",
              "HES-NATIVE-BINDING-QUERY_FAILED",
              "HES-NATIVE-BINDING-SESSION_DISPOSED_DURING_QUERY",
              "HES-NATIVE-BINDING-HOST_OBSERVATION_CHANGED",
              "HES-NATIVE-BINDING-BROWSER_GRAPH_INCOMPLETE",
              "HES-NATIVE-BINDING-UNPROVED",
              "HES-NATIVE-BINDING-POPULATION-UNSTABLE",
              "HES-NATIVE-BINDING-HOST_OBSERVATION_CHANGED",
            ]);
            /** @type {Array<{index: number, stage: "checking", reason: string, packageName: string, packageFile: string, logicalFile: string, file: string, location: string, code: string, severity: string, span?: {start: number, end: number}}>} */
            const diagnostics = [];

            for (let index = 0; index < Math.min(length, 16); index++) {
              const item = ownDiagnosticField(raw, String(index));
              const filename = ownDiagnosticField(item, "filename");
              const candidate =
                typeof filename === "string" && filename.length > 0 && filename.length <= 2048
                  ? relative(root, resolve(root, filename))
                  : undefined;
              const outside =
                candidate !== undefined &&
                (isAbsolute(candidate) || candidate === ".." || candidate.startsWith(".." + sep));
              const normalized = candidate?.split(sep).join("/");
              const logicalFile =
                normalized !== undefined && files.has(normalized)
                  ? normalized
                  : typeof filename === "string" && filename.length <= 2048
                    ? (Array.from(files).find((name) =>
                        filename.replaceAll("\\", "/").endsWith("/channel-resume/" + name),
                      ) ?? "other")
                    : "other";
              const file = normalized !== undefined && files.has(normalized) ? normalized : "other";
              const location =
                filename === undefined || filename === null || filename === ""
                  ? "missing"
                  : candidate === undefined
                    ? "invalid"
                    : outside
                      ? "outside"
                      : file === "other"
                        ? "in-root-unlisted"
                        : "allowlisted";
              const span = ownDiagnosticField(item, "span");
              const start = ownDiagnosticField(span, "start");
              const end = ownDiagnosticField(span, "end");
              const code = ownDiagnosticField(item, "code");
              const severity = ownDiagnosticField(item, "severity");
              const message = ownDiagnosticField(item, "message");
              const packagePath =
                typeof filename === "string" && filename.length <= 2048
                  ? filename.replaceAll("\\", "/")
                  : "";
              const packagePosition = packagePath.lastIndexOf("/node_modules/");
              const packageFile =
                packagePosition >= 0 &&
                packagePath.slice(packagePosition) ===
                  "/node_modules/@bufbuild/protobuf/dist/esm/proto-int64.js"
                  ? "protobuf-proto-int64"
                  : "other";
              const packageName =
                [
                  "@connectrpc/connect",
                  "@bufbuild/protobuf",
                  "@hesperia/grpc",
                  "hesperia",
                  "aeolia",
                ].find((name) =>
                  packagePath.startsWith("/node_modules/" + name + "/", packagePosition),
                ) ?? "other";
              let reason = "unclassified";

              if (typeof message === "string" && message.length <= 8192) {
                if (code === "HES-CAPABILITY-UNRESOLVED") {
                  if (
                    message.includes(
                      "contains executable syntax whose provenance cannot be classified.",
                    )
                  )
                    reason = "executable-syntax";
                  else if (
                    message.includes(
                      "cannot establish the source and constant Symbol.for key of a computed binding.",
                    )
                  )
                    reason = "computed-symbol";
                  else if (message.includes("cannot resolve a destructuring assignment target."))
                    reason = "destructuring-target";
                  else if (
                    message.includes("cannot establish the value copied from a global object.")
                  )
                    reason = "global-destructure";
                } else if (code === "HES-CAPABILITY") {
                  reason =
                    ["process", "Bun", "Deno"].find((name) =>
                      message.endsWith("reaches host capability " + name + "."),
                    ) ?? "host-import-or-other";
                }
              }

              const safeCode =
                typeof code === "string" &&
                (codes.has(code) ||
                  /^TS[0-9]{1,6}$/.exec(code)?.[0] === code ||
                  /^HES-[A-Z0-9_-]{1,96}$/.exec(code)?.[0] === code)
                  ? code
                  : "other";
              const positioned =
                (file !== "other" || packageFile !== "other") &&
                typeof start === "number" &&
                typeof end === "number" &&
                Number.isSafeInteger(start) &&
                Number.isSafeInteger(end) &&
                start >= 0 &&
                end >= start &&
                end <= 10_000_000;

              if (
                firstFailure === "checking" &&
                severity === "error" &&
                typeof code === "string" &&
                (codes.has(code) ||
                  code === "HES-CAPABILITY" ||
                  code === "HES-CAPABILITY-UNRESOLVED" ||
                  /^TS[0-9]{1,6}$/u.exec(code)?.[0] === code)
              )
                firstFailure = "checking " + code + (positioned ? ` ${start}:${end}` : "");

              diagnostics.push({
                index,
                stage: "checking",
                reason,
                packageName,
                packageFile,
                logicalFile,
                file,
                location,
                code: safeCode,
                severity:
                  severity === "error" || severity === "warning" || severity === "info"
                    ? severity
                    : "other",
                span: positioned ? { start, end } : undefined,
              });
            }

            const serialized = JSON.stringify(diagnostics);

            checkingReport =
              serialized.length > 2900 ? serialized.slice(0, 2900) + "... [truncated]" : serialized;
          }
        }
      }
    } catch {
      // Preserve the original checking failure if reporting fails.
    }

    reportStartup("failure " + firstFailure);

    if (checkingReport !== undefined)
      writeChannelDiagnostic("Channel checking diagnostics " + checkingReport);

    throw cause;
  },
);

const preparedClosure =
  process.platform === "win32" && "serverFiles" in prepared
    ? prepared.serverFiles.get("closure-evidence.json")
    : undefined;

reportStartup("phase publish");

const directory = await writeBuild(root, prepared).catch(failStartup);

reportStartup("phase read-capture");

const capture = await readTargetedBuild(directory).catch(failStartup);

reportStartup("phase verify-capture");

assert.ok("deployment" in capture);
assert.equal(capture.control.kind, "server");
assert.equal(capture.control.productionTarget.descriptorIdentity, "hesperia.target/bun-hono/1");
assert.ok("serverFiles" in capture.inventory, "Expected separately captured server assets");

const closure = capture.inventory.serverFiles.get("closure-evidence.json");

assert.ok(closure);

const { buildIdentity, targets } = JSON.parse(await closure.text());

assert.equal(buildIdentity, capture.control.hosting.buildIdentity);
assert.ok(buildIdentity);

// The copied app has no local installation. Bind owners to the packed workspace above it.
const peers = new Map();

for (const name of ["@hesperia/grpc", "@connectrpc/connect", "@bufbuild/protobuf"]) {
  const manifest = await realpath(resolve(dirname(root), "node_modules", name, "package.json"));

  assert.equal(JSON.parse(await readFile(manifest, "utf8")).name, name);
  peers.set(name, manifest);
}

const resume = targets.resume.delivered.resolverGraph;
const required = new Set([
  "api.ts -> @hesperia/grpc/browser",
  "api.ts -> @connectrpc/connect",
  "api.ts -> @bufbuild/protobuf",
  "service-all_pb.ts -> @bufbuild/protobuf/codegenv2",
  "service-all_pb.ts -> @bufbuild/protobuf/wkt",
  "@hesperia/grpc -> @connectrpc/connect",
  "@hesperia/grpc -> @bufbuild/protobuf",
  "@connectrpc/connect -> @bufbuild/protobuf",
]);
const issuers = new Map([
  [await realpath(resolve(root, "api.ts")), "api.ts"],
  [await realpath(resolve(root, "service-all_pb.ts")), "service-all_pb.ts"],
]);

for (const { observed, result } of resume.edges) {
  const name = observed.specifier.split("/").slice(0, 2).join("/");
  const expected = peers.get(name);

  if (!expected) continue;
  assert.equal(observed.outcome, "resolved");
  assert.equal(result.kind, "resolved");
  assert.equal(observed.resolvedFilename, result.filename);
  assert.equal(observed.resolvedDigest, result.digest);
  assert.equal(result.provenance.packageName, name);
  assert.equal(await realpath(result.provenance.packageManifest), expected);

  const from = await realpath(observed.from);
  const issuer = issuers.get(from);

  if (issuer) required.delete(issuer + " -> " + observed.specifier);

  for (const [owner, manifest] of peers) {
    const path = relative(dirname(manifest), from);

    if (!isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep))
      required.delete(owner + " -> " + observed.specifier);
  }
}

assert.deepEqual([...required], [], "Missing installed Channel peer requests");

const inputs = await grpcBrowser().prepareBrowserInputs(resolve(root, "hesperia.config.ts"));

assert.equal(inputs.connectManifest, peers.get("@connectrpc/connect"));
assert.equal(inputs.protobufManifest, peers.get("@bufbuild/protobuf"));
assert.equal(inputs.files.length, 3);

for (const input of inputs.files) {
  assert.ok(input.original === (await readFile(input.filename, "utf8")));
  assert.ok(input.original !== input.browser);

  for (const role of ["server", "resume"]) {
    const graph = targets[role].delivered.resolverGraph;
    const expected = role === "server" ? input.original : input.browser;
    let matches = 0;
    let rowIndex = 0;
    /** @type {Array<{ index: number, row: ChannelSourceIdentity }> | undefined} */
    const duplicateWitness = process.platform === "win32" && role === "server" ? [] : undefined;

    assert.equal(targets[role].buildIdentity, buildIdentity);

    for (const row of graph.sources) {
      const index = rowIndex++;

      if (basename(row.filename) !== basename(input.filename)) continue;
      if ((await realpath(row.filename)) !== input.filename) continue;
      assert.ok(row.source === expected, "Unexpected Channel dependency bytes for " + role);
      matches++;

      if (duplicateWitness && duplicateWitness.length < 2) duplicateWitness.push({ index, row });
    }

    if (duplicateWitness && matches > 1) {
      await reportServerInventoryMismatch(
        input.filename,
        matches,
        duplicateWitness,
        graph.edges,
        preparedClosure,
        closure,
      );
    }

    assert.equal(matches, 1, "Expected a single Channel dependency for " + role);

    if (role === "resume") {
      let reached = false;

      for (const { observed, result } of graph.edges) {
        if (result.kind !== "resolved" || basename(result.filename) !== basename(input.filename))
          continue;

        if ((await realpath(result.filename)) !== input.filename) continue;
        assert.equal(observed.outcome, "resolved");
        assert.equal(observed.resolvedFilename, result.filename);
        assert.equal(observed.resolvedDigest, result.digest);
        assert.ok(result.source === expected, "Unadapted Channel dependency on a browser edge");
        reached = true;
      }

      assert.ok(reached, "Unreachable Channel browser dependency " + basename(input.filename));
    }
  }
}

reportStartup("phase create-host");

reportStartupTiming("create-host-start");
const resource = await createTargetedHost(capture).catch(failStartup);

reportStartupTiming("create-host-complete");

const failures = [];
let listener;
let ready = false;

reportStartup("phase bind-listener");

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
  ready = true;
  reportStartupTiming("listener-ready");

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
  if (!ready) reportStartup("failure other");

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
