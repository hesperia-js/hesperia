import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { graphqlBrowser } from "@hesperia/graphql/browser-build";
import { readTargetedBuild } from "@hesperia/hosting";

const capture = await readTargetedBuild(resolve(".hesperia", "build"));

assert.ok("deployment" in capture, "Expected a V4 build capture");
assert.equal(capture.version, 4);
assert.equal(capture.control.kind, "server");
assert.deepEqual(capture.control.productionTarget.declaration, {
  version: 1,
  runtime: "bun",
  profile: "hono",
});
assert.ok("serverFiles" in capture.inventory, "Expected separately captured server assets");

const marker = "Apollo DevTools are unavailable in this browser build";

/** @param {ReadonlyMap<string, Blob>} files */
async function hasBrowserAdapterOutput(files) {
  for (const [path, file] of files)
    if (/\.[mc]?js$/u.test(path) && (await file.text()).includes(marker)) return true;

  return false;
}

assert.ok(
  await hasBrowserAdapterOutput(capture.inventory.files),
  "Expected the Apollo browser adapter output",
);
assert.ok(
  [...capture.inventory.serverFiles.keys()].some((path) => /\.[mc]?js$/u.test(path)),
  "Expected captured native scripts",
);
assert.ok(
  !(await hasBrowserAdapterOutput(capture.inventory.serverFiles)),
  "Browser adapter output leaked into the native capture",
);

/** @param {string} filename */
function pathKey(filename) {
  if (process.platform !== "win32") return resolve(filename);

  return resolve(filename.replace(/^\/(?=[A-Za-z]:\/)/u, "")).toLowerCase();
}

// Only equate names whose installed file identity was checked in this application.
const spellings = new Map();

/** @param {string} filename */
async function installedKey(filename) {
  const physical = pathKey(await realpath(resolve(filename)));

  if (process.platform === "win32") {
    const requested = pathKey(filename);

    for (const key of new Set([requested, physical])) {
      assert.ok(!spellings.has(key), "Overlapping installed GraphQL identities");
      spellings.set(key, physical);
    }
  }

  return physical;
}

/** @param {string} filename */
function sourceKey(filename) {
  const key = pathKey(filename);

  return spellings.get(key) ?? key;
}

await installedKey(".");
await installedKey("api.ts");
await installedKey("node_modules/@apollo/client/core/index.js");

const inputs = await graphqlBrowser().prepareBrowserInputs(resolve("hesperia.config.ts"));
const expected = new Map();

for (const path of [
  "@apollo/client/utilities/internal/globals/global.js",
  "@apollo/client/cache/inmemory/writeToStore.js",
  "@apollo/client/core/ApolloClient.js",
  "graphql/diagnostics.mjs",
]) {
  expected.set(await installedKey(resolve("node_modules", path)), path);
}

assert.equal(expected.size, 4);
assert.equal(inputs.length, 4);

const closure = capture.inventory.serverFiles.get("closure-evidence.json");

assert.ok(closure);
const { kind, version, buildIdentity, targets, outputCapture } = JSON.parse(await closure.text());

assert.equal(kind, "hesperia-final-closure-evidence");
assert.equal(version, 2);
assert.ok(buildIdentity);
assert.equal(buildIdentity, capture.control.hosting.buildIdentity);
assert.equal(outputCapture.buildIdentity, buildIdentity);

for (const input of inputs) {
  const key = sourceKey(input.filename);
  const path = expected.get(key);

  assert.ok(path, "Unexpected or repeated dependency " + input.filename);
  expected.delete(key);
  assert.ok(input.original === (await readFile(input.filename, "utf8")), path);
  assert.ok(input.original !== input.browser, path);

  for (const role of ["server", "resume"]) {
    const native = role === "server";
    const target = targets[role];
    const output = native ? outputCapture.native : outputCapture.browser;
    const files = native ? capture.inventory.serverFiles : capture.inventory.files;
    const namespace = native ? "hesperia-native-captured" : "hesperia-server-captured";
    const source = native ? input.original : input.browser;

    assert.equal(target.target, role);
    assert.equal(target.buildIdentity, buildIdentity);
    let selectedFilename;
    let matches = 0;

    for (const row of target.delivered.resolverGraph.sources) {
      if (sourceKey(row.filename) !== key) continue;
      assert.ok(row.source === source, role + " source changed for " + path);
      selectedFilename = row.filename;
      matches++;
    }

    assert.equal(matches, 1, role + " source count for " + path);

    if (!native) {
      let reached = false;

      for (const { observed, result } of target.delivered.resolverGraph.edges) {
        if (result.kind !== "resolved" || sourceKey(result.filename) !== key) continue;

        assert.ok(result.filename === selectedFilename, "Different edge spelling for " + path);
        assert.equal(observed.outcome, "resolved");
        assert.ok(observed.resolvedFilename === result.filename);
        assert.equal(observed.resolvedDigest, digest(source));
        assert.equal(result.digest, observed.resolvedDigest);
        assert.ok(result.source === source, "Unadapted browser edge for " + path);
        reached = true;
      }

      assert.ok(reached, "No delivered browser edge for " + path);
    }

    // Bun may omit an input or retain it with zero bytes after tree-shaking.
    let bytes;

    for (const asset of output.outputGraph) {
      if (!/\.[mc]?js$/u.test(asset.path)) continue;

      for (const name in asset.inputs) {
        if (
          !name.startsWith(namespace + ":") ||
          sourceKey(name.slice(namespace.length + 1)) !== key
        )
          continue;

        assert.ok(files.has(asset.path), asset.path);
        const count = asset.inputs[name].bytesInOutput;

        assert.ok(Number.isSafeInteger(count) && count >= 0);
        bytes = (bytes ?? 0) + count;
      }
    }

    if (native) {
      // Host verifies final loads against these originals plus permitted export suffixes.
      let loaded = false;

      for (const row of output.bundle.sourceEmission.originals) {
        if (row.namespace !== namespace || sourceKey(row.filename) !== key) continue;
        assert.equal(row.origin, "captured");
        assert.ok(row.code === source, "Native load changed for " + path);
        loaded = true;
      }

      assert.ok(loaded || bytes === undefined, "Missing native load for " + path);
    }

    console.log(role, path, "JS bytes", bytes ?? "absent");
  }
}

