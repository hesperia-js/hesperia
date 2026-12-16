import assert from "node:assert/strict";
import { dlopen, FFIType, ptr } from "bun:ffi";
import { realpathSync } from "node:fs";
import { mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createTargetedHost, readTargetedBuild } from "@hesperia/hosting";
import { createBunHostServer } from "@hesperia/hosting/bun";

const carrier = "hesperia/internal/native-request-import-carrier";
const mountURL = "/carrier-proof";
const resultMarker = "WINDOWS_CARRIER_ACTUAL_DOCUMENT";
const [mode, input, workspace] = process.argv.slice(2);

assert.equal(process.platform, "win32");
assert.ok(input && isAbsolute(input), "The fixture requires the original absolute caller path");
assert.ok(
  workspace && isAbsolute(workspace),
  "The fixture requires its selected installed workspace",
);

requirePackageMember(
  realpathSync.native(fileURLToPath(import.meta.resolve("@hesperia/hosting"))),
  realpathSync.native(join(workspace, "node_modules", "@hesperia", "hosting")),
);
requirePackageMember(
  realpathSync.native(fileURLToPath(import.meta.resolve("hesperia/runtime"))),
  realpathSync.native(join(workspace, "node_modules", "hesperia")),
);

if (mode === "locate-alias") {
  const alternateScratch = await findShortScratch(input, workspace);

  console.log(JSON.stringify({ windowsCarrier: "explicit-short-path", alternateScratch }));
} else if (mode === "prepare") {
  await prepare(input);
} else {
  const capture = await readTargetedBuild(input);

  assert.ok("deployment" in capture && capture.version === 4);
  assert.equal(capture.control.kind, "server");
  assert.equal(capture.control.productionTarget.descriptorIdentity, "hesperia.target/bun-hono/1");
  assert.ok("serverFiles" in capture.inventory);
  const buildIdentity = capture.control.hosting.buildIdentity;

  assert.equal(typeof buildIdentity, "string");

  if (mode === "observe-same" || mode === "observe-distinct") {
    const evidence = capture.inventory.serverFiles.get("closure-evidence.json");

    assert.ok(evidence);
    await observe(evidence, mode === "observe-same", workspace);
    console.log(
      JSON.stringify({
        windowsCarrier: "observed",
        samePhysicalPackage: mode === "observe-same",
        buildIdentity,
      }),
    );
  } else if (mode === "serve") {
    const resource = await createTargetedHost(capture);

    assert.equal(resource.kind, "server");
    const server = await createBunHostServer(resource, { hostname: "127.0.0.1", port: 0 });

    let failure;

    try {
      const response = await fetch(new URL(mountURL + "/", server.server.url), {
        headers: { accept: "text/html" },
        signal: AbortSignal.timeout(10_000),
      });

      assert.equal(response.status, 200);
      assert.match(await response.text(), /WINDOWS_CARRIER_ACTUAL_DOCUMENT/u);
    } catch (error) {
      failure = { error };
    }

    try {
      await server.close();
    } catch (error) {
      if (failure)
        throw new AggregateError([failure.error, error], "Windows carrier HTTP and close failed");

      throw error;
    }

    if (failure) throw failure.error;

    console.log(JSON.stringify({ windowsCarrier: "mounted-and-closed", buildIdentity }));
  } else {
    assert.equal(mode, "refuse");
    const admission = await createTargetedHost(capture).then(
      (resource) => /** @type {const} */ ({ kind: "admitted", resource }),
      (error) => /** @type {const} */ ({ kind: "refused", error }),
    );

    if (admission.kind === "admitted") {
      await admission.resource.close();
      assert.fail("Hosting admitted the physically distinct package");
    }

    const error = admission.error;

    assert.ok(error instanceof TypeError);
    assert.equal(
      error.message,
      "Native resolver evidence differs from the installed issuer selection: " +
        carrier +
        " (edge-count)",
    );
    assert.ok(error.cause instanceof Error);
    const prefix = "Native carrier edge evidence ";

    assert.ok(error.cause.message.startsWith(prefix));
    const evidence = JSON.parse(error.cause.message.slice(prefix.length));

    assert.equal(evidence.exactIssuerEdges, 0);
    assert.equal(evidence.totalCarrierEdges, 1);
    assert.equal(evidence.installedIssuerDigestCaptured, true);
    assert.equal(evidence.installedTargetDigestCaptured, true);

    console.log(JSON.stringify({ windowsCarrier: "distinct-installation-refused", buildIdentity }));
  }
}

