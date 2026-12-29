import assert from "node:assert/strict";
import { dlopen, FFIType, ptr } from "bun:ffi";
import { realpathSync } from "node:fs";
import { mkdir, readFile, readdir, realpath, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createTargetedHost, readTargetedBuild } from "@hesperia/hosting";
import { createBunHostServer } from "@hesperia/hosting/bun";
import { snapshotTargetedControl } from "@hesperia/hosting/internal";

const carrier = "hesperia/internal/native-request-import-carrier";
const mountURL = "/carrier-proof";
const resultMarker = "WINDOWS_CARRIER_ACTUAL_DOCUMENT";
const [mode, input, workspace, selectedDirectory, selectionReceipt] = process.argv.slice(2);
const expectedAeolia = mode === "serve" ? undefined : selectedDirectory;

assert.equal(process.platform, "win32");
assert.ok(input && isAbsolute(input), "The fixture requires the original absolute caller path");
assert.ok(
  workspace && isAbsolute(workspace),
  "The fixture requires its selected installed workspace",
);

const hostingRoot = realpathSync.native(
  join(
    mode === "refuse-hosting" ? import.meta.dir : workspace,
    "node_modules",
    "@hesperia",
    "hosting",
  ),
);

requirePackageMember(
  realpathSync.native(fileURLToPath(import.meta.resolve("@hesperia/hosting"))),
  hostingRoot,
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

  assert.ok(typeof buildIdentity === "string");

  if (mode === "observe-same" || mode === "observe-distinct") {
    const evidence = capture.inventory.serverFiles.get("closure-evidence.json");

    assert.ok(evidence);
    const same = mode === "observe-same";
    const decoded = await observe(evidence, same, workspace);

    if (same) {
      for (const key of ["#server-error-projection", "#hesperia-style-link-media"])
        await refuseDistinctPrivateIssuer(
          capture,
          evidence,
          structuredClone(decoded),
          workspace,
          key,
        );
    }

    console.log(
      JSON.stringify({
        windowsCarrier: "observed",
        samePhysicalPackage: same,
        buildIdentity,
        ...(same
          ? { privateIssuerRefused: true, styleIssuerRefused: true, parserImportsVerified: true }
          : {}),
      }),
    );
  } else if (
    mode === "observe-same-aeolia" ||
    mode === "observe-distinct-aeolia" ||
    mode === "refuse-aeolia"
  ) {
    assert.ok(expectedAeolia && isAbsolute(expectedAeolia));
    const sdk = await installedAeoliaSelection(workspace, expectedAeolia);
    const evidenceDigest = closureEvidenceDigest(capture.control.hosting);

    if (mode === "refuse-aeolia") {
      assertSelectionReceipt(
        selectionReceipt,
        sdk,
        buildIdentity,
        evidenceDigest,
        "distinct-installation-observed",
      );
      const admission = await createTargetedHost(capture).then(
        (resource) => /** @type {const} */ ({ kind: "admitted", resource }),
        (error) => /** @type {const} */ ({ kind: "refused", error }),
      );

      if (admission.kind === "admitted") {
        await admission.resource.close();
        assert.fail("Hosting admitted the physically distinct Aeolia dependency");
      }

      assert.ok(admission.error instanceof TypeError);
      assert.equal(
        admission.error.message,
        "Native resolver evidence differs from the installed issuer selection: aeolia (edge-count)",
      );
      console.log(
        JSON.stringify({ windowsAeolia: "distinct-installation-refused", buildIdentity }),
      );
    } else {
      const evidence = capture.inventory.serverFiles.get("closure-evidence.json");

      assert.ok(evidence);
      const same = mode === "observe-same-aeolia";
      const ordinal = await observeAeolia(evidence, sdk, same, evidenceDigest);

      console.log(
        JSON.stringify({
          windowsAeolia: same ? "same-installation-observed" : "distinct-installation-observed",
          buildIdentity,
          evidenceDigest,
          issuerIdentity: sdk.issuerIdentity,
          sdkIdentity: sdk.sdkIdentity,
          ordinal,
        }),
      );
    }
  } else if (mode === "serve" || mode === "serve-aeolia") {
    if (mode === "serve-aeolia") {
      assert.ok(expectedAeolia && isAbsolute(expectedAeolia));
      assertSelectionReceipt(
        selectionReceipt,
        await installedAeoliaSelection(workspace, expectedAeolia),
        buildIdentity,
        closureEvidenceDigest(capture.control.hosting),
        "same-installation-observed",
      );
    }

    if (mode === "serve") {
      assert.ok(selectedDirectory && isAbsolute(selectedDirectory));
      const original = realpathSync.native(selectedDirectory);
      const alternate = windowsShortPath(original);

      assert.notEqual(pathKey(alternate), pathKey(original));
      assert.equal(pathKey(realpathSync.native(alternate)), pathKey(original));
      assert.deepEqual(await readdir(original), []);
      process.env.TMPDIR = alternate;
      process.env.TEMP = alternate;
      process.env.TMP = alternate;
      assert.equal(pathKey(tmpdir()), pathKey(alternate));
    }

    const resource = await createTargetedHost(capture);

    assert.equal(resource.kind, "server");
    const server = await createBunHostServer(resource, { hostname: "127.0.0.1", port: 0 });

    let failure;

    try {
      if (mode === "serve") {
        assert.ok(selectedDirectory);
        const staged = await readdir(selectedDirectory, { withFileTypes: true });

        assert.equal(
          staged.filter(
            (item) => item.isDirectory() && item.name.startsWith("hesperia-native-host-"),
          ).length,
          1,
        );
      }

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
  } else if (mode === "refuse-hosting") {
    const originalRoot = join(workspace, "node_modules", "@hesperia", "hosting");
    const issuer = join(hostingRoot, "dist", "server-request.js");
    const original = await physicalFile(join(originalRoot, "dist", "server-request.js"));
    const selected = await physicalFile(issuer);

    assert.notEqual(selected.canonical, original.canonical);
    assert.notEqual(selected.fileId, original.fileId);
    assert.equal(selected.digest, original.digest);
    assert.deepEqual(
      await physicalFile(import.meta.resolveSync("hesperia/routing", issuer)),
      await physicalFile(fileURLToPath(import.meta.resolve("hesperia/routing"))),
    );
    const admission = await createTargetedHost(capture).then(
      (resource) => /** @type {const} */ ({ kind: "admitted", resource }),
      (error) => /** @type {const} */ ({ kind: "refused", error }),
    );

    if (admission.kind === "admitted") {
      await admission.resource.close();
      assert.fail("Hosting admitted a physically distinct routing issuer");
    }

    assert.ok(admission.error instanceof TypeError);
    assert.equal(
      admission.error.message,
      "Native resolver evidence differs from the installed issuer selection: hesperia/routing (edge-count)",
    );
    console.log(JSON.stringify({ windowsCarrier: "distinct-hosting-refused", buildIdentity }));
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
 *       readonly packageManifest: string; readonly conditionPath: readonly string[] } };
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
  return { issuer, manifest, target, ownerRequested, specifiers: ownerModule.specifiers };
}

