import assert from "node:assert/strict";
import { writeSync } from "node:fs";
import { basename, isAbsolute, posix } from "node:path";
import { createInterface } from "node:readline";
import { createTargetedHost, readTargetedBuild } from "@hesperia/hosting";
import { createBunHostServer } from "@hesperia/hosting/bun";
import { createHonoBunNativeMiddleware } from "@hesperia/hosting/hono/bun";
import { readNativeGraphBridgeFailure } from "@hesperia/hosting/internal";
import { prepareBuild, ProjectError, writeBuild } from "@hesperia/tooling";
import { Hono } from "hono";

const [root, ...extra] = process.argv.slice(2);

if (!root || !isAbsolute(root) || extra.length !== 0)
  throw new TypeError("Expected one absolute authored application root");

const traceStartup =
  process.platform === "win32" && basename(root) === "external Native observed Query app";
const enteredAt = performance.now();

/** @param {string} stage */
function checkpoint(stage) {
  if (!traceStartup) return;

  try {
    writeSync(2, `q15-watch ${stage} ${Math.round(performance.now() - enteredAt)}\n`);
  } catch {
    // Missing progress must not change startup or shutdown.
  }
}

let buildDirectory;

try {
  checkpoint("prepare");

  const prepared = await prepareBuild(root);

  checkpoint("publish");
  buildDirectory = await writeBuild(root, prepared);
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

checkpoint("read");

const capture = await readTargetedBuild(buildDirectory);

checkpoint("inspect");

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

let resource;

try {
  checkpoint("host");
  resource = await createTargetedHost(capture);
} catch (error) {
  try {
    const evidence = readNativeGraphBridgeFailure(error);

    if (evidence)
      console.error(
        "Installed Query native bridge evidence",
        JSON.stringify({
          ...evidence.trace,
          emitted: await readCapturedBridgeImports(capture.inventory.serverFiles, evidence),
        }),
      );
    else if (
      error instanceof TypeError &&
      error.message ===
        "A delivered native Graph bridge request is absent from the captured external output graph"
    )
      console.error("Installed Query native bridge evidence unavailable");
  } catch {
    // Reporting must preserve the original Hosting rejection.
  }

  throw error;
}

const failures = [];
let listener;

try {
  assert.equal(resource.kind, "server");

  const app = new Hono();
  const dispatch = createHonoBunNativeMiddleware(resource);

  app.use("*", dispatch);
  checkpoint("bind");
  listener = await createBunHostServer(resource, {
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, server) {
      return app.fetch(request, { server });
    },
  });

  const origin = new URL(listener.server.url).origin;

  const marker = `${JSON.stringify({ kind: "q15-listener", origin })}\n`;

  checkpoint("bound");

  if (traceStartup) {
    process.stdout.write(marker, (error) => {
      if (!error) checkpoint("flushed");
    });
  } else {
    process.stdout.write(marker);
  }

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

/**
 * @param {ReadonlyMap<string, Blob>} files
 * @param {NonNullable<ReturnType<typeof readNativeGraphBridgeFailure>>} evidence
 */
async function readCapturedBridgeImports(files, evidence) {
  const { alias, bridgeLeaf, emitted: selected } = evidence;
  /** @param {string | Uint8Array<ArrayBuffer>} value */
  const digest = (value) => new Bun.CryptoHasher("sha256").update(value).digest("hex");
  /** @param {string} value */
  const label = (value) => {
    if (
      value.length <= 144 &&
      ((value === alias && /^hesperia:native-graph-bridge:[\w-]+$/u.test(value)) ||
        (/^[\w./-]+$/u.test(value) && !isAbsolute(value) && !value.startsWith("../")) ||
        /^(?:\.\.\/)+__hesperia_native_owner_v1\.mjs$/u.test(value))
    )
      return value;

    return { sha256: digest(value) };
  };
  /** @type {Array<[ReturnType<typeof label>, ReturnType<typeof label>, string, string, string]>} */
  const imports = [];
  const emitted = {
    scanned: 0,
    missing: selected.missing,
    limited: selected.limited,
    invalid: 0,
    byteMismatches: 0,
    hits: 0,
    imports,
  };
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const scanner = new Bun.Transpiler({ loader: "js" });
  let scannedBytes = 0;

  for (const output of selected.candidates) {
    const file = files.get(output.path);

    if (!file) {
      emitted.missing++;
      continue;
    }

    if (file.size !== output.size || scannedBytes + file.size > 8 * 1024 * 1024) {
      if (file.size !== output.size) emitted.byteMismatches++;
      emitted.limited++;
      continue;
    }

    scannedBytes += file.size;

    const data = new Uint8Array(await file.arrayBuffer());
    const sha256 = digest(data);

    if (sha256 !== output.sha256) {
      emitted.byteMismatches++;
      continue;
    }

    try {
      for (const item of scanner.scanImports(decoder.decode(data))) {
        if (
          item.path !== alias &&
          posix.basename(item.path.replaceAll("\\", "/").split(/[?#]/u, 1)[0]) !== bridgeLeaf
        )
          continue;

        emitted.hits++;

        if (imports.length < 2)
          imports.push([label(output.path), label(item.path), item.kind, sha256, output.sha256]);
      }

      emitted.scanned++;
    } catch {
      emitted.invalid++;
    }
  }

  return emitted;
}