// The delivered browser resolver records selection, independently of emitted byte counts.
const graph = targets.resume.delivered.resolverGraph;

assert.equal(graph.version, 2);
assert.equal(graph.kind, "module-resolution-graph");
assert.equal(graph.mode, "production");
assert.ok(graph.effectiveConditions.includes("browser"));
assert.ok(sourceKey(graph.rootMapping.constructorRoot) === sourceKey(await realpath(".")));

/** @param {string} text */
function digest(text) {
  return "sha256-" + createHash("sha256").update(text).digest("hex");
}

/** @param {string} filename @param {boolean} [manifest] */
function captured(filename, manifest = false) {
  const key = sourceKey(filename);
  const rows = manifest ? graph.manifests : graph.sources;
  let match;

  for (const row of rows) {
    if (sourceKey(row.filename) !== key) continue;
    assert.ok(!match, "Ambiguous captured filename");
    match = row;
  }

  assert.ok(match, "Missing captured file");
  assert.equal(match.digest, digest(match.source));
  return match;
}

/** @param {string} issuer @param {string[]} requests @param {boolean} [optional] */
function follow(issuer, requests, optional = false) {
  let edge;

  for (const row of graph.edges) {
    if (!requests.includes(row.observed.specifier)) continue;
    if (sourceKey(row.observed.from) !== sourceKey(issuer)) continue;
    assert.ok(!edge, "Ambiguous browser dependency edge");
    edge = row;
  }

  if (!edge && optional) return undefined;
  assert.ok(edge, "Missing browser dependency edge");
  const { observed, result } = edge;

  assert.equal(observed.outcome, "resolved");
  assert.equal(result.kind, "resolved");
  assert.ok(observed.from === issuer, "Unexpected issuer spelling");
  assert.ok(observed.resolvedFilename === result.filename);
  assert.equal(observed.resolvedDigest, result.digest);
  assert.ok(isDeepStrictEqual(observed.provenance, result.provenance));
  const file = captured(result.filename);

  assert.equal(file.digest, result.digest);
  assert.ok(file.source === result.source);
  return result;
}

/**
 * @param {string} name
 * @param {{ packageName: string, packageManifest: string, packageSubpath: string }} provenance
 */
function packageRecord(name, provenance) {
  assert.equal(provenance.packageName, name);
  assert.equal(provenance.packageSubpath, ".");
  const manifest = captured(provenance.packageManifest, true);

  assert.equal(manifest.packageName, name);
  const pkg = JSON.parse(manifest.source);

  assert.equal(pkg.name, name);
  return { version: pkg.version, digest: manifest.digest };
}

const api = captured(await realpath("api.ts"));
const core = follow(api.filename, ["@apollo/client"]);
const apollo = packageRecord("@apollo/client", core.provenance);

assert.equal(apollo.version, "4.3.5");
assert.ok(
  sourceKey(core.filename) ===
    sourceKey(await realpath("node_modules/@apollo/client/core/index.js")),
);
const tag = follow(core.filename, ["graphql-tag"]);
const pkg = packageRecord("graphql-tag", tag.provenance);
const normalize = follow(tag.filename, ["./normalize", "./normalize.js"], true);

/** @param {{ filename: string, digest: string }} file */
function identity(file) {
  return { filenameDigest: digest(sourceKey(file.filename)), sourceDigest: file.digest };
}

console.log(
  JSON.stringify({
    kind: "captured-browser-resolution",
    buildIdentityDigest: digest(buildIdentity),
    api: identity(api),
    apolloManifestDigest: apollo.digest,
    apolloCore: identity(core),
    tagManifestDigest: pkg.digest,
    tagVersion:
      typeof pkg.version === "string" && /^\d{1,5}\.\d{1,5}\.\d{1,5}$/u.test(pkg.version)
        ? pkg.version
        : "unreported",
    graphqlTag: identity(tag),
    normalize: normalize ? identity(normalize) : "no-captured-edge",
  }),
);