/** @param {readonly CarrierEdge[]} edges */
async function verifyParserImports(edges) {
  const renderer = join(hostingRoot, "dist", "server-render.js");
  const parserEntry = import.meta.resolveSync("parse5", renderer);
  const parserDist = dirname(parserEntry);
  const requests = [
    { issuer: renderer, specifier: "parse5", name: "parse5", subpath: "." },
    {
      issuer: join(parserDist, "tokenizer", "index.js"),
      specifier: "entities/decode",
      name: "entities",
      subpath: "./decode",
    },
    {
      issuer: join(parserDist, "serializer", "index.js"),
      specifier: "entities/escape",
      name: "entities",
      subpath: "./escape",
    },
  ];

  for (const { issuer, specifier, name, subpath } of requests) {
    const candidates = edges.filter(({ observed }) => observed.specifier === specifier);

    assert.equal(candidates.length, 1);
    const [edge] = candidates;

    assert.ok(edge);
    const { observed, result } = edge;
    const target = import.meta.resolveSync(specifier, issuer);
    const selected = await physicalFile(target);
    const manifest = join(dirname(dirname(target)), "package.json");

    assert.equal(observed.outcome, "resolved");
    assert.equal(result.kind, "resolved");
    assert.deepEqual(await physicalFile(observed.from), await physicalFile(issuer));
    assert.deepEqual(await physicalFile(observed.resolvedFilename), selected);
    assert.deepEqual(await physicalFile(result.filename), selected);
    assert.equal(result.provenance.packageName, name);
    assert.equal(result.provenance.packageSubpath, subpath);
    assert.deepEqual(result.provenance.conditionPath, [subpath, "default"]);
    assert.deepEqual(
      await physicalFile(result.provenance.packageManifest),
      await physicalFile(manifest),
    );
  }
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

  if (same) {
    await verifyParserImports(graph.edges);
    const routing = graph.edges.filter(({ observed }) => observed.specifier === "hesperia/routing");
    const target = await physicalFile(fileURLToPath(import.meta.resolve("hesperia/routing")));
    const issuers = ["server-request.js", "static-routing.js", "static-selection.js"];

    assert.equal(routing.length, issuers.length);

    for (const name of issuers) {
      const installed = join(hostingRoot, "dist", name);
      const candidates = routing.filter(({ observed }) => basename(observed.from) === name);

      assert.equal(candidates.length, 1);
      const [item] = candidates;

      assert.ok(item);
      assert.equal(item.observed.outcome, "resolved");
      assert.equal(item.result.kind, "resolved");
      assert.notEqual(pathKey(item.observed.from), pathKey(installed));
      assert.deepEqual(await physicalFile(item.observed.from), await physicalFile(installed));
      assert.deepEqual(await physicalFile(item.observed.resolvedFilename), target);
      assert.deepEqual(await physicalFile(item.result.filename), target);
      assert.equal(item.result.provenance.packageName, "hesperia");
      assert.equal(item.result.provenance.packageSubpath, "./routing");
      assert.deepEqual(item.result.provenance.conditionPath, ["./routing", "import"]);
    }
  }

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

  return data;
}

