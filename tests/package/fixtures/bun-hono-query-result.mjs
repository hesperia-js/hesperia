import assert from "node:assert/strict";
import { isAbsolute, posix, relative, resolve } from "node:path";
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

let resource;

try {
  resource = await createTargetedHost(capture);
} catch (error) {
  if (
    error !== null &&
    typeof error === "object" &&
    "message" in error &&
    error.message ===
      "A delivered native Graph bridge request is absent from the captured external output graph"
  ) {
    try {
      await reportNativeBridge(capture.inventory.serverFiles);
    } catch {
      try {
        console.error("Installed Query native bridge readback unavailable");
      } catch {
        // Preserve the original Hosting rejection.
      }
    }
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

/**
 * @typedef {import("@hesperia/hosting/internal").DevelopmentSsrCaptureV1["serverOutput"]["bundle"]["sourceEmission"]["final"]} NativeEmissionPhase
 * @typedef {{readonly path: string, readonly external?: boolean, readonly kind: string}} BridgeImport
 * @typedef {{readonly imports: readonly BridgeImport[]}} BridgeOutput
 * @typedef {{
 *   readonly buildIdentity: string,
 *   readonly outputCapture: { readonly native: {
 *     readonly bundle: { readonly sourceEmission: { readonly final:
 *       Pick<NativeEmissionPhase, "requests" | "loads" | "outputs"> & {
 *         readonly metafile: { readonly outputs: Readonly<Record<string, BridgeOutput>> },
 *       }
 *     } },
 *     readonly stagedFiles: readonly { readonly kind: string, readonly artifactPath: string, readonly sha256: string }[],
 *     readonly outputGraph: readonly (BridgeOutput & { readonly path: string })[],
 *   } },
 * }} BridgeClosureEvidence
 */

/** @param {ReadonlyMap<string, Blob>} files */
async function reportNativeBridge(files) {
  const evidenceFile = files.get("closure-evidence.json");

  if (!evidenceFile || evidenceFile.size > 32 * 1024 * 1024) {
    console.error(
      "Installed Query native bridge evidence unavailable",
      evidenceFile?.size ?? "missing",
    );
    return;
  }

  /** @param {string | Uint8Array<ArrayBuffer>} data */
  const digest = (data) => new Bun.CryptoHasher("sha256").update(data).digest("hex");
  const bytes = new Uint8Array(await evidenceFile.arrayBuffer());
  /** @type {BridgeClosureEvidence} */
  const evidence = JSON.parse(new TextDecoder().decode(bytes));
  const { bundle, outputGraph, stagedFiles } = evidence.outputCapture.native;
  const [bridge] = stagedFiles.filter(({ kind }) => kind === "native-owner-bridge");
  const alias = `hesperia:native-graph-bridge:${evidence.buildIdentity}`;
  const { final } = bundle.sourceEmission;
  const leaf = posix.basename(bridge.artifactPath);
  /** @param {unknown} path */
  const relevant = (path) =>
    path === alias ||
    (typeof path === "string" &&
      posix.basename(path.replaceAll("\\", "/").split(/[?#]/u, 1)[0]) === leaf);
  // Keep literal spellings for safe paths and pin any redacted spelling by its full digest.
  /** @param {unknown} path */
  const label = (path) => {
    if (typeof path !== "string") return null;

    if (
      path.length <= 144 &&
      (path === alias ||
        (/^[\w./-]+$/u.test(path) && !isAbsolute(path) && !path.startsWith("../")) ||
        /^(?:\.\.\/)+__hesperia_native_owner_v1\.mjs$/u.test(path))
    )
      return path;

    return { sha256: digest(path) };
  };
  /** @param {string} path */
  const pathKey = (path) => resolve(root, path);
  const callbacks = final.requests.filter(
    ({ specifier, returned }) => specifier === alias || relevant(returned?.path),
  );
  /** @param {Iterable<readonly [string, BridgeOutput]>} outputs */
  const bridgeRows = (outputs) => {
    let count = 0;
    const rows = [];

    for (const [output, { imports }] of outputs) {
      for (const { path, external, kind } of imports) {
        if (!relevant(path)) continue;
        count++;

        if (rows.length < 2) rows.push([label(output), label(path), external ?? null, kind]);
      }
    }

    return [count, ...rows];
  };
  const scanner = new Bun.Transpiler({ loader: "js" });
  /** @type {Array<[ReturnType<typeof label>, ReturnType<typeof label>, string, string, string]>} */
  const emittedImports = [];
  const emitted = {
    scanned: 0,
    missing: 0,
    limited: 0,
    invalid: 0,
    byteMismatches: 0,
    hits: 0,
    imports: emittedImports,
  };
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let scannedBytes = 0;

  for (const output of final.outputs) {
    if (!/\.[cm]?js$/u.test(output.path)) continue;
    const file = files.get(output.path);

    if (!file) {
      emitted.missing++;
      continue;
    }

    if (emitted.scanned + emitted.invalid >= 24 || scannedBytes + file.size > 8 * 1024 * 1024) {
      emitted.limited++;
      continue;
    }

    scannedBytes += file.size;
    const data = new Uint8Array(await file.arrayBuffer());
    const sha256 = digest(data);

    if (sha256 !== output.sha256) emitted.byteMismatches++;

    try {
      const imports = scanner.scanImports(decoder.decode(data));

      for (const item of imports) {
        if (!relevant(item.path)) continue;
        emitted.hits++;

        if (emitted.imports.length < 2)
          emitted.imports.push([
            label(output.path),
            label(item.path),
            item.kind,
            sha256,
            output.sha256,
          ]);
      }

      emitted.scanned++;
    } catch {
      emitted.invalid++;
    }
  }

  console.error(
    "Installed Query native bridge evidence",
    JSON.stringify({
      evidenceSha256: digest(bytes),
      bridge: [label(bridge.artifactPath), bridge.sha256],
      callbacks: [
        callbacks.length,
        ...callbacks.slice(0, 2).map((request) => [
          label(request.specifier),
          label(request.importer && relative(root, pathKey(request.importer))),
          request.namespace,
          request.kind,
          request.selection?.kind === "resolved"
            ? label(relative(root, pathKey(request.selection.filename)))
            : null,
          label(request.returned?.path),
          request.returned?.external ?? null,
          ...final.loads
            .filter(
              (load) =>
                request.importer &&
                load.namespace === request.namespace &&
                pathKey(load.filename) === pathKey(request.importer),
            )
            .slice(0, 1)
            .map((load) => [label(load.filename), load.loader, load.sha256]),
        ]),
      ],
      metadata: bridgeRows(Object.entries(final.metafile.outputs)),
      outputGraph: bridgeRows(outputGraph.map((row) => /** @type {const} */ ([row.path, row]))),
      emitted,
    }),
  );
}