/** @param {string} directory */
function windowsShortPath(directory) {
  const name = Buffer.from(directory + "\0", "utf16le");
  const buffer = Buffer.alloc(2 * 32_767);
  const library = dlopen("kernel32.dll", {
    GetShortPathNameW: {
      args: [FFIType.ptr, FFIType.ptr, FFIType.u32],
      returns: FFIType.u32,
    },
  });

  try {
    const count = library.symbols.GetShortPathNameW(ptr(name), ptr(buffer), buffer.length / 2);

    assert.ok(count > 0 && count < buffer.length / 2, "Windows did not return a short path");
    return buffer.toString("utf16le", 0, count * 2);
  } finally {
    library.close();
  }
}

/** @param {string} scratch @param {string} installedWorkspace */
async function findShortScratch(scratch, installedWorkspace) {
  const workspace = realpathSync.native(installedWorkspace);
  const alias = windowsShortPath(workspace);

  assert.match(alias, /^[A-Za-z]:[\\/]/u);
  assert.notEqual(
    pathKey(alias),
    pathKey(workspace),
    "The installed volume supplies no short spelling",
  );
  const alternateScratch = join(alias, basename(scratch));

  for (const [original, alternate] of [
    [workspace, alias],
    [scratch, alternateScratch],
  ]) {
    assert.ok(original && alternate);
    const [directory, shortDirectory] = await Promise.all([
      stat(original, { bigint: true }),
      stat(alternate, { bigint: true }),
    ]);

    assert.ok(directory.isDirectory() && shortDirectory.isDirectory() && directory.ino > 0n);
    assert.deepEqual([shortDirectory.dev, shortDirectory.ino], [directory.dev, directory.ino]);
    assert.equal(pathKey(realpathSync.native(alternate)), pathKey(original));
  }

  return alternateScratch;
}

/** @param {string} application */
async function prepare(application) {
  const { prepareBuild, writeBuild } = await import("@hesperia/tooling");
  const route = join(application, "src", "routes");

  await mkdir(route, { recursive: true });
  await writeFile(
    join(application, "hesperia.config.json"),
    JSON.stringify({ mountURL, target: { version: 1, runtime: "bun", profile: "hono" } }),
    { flag: "wx" },
  );
  await writeFile(
    join(application, "app.tsx"),
    "export default function App(props: { children: () => unknown }) {\n" +
      "  return <html><head /><body>{props.children()}</body></html>;\n}\n",
    { flag: "wx" },
  );
  await writeFile(
    join(route, "+route.ts"),
    'import { route } from "hesperia/routing";\n' +
      'export default route({ render: { clientRender: "required", ssr: "required", ' +
      'stream: "forbidden", ssg: "forbidden", hydration: "required" } });\n',
    { flag: "wx" },
  );
  await writeFile(
    join(route, "+page.tsx"),
    "export default function Page() { return <main>" + resultMarker + "</main>; }\n",
    { flag: "wx" },
  );
  await writeBuild(application, await prepareBuild(application));
  console.log(JSON.stringify({ windowsCarrier: "prepared" }));
}

/** @param {string} pathname */
function pathKey(pathname) {
  return resolve(pathname).replaceAll("\\", "/").toLowerCase();
}

/**
 * @typedef {{
 *   readonly observed: { readonly from: string; readonly specifier: string;
 *     readonly outcome: string; readonly resolvedFilename: string };
 *   readonly result: { readonly kind: string; readonly filename: string;
 *     readonly provenance: { readonly packageName: string; readonly packageSubpath: string;
 *       readonly packageManifest: string } };
 * }} CarrierEdge
 */

/** @param {string} pathname @param {string} root */
function requirePackageMember(pathname, root) {
  const displacement = relative(root, pathname);

  assert.ok(displacement && !isAbsolute(displacement) && !/^\.\.(?:\\|\/|$)/u.test(displacement));
}