/**
 * @typedef {{
 *   readonly observed: {
 *     readonly from: string;
 *     readonly specifier: string;
 *     readonly outcome: string;
 *     readonly packageImportScope?: {
 *       readonly kind: string;
 *       readonly issuer: { requested: string, readonly canonical: string };
 *       readonly terminal: { readonly kind: string, readonly path: { readonly canonical: string } };
 *     };
 *   };
 *   readonly result: {
 *     readonly kind: string;
 *     readonly provenance: { readonly packageName?: string };
 *   };
 * }} PrivateIssuerEdge
 */

/**
 * @typedef {{
 *   targets: { server: {
 *     checked: { nativeRequestGraph: { graph: { edges: readonly PrivateIssuerEdge[] } } };
 *     delivered: { resolverGraph: { edges: readonly PrivateIssuerEdge[] } };
 *   } };
 *   rawNativeArtifactMap: { edges: readonly PrivateIssuerEdge[] };
 * }} PrivateIssuerEvidence
 */

/**
 * @param {Awaited<ReturnType<typeof readTargetedBuild>>} capture
 * @param {Blob} original
 * @param {unknown} decoded
 * @param {string} workspace
 * @param {string} key
 */
async function refuseDistinctPrivateIssuer(capture, original, decoded, workspace, key) {
  assert.ok("deployment" in capture && capture.version === 4);
  assert.equal(capture.control.kind, "server");
  assert.ok("serverFiles" in capture.inventory);
  const evidencePath = "closure-evidence.json";
  const originalDigest = closureEvidenceDigest(capture.control.hosting);

  assert.equal(capture.inventory.serverFiles.get(evidencePath), original);
  const data = /** @type {PrivateIssuerEvidence} */ (decoded);
  const server = data.targets.server;
  const rows = server.checked.nativeRequestGraph.graph.edges.filter(
    ({ observed }) => observed.specifier === key,
  );
  const [edge] = rows;

  assert.ok(edge && rows.length === 1);
  const observed = edge.observed;
  const scope = observed.packageImportScope;

  assert.equal(observed.outcome, "resolved");
  assert.equal(edge.result.kind, "resolved");
  assert.equal(edge.result.provenance.packageName, "hesperia");
  assert.ok(scope?.kind === "walked" && scope.terminal.kind === "manifest");
  const originalIssuer = await physicalFile(observed.from);

  assert.deepEqual(await physicalFile(scope.issuer.canonical), originalIssuer);
  assert.deepEqual(await physicalFile(scope.issuer.requested), originalIssuer);
  const capturedRoot = dirname(scope.terminal.path.canonical);
  const installedRoot = realpathSync.native(join(workspace, "node_modules", "hesperia"));

  requirePackageMember(observed.from, capturedRoot);
  requirePackageMember(originalIssuer.canonical, installedRoot);
  const issuerDisplacement = relative(capturedRoot, observed.from);
  const issuerName = key === "#server-error-projection" ? "server-error.js" : "style.js";

  assert.equal(issuerDisplacement, join("dist", "runtime", issuerName));

  const installedIssuer = join(installedRoot, issuerDisplacement);

  assert.deepEqual(await physicalFile(installedIssuer), originalIssuer);
  assert.notEqual(pathKey(observed.from), pathKey(installedIssuer));

  const distinctRoot = join(import.meta.dir, "distinct-private-issuer-files", key.slice(1));
  const distinctIssuer = join(distinctRoot, issuerDisplacement);

  requirePackageMember(distinctIssuer, distinctRoot);
  await mkdir(distinctRoot, { recursive: true });
  await mkdir(dirname(distinctIssuer), { recursive: true });
  await writeFile(distinctIssuer, await readFile(installedIssuer), { flag: "wx" });
  const [distinct, installedDirectory, distinctDirectory] = await Promise.all([
    physicalFile(distinctIssuer),
    physicalFile(installedRoot, true),
    physicalFile(distinctRoot, true),
  ]);

  assert.equal(relative(distinctRoot, distinctIssuer), issuerDisplacement);
  assert.notEqual(distinctDirectory.canonical, installedDirectory.canonical);
  assert.notEqual(distinctDirectory.fileId, installedDirectory.fileId);
  assert.equal(distinct.digest, originalIssuer.digest);
  assert.notEqual(distinct.canonical, originalIssuer.canonical);
  assert.notEqual(distinct.fileId, originalIssuer.fileId);

  const mirrors = [server.delivered.resolverGraph.edges, data.rawNativeArtifactMap.edges].map(
    (edges) => {
      const entries = edges.filter(
        (item) => item.observed.specifier === key && item.observed.from === observed.from,
      );
      const [entry] = entries;

      assert.ok(entry && entries.length === 1);
      assert.deepEqual(entry, edge);
      assert.ok(entry.observed.packageImportScope);
      return entry.observed.packageImportScope.issuer;
    },
  );

  for (const issuer of [scope.issuer, ...mirrors]) issuer.requested = distinctIssuer;

  const text = JSON.stringify(data) + "\n";
  const changedDigest = digest(text);
  const serverFiles = new Map(capture.inventory.serverFiles);

  assert.notEqual(changedDigest, originalDigest);
  serverFiles.set(evidencePath, new Blob([text], { type: "application/json" }));
  const control = snapshotTargetedControl({
    ...capture.control,
    hosting: {
      ...capture.control.hosting,
      serverArtifacts: capture.control.hosting.serverArtifacts.map((artifact) =>
        artifact.path === evidencePath ? { ...artifact, sha256: changedDigest } : artifact,
      ),
    },
  });

  assert.equal(control.kind, "server");
  assert.deepEqual(control.productionTarget, capture.control.productionTarget);
  const admission = await createTargetedHost({
    version: 4,
    control: { ...capture.control, hosting: control.hosting },
    inventory: { ...capture.inventory, hosting: control.hosting, serverFiles },
    deployment: capture.deployment,
  }).then(
    (resource) => /** @type {const} */ ({ kind: "admitted", resource }),
    (error) => /** @type {const} */ ({ kind: "refused", error }),
  );

  if (admission.kind === "admitted") {
    await admission.resource.close();
    assert.fail("Hosting admitted a physically distinct private import issuer");
  }

  assert.ok(admission.error instanceof TypeError);
  assert.equal(
    admission.error.message,
    `Native resolver has no unique issuer-owned ${key} request`,
  );
  assert.ok(admission.error.cause instanceof Error);
  const prefix = "Native private import issuer evidence ";

  assert.ok(admission.error.cause.message.startsWith(prefix));
  assert.deepEqual(JSON.parse(admission.error.cause.message.slice(prefix.length)), {
    specifierEdges: 1,
    exactIssuerEdges: 0,
    canonicalOnlyEdges: 0,
    requestedOnlyEdges: 0,
    edgesWithoutRequestedIssuer: 0,
    issuerSourceMatches: true,
    canonicalSameFileProven: true,
    requestedSameFileProven: false,
  });
  assert.equal(capture.inventory.serverFiles.get(evidencePath), original);
  assert.equal(closureEvidenceDigest(capture.control.hosting), originalDigest);
}

