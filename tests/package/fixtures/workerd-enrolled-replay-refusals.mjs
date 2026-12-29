import assert from "node:assert/strict";
import { mkdir, readdir, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readTargetedBuild } from "@hesperia/hosting";
import { snapshotTargetedControl } from "@hesperia/hosting/internal";

const [cli, installedModules, mutation] = process.argv.slice(2);
const evidencePath = "closure-evidence.json";

assert.ok(cli && isAbsolute(cli) && installedModules && isAbsolute(installedModules));
assert.ok(mutation);
const toolingRoot = join(await realpath(installedModules), "@hesperia", "tooling", "dist");

assert.equal(await realpath(cli), join(toolingRoot, "cli.js"));
const packagePath = await realpath(join(toolingRoot, "workerd-package.js"));

assert.equal(dirname(packagePath), toolingRoot);

const hostingEntry = await realpath(fileURLToPath(import.meta.resolve("@hesperia/hosting")));
const hostingRoot = join(await realpath(installedModules), "@hesperia", "hosting", "dist");

assert.equal(hostingEntry, join(hostingRoot, "index.js"));

const { disposePreparedWorkerdPackage, prepareWorkerdPackage } = await import(
  pathToFileURL(packagePath).href
);
const captured = await readTargetedBuild(join(import.meta.dir, ".hesperia", "build"));

assert.ok("deployment" in captured && captured.version === 4);
assert.equal(captured.control.kind, "server");
assert.equal(
  captured.control.productionTarget.descriptorIdentity,
  "hesperia.target/workerd-module-worker/1",
);
assert.ok("serverFiles" in captured.inventory);
const buildIdentity = captured.control.hosting.serverPages[0]?.buildIdentity;

assert.equal(typeof buildIdentity, "string");
const proof = captured.inventory.serverFiles.get(evidencePath);

assert.ok(proof);
const stage = join(import.meta.dir, "workerd-replay-" + mutation);

await mkdir(stage);
assert.deepEqual(await readdir(stage), []);

if (mutation === "baseline") {
  const pkg = await prepareWorkerdPackage(captured, stage, import.meta.dir);

  await disposePreparedWorkerdPackage(pkg);
} else {
  await expectRefusal(mutation);
}

assert.deepEqual(await readdir(stage), []);
assert.equal(captured.inventory.serverFiles.get(evidencePath), proof);
console.log(JSON.stringify({ mutation, buildIdentity, stageRetired: true }));

/** @param {string} mutation */
async function expectRefusal(mutation) {
  if (!("serverFiles" in captured.inventory) || captured.control.kind !== "server" || !proof)
    throw new Error("The installed Workerd control lost its original server capture");

  const result = await changeReplay(proof, mutation);
  const serverFiles = new Map(captured.inventory.serverFiles);

  assert.ok(captured.control.hosting.serverArtifacts.some(({ path }) => path === evidencePath));
  serverFiles.set(evidencePath, result.blob);
  const control = snapshotTargetedControl({
    ...captured.control,
    hosting: {
      ...captured.control.hosting,
      serverArtifacts: captured.control.hosting.serverArtifacts.map((artifact) =>
        artifact.path === evidencePath ? { ...artifact, sha256: result.sha256 } : artifact,
      ),
    },
  });

  assert.equal(control.kind, "server");
  assert.ok("deployment" in captured && captured.version === 4);
  const forged = {
    version: 4,
    control,
    inventory: { ...captured.inventory, hosting: control.hosting, serverFiles },
    deployment: captured.deployment,
  };

  const outcome = await prepareWorkerdPackage(forged, stage, import.meta.dir).then(
    (pkg) => /** @type {const} */ ({ admitted: true, pkg }),
    (error) => /** @type {const} */ ({ admitted: false, error }),
  );

  if (outcome.admitted) {
    await disposePreparedWorkerdPackage(outcome.pkg);
    assert.fail("Standalone Workerd admitted a changed enrolled resolver proof");
  }

  assert.ok(outcome.error instanceof TypeError);
  assert.equal(outcome.error.message, result.message);
}