/** @param {string} workspace */
async function hostingCarrierPaths(workspace) {
  const hostingURL = new URL(import.meta.resolve("@hesperia/hosting"));
  const verifier = await realpath(
    fileURLToPath(new URL("./native-framework-capture.js", hostingURL)),
  );
  const hostingRoot = realpathSync.native(join(workspace, "node_modules", "@hesperia", "hosting"));

  requirePackageMember(realpathSync.native(verifier), hostingRoot);
  const runtimeRequested = import.meta.resolveSync("hesperia/runtime", verifier);
  const runtimeResolved = await realpath(runtimeRequested);

  assert.equal(
    pathKey(realpathSync.native(runtimeResolved)),
    pathKey(realpathSync.native(fileURLToPath(import.meta.resolve("hesperia/runtime")))),
    "Hosting and the driver selected different Runtime entries",
  );

  const { inspectNativeModule } = await import(
    new URL("./native-module-closure.js", hostingURL).href
  );
  const readModule = async (/** @type {string} */ pathname) =>
    inspectNativeModule(pathname, await readFile(pathname, "utf8"));
  const { exports } = await readModule(runtimeResolved);
  const owner = exports.reExports.get("createNativeModuleRuntime");

  assert.ok(owner?.importedName === "createNativeModuleRuntime");
  assert.match(owner.specifier, /^\.\.?\//u);
  const ownerRequested = fileURLToPath(new URL(owner.specifier, pathToFileURL(runtimeRequested)));
  const issuer = await realpath(ownerRequested);
  const ownerModule = await readModule(issuer);

  assert.ok(ownerModule.exports.localNames.has("createNativeModuleRuntime"));
  assert.ok(ownerModule.exports.localNames.has("createNativeModuleEntryBridge"));
  assert.ok(ownerModule.specifiers.includes(carrier));

  const target = await realpath(import.meta.resolveSync(carrier, ownerRequested));
  const root = await realpath(join(workspace, "node_modules", "hesperia"));
  const canonicalRoot = realpathSync.native(root);

  for (const file of [runtimeResolved, issuer, target])
    requirePackageMember(realpathSync.native(file), canonicalRoot);

  const manifest = await realpath(join(root, "package.json"));

  assert.equal(JSON.parse(await readFile(manifest, "utf8")).name, "hesperia");
  return { issuer, manifest, target };
}

/** @param {Blob} evidence @param {boolean} same @param {string} workspace */
async function observe(evidence, same, workspace) {
  // Use the installed verifier's own canonical decoder in a separate evidence process.
  const moduleURL = new URL(
    "./native-closure-projection.js",
    import.meta.resolve("@hesperia/hosting"),
  );
  const { readCanonicalClosureEvidence } = await import(moduleURL.href);
  /** @type {{ readonly targets: { readonly server: { readonly checked: {
   *   readonly nativeRequestGraph: { readonly graph: {
   *     readonly version: number; readonly edges: readonly CarrierEdge[];
   *   } };
   * } } } }} */
  const data = readCanonicalClosureEvidence(
    new Uint8Array(await evidence.arrayBuffer()),
    "Installed carrier observation requires canonical closure evidence",
  );
  const graph = data.targets.server.checked.nativeRequestGraph.graph;
  const edges = graph.edges.filter(({ observed }) => observed.specifier === carrier);

  assert.equal(graph.version, 2);
  assert.equal(edges.length, 1);

  const [edge] = edges;

  assert.ok(edge);
  assert.equal(edge.observed.outcome, "resolved");
  assert.equal(edge.result.kind, "resolved");
  assert.equal(pathKey(edge.observed.resolvedFilename), pathKey(edge.result.filename));
  assert.equal(edge.result.provenance.packageName, "hesperia");
  assert.equal(edge.result.provenance.packageSubpath, "./internal/native-request-import-carrier");

  const {
    issuer: installedIssuer,
    manifest: installedManifest,
    target: installedTarget,
  } = await hostingCarrierPaths(workspace);
  const capturedManifest = edge.result.provenance.packageManifest;
  const installedRoot = dirname(installedManifest);
  const capturedRoot = dirname(capturedManifest);

  assert.notEqual(pathKey(edge.observed.from), pathKey(installedIssuer));
  assert.notEqual(pathKey(edge.result.filename), pathKey(installedTarget));
  const paths = [
    [capturedRoot, installedRoot],
    [capturedManifest, installedManifest],
    [edge.observed.from, installedIssuer],
    [edge.result.filename, installedTarget],
  ];

  for (const [index, pair] of paths.entries()) {
    const [captured, installed] = pair;

    assert.ok(captured && installed);
    const capturedRealpath = realpathSync.native(captured);
    const installedRealpath = realpathSync.native(installed);
    const capturedStat = await stat(captured, { bigint: true });
    const installedStat = await stat(installed, { bigint: true });

    assert.ok(capturedStat.ino > 0n && installedStat.ino > 0n);
    assert.equal(pathKey(capturedRealpath) === pathKey(installedRealpath), same);
    assert.equal(
      capturedStat.dev === installedStat.dev && capturedStat.ino === installedStat.ino,
      same,
    );

    if (index === 0) {
      assert.ok(capturedStat.isDirectory() && installedStat.isDirectory());
    } else {
      assert.equal(relative(capturedRoot, captured), relative(installedRoot, installed));
      assert.ok(capturedStat.isFile() && installedStat.isFile());
      assert.deepEqual(await readFile(captured), await readFile(installed));
    }

    assert.equal(pathKey(realpathSync.native(captured)), pathKey(capturedRealpath));
    assert.equal(pathKey(realpathSync.native(installed)), pathKey(installedRealpath));
    const currentCaptured = await stat(captured, { bigint: true });
    const currentInstalled = await stat(installed, { bigint: true });

    assert.deepEqual(
      [currentCaptured.dev, currentCaptured.ino],
      [capturedStat.dev, capturedStat.ino],
    );
    assert.deepEqual(
      [currentInstalled.dev, currentInstalled.ino],
      [installedStat.dev, installedStat.ino],
    );
  }
}