/** @param {import("@hesperia/hosting").HostingRecordV3} hosting */
function closureEvidenceDigest(hosting) {
  const artifact = hosting.serverArtifacts.find(({ path }) => path === "closure-evidence.json");

  assert.ok(artifact);
  assert.match(artifact.sha256, /^[a-f0-9]{64}$/u);
  return artifact.sha256;
}

/** @param {string | Uint8Array} bytes */
function digest(bytes) {
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

/** @param {string} path @param {boolean} directory */
async function physicalFile(path, directory = false) {
  const canonical = pathKey(realpathSync.native(path));
  const before = await stat(path, { bigint: true });

  assert.ok(before.ino > 0n && (directory ? before.isDirectory() : before.isFile()));
  const bytes = directory ? undefined : await readFile(path);
  const after = await stat(path, { bigint: true });
  const stable = (/** @type {typeof before} */ info) =>
    [info.dev, info.ino, info.mode, info.size, info.mtimeNs, info.ctimeNs].join(":");

  assert.equal(pathKey(realpathSync.native(path)), canonical);
  assert.equal(stable(after), stable(before));
  return {
    canonical,
    fileId: [before.dev, before.ino].join(":"),
    digest: bytes && digest(bytes),
  };
}

/** @param {string} workspace @param {string} expectedRoot */
async function installedAeoliaSelection(workspace, expectedRoot) {
  const owner = await hostingCarrierPaths(workspace);

  assert.ok(owner.specifiers.includes("aeolia"));
  const target = await realpath(import.meta.resolveSync("aeolia", owner.ownerRequested));
  const root = await realpath(expectedRoot);
  const manifest = await realpath(join(root, "package.json"));

  requirePackageMember(realpathSync.native(target), realpathSync.native(root));
  const description = JSON.parse(await readFile(manifest, "utf8"));
  const exported = description.exports?.["."]?.import;

  assert.equal(description.name, "aeolia");
  assert.ok(typeof exported === "string" && exported.startsWith("./"));
  assert.equal(pathKey(await realpath(resolve(root, exported))), pathKey(target));
  const issuerRoot = dirname(owner.manifest);
  const [issuerDirectory, issuerManifest, issuerFile, sdkDirectory, sdkManifest, sdkTarget] =
    await Promise.all([
      physicalFile(issuerRoot, true),
      physicalFile(owner.manifest),
      physicalFile(owner.issuer),
      physicalFile(root, true),
      physicalFile(manifest),
      physicalFile(target),
    ]);

  return {
    owner,
    root,
    manifest,
    target,
    issuerFiles: [issuerDirectory, issuerManifest, issuerFile],
    sdkFiles: [sdkDirectory, sdkManifest, sdkTarget],
    issuerIdentity: digest(JSON.stringify([issuerDirectory, issuerManifest, issuerFile])),
    sdkIdentity: digest(JSON.stringify([sdkDirectory, sdkManifest, sdkTarget])),
  };
}

/**
 * @param {string | undefined} expected
 * @param {Awaited<ReturnType<typeof installedAeoliaSelection>>} sdk
 * @param {string} buildIdentity
 * @param {string} evidenceDigest
 * @param {string} state
 */
function assertSelectionReceipt(expected, sdk, buildIdentity, evidenceDigest, state) {
  assert.ok(expected);
  const receipt = JSON.parse(expected);

  assert.equal(receipt.windowsAeolia, state);
  assert.ok(Number.isSafeInteger(receipt.ordinal) && receipt.ordinal >= 0);
  assert.equal(receipt.buildIdentity, buildIdentity);
  assert.equal(receipt.evidenceDigest, evidenceDigest);
  assert.equal(receipt.issuerIdentity, sdk.issuerIdentity);
  assert.equal(receipt.sdkIdentity, sdk.sdkIdentity);
}

/**
 * @typedef {CarrierEdge & {
 *   readonly observed: { readonly resolvedDigest: string };
 *   readonly result: { readonly digest: string; readonly source: string;
 *     readonly provenance: { readonly conditionPath: readonly string[];
 *       readonly packageImport?: string } };
 * }} AeoliaEdge
 */

/**
 * @param {Blob} evidence
 * @param {Awaited<ReturnType<typeof installedAeoliaSelection>>} sdk
 * @param {boolean} same
 * @param {string} evidenceDigest
 */
async function observeAeolia(evidence, sdk, same, evidenceDigest) {
  const { readCanonicalClosureEvidence } = await import(
    new URL("./native-closure-projection.js", import.meta.resolve("@hesperia/hosting")).href
  );
  const bytes = new Uint8Array(await evidence.arrayBuffer());

  assert.equal(digest(bytes), evidenceDigest);
  /** @type {{ targets: { server: { checked: { nativeRequestGraph: { graph: {
   *   version: number; edges: readonly AeoliaEdge[];
   *   manifests: readonly { filename: string; digest: string; packageName?: string }[];
   *   sources: readonly { filename: string; digest: string }[];
   * } } } } } }} */
  const data = readCanonicalClosureEvidence(bytes, "Installed Aeolia evidence must be canonical");
  const graph = data.targets.server.checked.nativeRequestGraph.graph;
  const carrierEdges = graph.edges.filter(({ observed }) => observed.specifier === carrier);
  const [carrierEdge] = carrierEdges;

  assert.equal(graph.version, 2);
  assert.equal(carrierEdges.length, 1);
  assert.ok(carrierEdge);
  assert.equal(carrierEdge.observed.outcome, "resolved");
  assert.equal(carrierEdge.result.kind, "resolved");

  const issuers = graph.edges.filter(
    ({ observed }) =>
      observed.specifier === "aeolia" &&
      pathKey(observed.from) === pathKey(carrierEdge.observed.from),
  );
  const [edge] = issuers;

  assert.equal(issuers.length, 1);
  assert.ok(edge);
  assert.equal(edge.observed.outcome, "resolved");
  assert.equal(edge.result.kind, "resolved");
  assert.equal(edge.result.provenance.packageName, "aeolia");
  assert.equal(edge.result.provenance.packageSubpath, ".");
  assert.deepEqual(edge.result.provenance.conditionPath, [".", "import"]);
  assert.equal(edge.result.provenance.packageImport, undefined);
  assert.equal(pathKey(edge.observed.resolvedFilename), pathKey(edge.result.filename));
  assert.notEqual(pathKey(edge.observed.from), pathKey(sdk.owner.issuer));
  assert.notEqual(pathKey(edge.result.filename), pathKey(sdk.target));

  const issuerManifest = carrierEdge.result.provenance.packageManifest;
  const targetManifest = edge.result.provenance.packageManifest;

  if (same) {
    const request = "aeolia/reactive";
    const captured = join(dirname(issuerManifest), "dist/data/observation.js");
    const installed = join(dirname(sdk.owner.manifest), "dist/data/observation.js");
    const reactive = graph.edges.filter(
      ({ observed }) =>
        observed.specifier === request && pathKey(observed.from) === pathKey(captured),
    );

    assert.equal(reactive.length, 1);

    const [entry] = reactive;

    assert.ok(entry);
    assert.equal(entry.observed.outcome, "resolved");
    assert.equal(entry.result.kind, "resolved");
    assert.notEqual(pathKey(entry.observed.from), pathKey(installed));
    assert.deepEqual(await physicalFile(entry.observed.from), await physicalFile(installed));

    const selected = await physicalFile(import.meta.resolveSync(request, installed));

    assert.deepEqual(await physicalFile(entry.observed.resolvedFilename), selected);
    assert.deepEqual(await physicalFile(entry.result.filename), selected);
    assert.equal(entry.result.provenance.packageName, "aeolia");
    assert.equal(entry.result.provenance.packageSubpath, "./reactive");
    assert.deepEqual(entry.result.provenance.conditionPath, ["./reactive", "import"]);
    assert.equal(entry.result.provenance.packageImport, undefined);
    assert.deepEqual(await physicalFile(entry.result.provenance.packageManifest), sdk.sdkFiles[1]);
  }

  const [issuerRoot, issuerPackage, issuer, capturedRoot, capturedManifest, capturedTarget] =
    await Promise.all([
      physicalFile(dirname(issuerManifest), true),
      physicalFile(issuerManifest),
      physicalFile(edge.observed.from),
      physicalFile(dirname(targetManifest), true),
      physicalFile(targetManifest),
      physicalFile(edge.result.filename),
    ]);

  assert.deepEqual([issuerRoot, issuerPackage, issuer], sdk.issuerFiles);
  assert.equal(
    relative(dirname(issuerManifest), edge.observed.from),
    relative(dirname(sdk.owner.manifest), sdk.owner.issuer),
  );
  assert.equal(
    relative(dirname(targetManifest), edge.result.filename),
    relative(sdk.root, sdk.target),
  );

  for (const [i, original] of [capturedRoot, capturedManifest, capturedTarget].entries()) {
    const selected = sdk.sdkFiles[i];

    assert.ok(selected);
    assert.equal(original.canonical === selected.canonical, same);
    assert.equal(original.fileId === selected.fileId, same);
    assert.equal(original.digest, selected.digest);
  }

  assert.equal(edge.observed.resolvedDigest, edge.result.digest);
  assert.equal(edge.result.digest, "sha256-" + capturedTarget.digest);
  assert.equal(digest(edge.result.source), capturedTarget.digest);

  for (const [filename, content] of [
    [edge.observed.from, issuer.digest],
    [edge.result.filename, capturedTarget.digest],
  ]) {
    assert.ok(filename && content);
    const sources = graph.sources.filter((row) => pathKey(row.filename) === pathKey(filename));

    assert.equal(sources.length, 1);
    assert.equal(sources[0]?.digest, "sha256-" + content);
  }

  for (const [filename, packageName, content] of [
    [issuerManifest, "hesperia", issuerPackage.digest],
    [targetManifest, "aeolia", capturedManifest.digest],
  ]) {
    assert.ok(filename && content);
    const manifests = graph.manifests.filter((row) => pathKey(row.filename) === pathKey(filename));

    assert.equal(manifests.length, 1);
    assert.equal(manifests[0]?.packageName, packageName);
    assert.equal(manifests[0]?.digest, "sha256-" + content);
  }

  const ordinal = graph.edges.indexOf(edge);

  assert.ok(ordinal >= 0);
  return ordinal;
}