/** @param {Blob} blob @param {string} mutation */
async function changeReplay(blob, mutation) {
  const decoderPath = await realpath(join(hostingRoot, "native-closure-projection.js"));

  assert.equal(dirname(decoderPath), hostingRoot);
  const { readCanonicalClosureEvidence } = await import(pathToFileURL(decoderPath).href);
  const evidence = readCanonicalClosureEvidence(
    new Uint8Array(await blob.arrayBuffer()),
    "The installed Workerd proof must use its original canonical closure encoding",
  );
  const checked = evidence.targets.resume.checked;
  const replay = checked.enrolledWorkerdReplay;

  assert.equal(evidence.version, 2);
  assert.equal(replay.invocation.operation, "forkEnrolledWorkerdSources");
  assert.equal(replay.index, checked.resolverInvocations.length);

  let message;

  switch (mutation) {
    case "missing":
      assert.ok(delete checked.enrolledWorkerdReplay);
      message = "Standalone Workerd server capture has no enrolled resolver replay";
      break;
    case "request-order": {
      const requests = replay.invocation.parent.requests;
      const [first, second] = requests;

      assert.ok(first && second && first.edgeIndex !== second.edgeIndex);
      requests[0] = second;
      requests[1] = first;
      message = "standalone Workerd enrolled replay differs at enrolled request order or result";
      break;
    }
    case "checkpoint-path": {
      /** @type {[string, string][]} */
      const paths = replay.checkpoint.pathIdentities;
      const first = paths[0];

      assert.ok(first);
      const counterpart = paths.find(([, canonical]) => canonical !== first[1]);

      assert.ok(counterpart);
      paths[0] = [first[0], counterpart[1]];
      message = "standalone Workerd enrolled replay differs at pathIdentities";
      break;
    }
    case "missing-alias-origin": {
      const renderIdentity = evidence.pairedEmission.renderIdentity;

      assert.equal(typeof renderIdentity, "string");
      const alias = "hesperia:compiler-runtime:render:" + renderIdentity;
      const checkpoint = replay.checkpoint.generatedAliasOrigins;
      const parent = replay.invocation.parent.generatedAliasOrigins;
      const witnesses = replay.checkpoint.frameworkSelections;

      assert.equal(checkpoint.length, 1);
      assert.equal(parent.length, 1);
      assert.equal(witnesses.length, 1);
      assert.equal(checkpoint[0].aliasSpecifier, alias);
      assert.equal(checkpoint[0].selectionKind, "framework-package");
      assert.equal(checkpoint[0].requestSpecifier, "hesperia/runtime");
      assert.equal(witnesses[0].alias, alias);
      assert.deepEqual(checkpoint[0], parent[0]);

      // Omit the origin and its witness from both views. Keep the alias mapping and its real edges.
      checkpoint.pop();
      parent.pop();
      witnesses.pop();
      message = "standalone Workerd enrolled alias omits the checked Runtime origin";
      break;
    }
    case "alias-export-condition":
    case "alias-export-target": {
      const [origin] = replay.checkpoint.generatedAliasOrigins;
      const [parentOrigin] = replay.invocation.parent.generatedAliasOrigins;
      const [witness] = replay.checkpoint.frameworkSelections;

      assert.equal(origin.selectionKind, "framework-package");
      assert.equal(origin.requestSpecifier, "hesperia/runtime");
      assert.equal(witness.alias, origin.aliasSpecifier);
      assert.deepEqual(parentOrigin, origin);
      assert.deepEqual(witness.selected.provenance.conditionPath, origin.conditionPath);
      const manifestName = origin.packageManifest;
      const manifest = findManifest(replay.checkpoint.manifests, manifestName);

      assert.ok(typeof manifest.source === "string");
      const manifestData = JSON.parse(manifest.source);
      const runtime = manifestData.exports["./runtime"];

      assert.deepEqual(origin.conditionPath, ["./runtime", "import"]);
      assert.ok(origin.effectiveConditions.includes("import"));
      assert.ok(origin.effectiveConditions.includes("default"));
      assert.equal(runtime.import, runtime.default);

      if (mutation === "alias-export-condition") {
        // The real default leaf has the same file, but import precedes it in the captured export.
        assert.ok(Object.keys(runtime).indexOf("import") < Object.keys(runtime).indexOf("default"));
        origin.conditionPath = ["./runtime", "default"];
        parentOrigin.conditionPath = origin.conditionPath;
        witness.selected.provenance.conditionPath = origin.conditionPath;
        message =
          "standalone Workerd enrolled alias differs from the retained Runtime export condition path";
        break;
      }

      const resume = evidence.targets.resume;
      const packageRoot = dirname(manifestName);
      const original = resolve(packageRoot, runtime.import);
      /** @type {[string, string][]} */
      const paths = replay.checkpoint.pathIdentities;

      // Use another retained JavaScript source next to the original browser Runtime export.
      const sibling = paths.find(
        ([lexical, canonical]) =>
          relative(dirname(original), dirname(lexical)) === "" &&
          relative(original, lexical) !== "" &&
          canonical !== origin.resolvedFilename &&
          lexical.endsWith(".js") &&
          replay.checkpoint.sources.some(
            (/** @type {{filename: string}} */ source) => source.filename === canonical,
          ),
      );

      assert.ok(sibling);
      const originalDigest = manifest.digest;
      const siblingExport = "./" + relative(packageRoot, sibling[0]).split(sep).join("/");

      assert.ok(!siblingExport.startsWith("./../"));
      runtime.import = siblingExport;

      const source = JSON.stringify(manifestData);
      const digest = "sha256-" + new Bun.CryptoHasher("sha256").update(source).digest("hex");

      for (const graph of [resume.checked.resolverGraph, resume.delivered.resolverGraph]) {
        const row = findManifest(graph.manifests, manifestName);

        assert.equal(row.digest, originalDigest);
        row.source = source;
        row.digest = digest;

        updateManifestScopeDigests(
          graph.edges.map((/** @type {{observed: ManifestScopeUse}} */ edge) => edge.observed),
          manifestName,
          originalDigest,
          digest,
        );
      }

      for (const edges of [replay.checkpoint.edges, replay.invocation.parent.edges])
        updateManifestScopeDigests(edges, manifestName, originalDigest, digest);

      manifest.source = source;
      manifest.digest = digest;
      const parentManifest = findManifest(replay.invocation.parent.manifests, manifestName);

      assert.equal(parentManifest.digest, originalDigest);
      parentManifest.digest = digest;
      origin.packageManifestDigest = digest;
      parentOrigin.packageManifestDigest = digest;
      message = "standalone Workerd enrolled alias differs from the retained Runtime export target";
      break;
    }
    case "offered-alias": {
      const offered = replay.invocation.offered.generatedImports[0];
      /** @type {[string, string][]} */
      const aliases = replay.checkpoint.generatedImports;

      assert.ok(
        offered &&
          aliases.some(([name, file]) => name === offered.specifier && file === offered.filename),
      );
      const alternative = aliases.find(([, file]) => file !== offered.filename);

      assert.ok(alternative);
      offered.filename = alternative[1];
      message =
        "standalone Workerd enrolled replay offered alias was not inherited from the checkpoint";
      break;
    }
    default:
      throw new Error("The installed Workerd replay refusal is unknown");
  }

  const source = JSON.stringify(evidence) + "\n";

  return {
    blob: new Blob([source], { type: "application/json" }),
    sha256: new Bun.CryptoHasher("sha256").update(source).digest("hex"),
    message,
  };
}

/**
 * @param {readonly {filename: string, digest: string, source?: string}[]} rows
 * @param {string} filename
 */
function findManifest(rows, filename) {
  const matches = rows.filter((row) => row.filename === filename);

  const [row] = matches;

  assert.ok(row && matches.length === 1);
  return row;
}

/**
 * @typedef {{
 *   specifier: string,
 *   packageImportScope?: {
 *     terminal?: {kind: string, path?: {canonical: string}, digest?: string}
 *   } | null
 * }} ManifestScopeUse
 */

/**
 * @param {readonly ManifestScopeUse[]} edges
 * @param {string} filename
 * @param {string} original
 * @param {string} replacement
 */
function updateManifestScopeDigests(edges, filename, original, replacement) {
  for (const edge of edges) {
    const terminal = edge.packageImportScope?.terminal;

    if (terminal?.kind !== "manifest" || terminal.path?.canonical !== filename) continue;

    assert.ok(edge.specifier.startsWith("#"));
    assert.equal(terminal.digest, original);
    terminal.digest = replacement;
  }
}
