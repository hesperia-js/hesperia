import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  rmdirSync,
  unlinkSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseSync } from "oxc-parser";
import {
  buildCoverageWorkerGraph,
  buildCreatorCoverageGraph,
  elysiaWorkerCoveragePackages,
} from "./coverage-worker-build.ts";
import {
  bindCoverageOwnerRun,
  classifyProjectWorkerOwnerSelection,
  coverageOwnerProfile,
  elysiaWorkerOwnerTestPaths,
  snapshotCoverageOwnerHits,
} from "./coverage-owner-launcher.ts";
import type {
  CreatorCoverageOutput,
  WorkerCoverageOutput,
  WorkerCoverageSourceOutput,
} from "./coverage-worker-build.ts";
import {
  creatorCliCaptureCounts,
  installedCliSiblingModules,
  installedCliSiblingSource,
} from "./coverage-installed-cli.ts";
import {
  inventoryCoverageSources,
  mergeCoverageArtifacts,
  prepareCoverageSource,
  seedCoverageSources,
  writeLcovReport,
  type CoverageArtifact,
  type CoverageFile,
  type CoveragePopulation,
  type PreparedCoverageSource,
} from "./coverage-collector.ts";

import {
  productionProtocolModes,
  productionProtocolTestPath,
  type ProductionProtocolMode,
  type ProductionProtocolReceipt,
} from "./fixtures/coverage-worker-protocol-controls.ts";

const repoPath = resolve(import.meta.dir, "../..");
const outputRoot = resolve(repoPath, ".hesperia/coverage/runs");
const ownerId = "bun-tests";
const driverOwnerId = "bun-tests-driver";
const workerOwnerPrefix = "tooling-project-worker:";
const installedCliCoverageTest = "tests/package/check-installed.test.ts" as const;
const installedCliSource = "packages/tooling/src/cli-main.ts" as const;
const installedCliChildSource = "scripts/ci/coverage-installed-cli.ts" as const;
const configuredPluginCoverageTest = "tests/tooling/configured-plugin.test.ts" as const;
const creatorCliCoverageTest = "tests/tooling/create-hesperia.test.ts" as const;
const creatorCliSources = [
  "packages/create-hesperia/src/cli.ts",
  "packages/create-hesperia/src/creator.ts",
  "packages/create-hesperia/src/templates/elysia.ts",
  "packages/create-hesperia/src/templates/frontend.ts",
] as const;
const bootstrapSources = [
  "scripts/ci/coverage-preload.ts",
  "scripts/ci/coverage-collector.ts",
  "scripts/ci/coverage-inventory.ts",
] as const;
const workerPreloadSource = "scripts/ci/coverage-worker-preload.ts" as const;
const browserPageCoverageTests = new Set([
  "tests/tooling/routing-public-flows.test.ts",
  "tests/tooling/hosting-production.test.ts",
  "tests/routing/navigation-facade.browser.test.ts",
  "tests/routing/navigation-state.browser.test.ts",
]);
const defaultBootstrapImport = "scripts/ci/coverage-preload.ts" as const;

interface BootstrapPreload {
  readonly directory: string;
  readonly preloadPath: string;
}

interface WorkerInvocationReceipt {
  readonly invocationId: string;
  readonly ownerId: string;
  readonly parentPid: number;
  readonly childPid?: number;
  readonly target: string;
  readonly seedArtifact: string;
  readonly spawnSucceeded: boolean;
  readonly terminationObserved: boolean;
  readonly exitCode?: number;
  readonly preTerminationKillCount: number;
  readonly postTerminationKillCount: number;
  readonly abortErrorObserved: boolean;
  readonly abortErrorName?: string;
  readonly packageCaptureReceipt?: { readonly fileName: string; readonly sha256: string };
  readonly expectedProductionExit?: 23;
}

interface SupportInvocationReceipt {
  readonly invocationId: string;
  readonly parentPid: number;
  readonly executablePath: string;
  readonly executableRealPath: string;
  readonly argv: readonly string[];
  readonly processWorkingDirectory: string | null;
  readonly environmentSha256: string | null;
  readonly stdio: readonly ["pipe", "pipe", "inherit"];
  readonly signalProvided: false;
  readonly childPid: number;
  readonly spawnSucceeded: true;
  readonly terminationObserved: true;
  readonly exitCode: 0;
  readonly signalCode: null;
}

interface WorkerInvocationManifest {
  readonly format: "hesperia-coverage-worker-invocations";
  readonly version: 1;
  readonly runId: string;
  readonly populationFingerprint: string;
  readonly invocations: readonly WorkerInvocationReceipt[];
  readonly supportInvocations?: readonly SupportInvocationReceipt[];
  readonly productionProtocolFixtures: readonly ProductionProtocolReceipt[];
  readonly uncorrelatedAbortErrors: number;
  readonly untrackedSpawnCount: number;
  readonly writeError?: string;
}

interface RunArtifacts {
  readonly seeds: readonly CoverageArtifact[];
  readonly hits: readonly CoverageArtifact[];
  readonly namedArtifacts: readonly {
    readonly name: string;
    readonly artifact: CoverageArtifact;
    readonly creatorDigest?: string;
  }[];
  readonly workerManifest?: WorkerInvocationManifest;
  readonly workerAbortedUncaptured: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function preparedRuntimeSchema(prepared: PreparedCoverageSource): string {
  const parsed = parseSync(prepared.path, prepared.instrumentedCode, {
    lang: prepared.loader === "tsx" ? "tsx" : "ts",
    sourceType: "module",
  });

  if (parsed.errors.length > 0) {
    throw new Error(`Unable to parse prepared coverage source: ${prepared.relativePath}`);
  }

  const matches: string[] = [];

  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const entry of value) visit(entry);

      return;
    }

    if (!isRecord(value)) return;

    if (
      value.type === "VariableDeclarator" &&
      isRecord(value.id) &&
      value.id.type === "Identifier" &&
      value.id.name === "coverageData" &&
      isRecord(value.init) &&
      value.init.type === "ObjectExpression" &&
      Array.isArray(value.init.properties)
    ) {
      for (const property of value.init.properties) {
        if (
          !isRecord(property) ||
          (property.type !== "Property" && property.type !== "ObjectProperty") ||
          !isRecord(property.key) ||
          (property.key.name !== "_coverageSchema" && property.key.value !== "_coverageSchema") ||
          !isRecord(property.value) ||
          (property.value.type !== "Literal" && property.value.type !== "StringLiteral") ||
          typeof property.value.value !== "string"
        ) {
          continue;
        }

        matches.push(property.value.value);
      }
    }

    for (const child of Object.values(value)) visit(child);
  };

  visit(parsed.program);

  if (matches.length !== 1 || !/^[a-f0-9]{40}$/u.test(matches[0]!)) {
    throw new Error(
      `Prepared coverage source has no unique runtime schema: ${prepared.relativePath}`,
    );
  }

  return matches[0]!;
}

function canonicalPath(path: string): string {
  const absolute = resolve(path);

  return process.platform === "win32" ? absolute.toLowerCase() : absolute;
}

function expectedTypeScriptApiExecutablePath(): string {
  const platformPackage = `@typescript/typescript-${process.platform}-${process.arch}`;
  const typescriptPackageJsonPath = fileURLToPath(import.meta.resolve("typescript/package.json"));
  const require = createRequire(typescriptPackageJsonPath);
  const packageJsonPath = require.resolve(`${platformPackage}/package.json`);
  const executableName = process.platform === "win32" ? "tsc.exe" : "tsc";

  return realpathSync(join(dirname(packageJsonPath), "lib", executableName));
}

function escapeRegularExpression(value: string): string {
  const specialCharacters = new Set([
    "\\",
    ".",
    "*",
    "+",
    "?",
    "^",
    "$",
    "{",
    "}",
    "(",
    ")",
    "|",
    "[",
    "]",
  ]);

  return [...value]
    .map((character) => (specialCharacters.has(character) ? `\\${character}` : character))
    .join("");
}

interface CreatorModulePin {
  readonly path: string;
  readonly realPath: string;
  readonly hash: string;
  readonly mapRealPath: string;
  readonly mapHash: string;
}

interface CreatorDirectoryCustody {
  readonly path: string;
  readonly dev: number;
  readonly ino: number;
  readonly birthtimeMs: number;
}

function claimCreatorDirectory(path: string): CreatorDirectoryCustody {
  if (canonicalPath(realpathSync(repoPath)) !== canonicalPath(repoPath)) {
    throw new Error("Creator coverage repository is not physical");
  }

  let ancestor = dirname(path);

  while (canonicalPath(ancestor) !== canonicalPath(repoPath)) {
    try {
      const entry = lstatSync(ancestor);

      if (
        entry.isSymbolicLink() ||
        canonicalPath(realpathSync(ancestor)) !== canonicalPath(ancestor)
      ) {
        throw new Error("Creator coverage directory contains a redirect: " + ancestor);
      }
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
    }

    const parent = dirname(ancestor);

    if (parent === ancestor) throw new Error("Creator coverage directory escaped its repository");
    ancestor = parent;
  }

  mkdirSync(dirname(path), { recursive: true });

  if (canonicalPath(realpathSync(dirname(path))) !== canonicalPath(dirname(path))) {
    throw new Error("Creator coverage parent changed physical identity");
  }

  mkdirSync(path);
  const identity = lstatSync(path);

  if (!identity.isDirectory() || canonicalPath(realpathSync(path)) !== canonicalPath(path)) {
    throw new Error("Creator coverage directory changed physical identity");
  }

  return { path, dev: identity.dev, ino: identity.ino, birthtimeMs: identity.birthtimeMs };
}

interface CreatorDirectoryEntry {
  readonly kind: "directory" | "file" | "link";
  readonly identity: string;
}

interface CreatorDirectoryInventory {
  readonly entries: ReadonlyMap<string, CreatorDirectoryEntry>;
  readonly links: ReadonlyMap<string, string>;
}

function creatorDependencyLinks(path: string): Map<string, string> {
  const source = resolve(repoPath, "packages/create-hesperia/node_modules");
  const destination = join(path, "creator-cli-graph", "node_modules");
  const links = new Map<string, string>();

  if (!existsSync(source)) return links;

  for (const entry of readdirSync(source, { withFileTypes: true })) {
    if (entry.name === ".bin") continue;
    const sourcePath = join(source, entry.name);
    const targetPath = join(destination, entry.name);

    if (entry.isDirectory()) {
      for (const child of readdirSync(sourcePath, { withFileTypes: true })) {
        links.set(join(targetPath, child.name), realpathSync(join(sourcePath, child.name)));
      }
    } else {
      links.set(targetPath, realpathSync(sourcePath));
    }
  }

  return links;
}

function creatorDirectoryEntry(path: string, target: string | undefined): CreatorDirectoryEntry {
  const entry = lstatSync(path);
  const identity = [entry.dev, entry.ino, entry.birthtimeMs];

  if (entry.isSymbolicLink()) {
    const link = readlinkSync(path);
    const normalized = link.startsWith("\\\\?\\") ? link.slice(4) : link;

    if (!target || canonicalPath(resolve(dirname(path), normalized)) !== canonicalPath(target)) {
      throw new Error("Unexpected Creator coverage link: " + path);
    }

    return { kind: "link", identity: JSON.stringify([...identity, link]) };
  }

  if (target || canonicalPath(realpathSync(path)) !== canonicalPath(path)) {
    throw new Error("Creator coverage entry redirected or replaced: " + path);
  }

  if (entry.isDirectory()) return { kind: "directory", identity: JSON.stringify(identity) };

  if (!entry.isFile() || entry.nlink !== 1) {
    throw new Error("Unexpected Creator coverage file type or link count: " + path);
  }

  const hash = createHash("sha256").update(readFileSync(path)).digest("hex");
  const after = lstatSync(path);

  if (
    !after.isFile() ||
    after.nlink !== 1 ||
    after.dev !== entry.dev ||
    after.ino !== entry.ino ||
    after.birthtimeMs !== entry.birthtimeMs ||
    after.size !== entry.size ||
    after.mtimeMs !== entry.mtimeMs ||
    canonicalPath(realpathSync(path)) !== canonicalPath(path)
  ) {
    throw new Error("Creator coverage file changed while reading: " + path);
  }

  return { kind: "file", identity: JSON.stringify([...identity, entry.size, entry.nlink, hash]) };
}

function inventoryCreatorDirectory(
  custody: CreatorDirectoryCustody,
  links: ReadonlyMap<string, string>,
): CreatorDirectoryInventory {
  const entries = new Map<string, CreatorDirectoryEntry>();
  const seen = new Set<string>();
  const dependencyRoot = join(custody.path, "creator-cli-graph", "node_modules");
  const linkParents = new Set<string>([dependencyRoot]);

  for (const path of links.keys()) {
    let parent = dirname(path);

    while (parent !== dependencyRoot) {
      linkParents.add(parent);
      const next = dirname(parent);

      if (next === parent) throw new Error("Creator dependency link escaped its root");
      parent = next;
    }
  }

  const visit = (path: string) => {
    const key = canonicalPath(path);

    if (seen.has(key)) throw new Error("Duplicate Creator coverage path: " + path);
    seen.add(key);
    const entry = creatorDirectoryEntry(path, links.get(path));
    const inDependencies = path === dependencyRoot || path.startsWith(dependencyRoot + sep);

    if (
      inDependencies &&
      !links.has(path) &&
      !(entry.kind === "directory" && linkParents.has(path))
    ) {
      throw new Error("Unexpected Creator dependency entry: " + path);
    }

    entries.set(path, entry);

    if (entry.kind === "directory") {
      for (const name of readdirSync(path).sort()) visit(join(path, name));
    }
  };

  visit(custody.path);
  const root = lstatSync(custody.path);

  if (
    root.dev !== custody.dev ||
    root.ino !== custody.ino ||
    root.birthtimeMs !== custody.birthtimeMs ||
    [...links.keys()].some((path) => entries.get(path)?.kind !== "link")
  ) {
    throw new Error("Creator coverage directory custody or dependency inventory changed");
  }

  return { entries, links };
}

function retireCreatorDirectory(
  custody: CreatorDirectoryCustody,
  inventory: CreatorDirectoryInventory | undefined,
): void {
  if (!inventory)
    throw new Error("Incomplete Creator coverage directory retained: " + custody.path);

  const current = inventoryCreatorDirectory(custody, inventory.links);
  const matches = (path: string, actual: CreatorDirectoryEntry | undefined) => {
    const expected = inventory.entries.get(path);

    return (
      !!actual &&
      !!expected &&
      actual.kind === expected.kind &&
      actual.identity === expected.identity
    );
  };

  if (
    current.entries.size !== inventory.entries.size ||
    [...current.entries].some(([path, entry]) => !matches(path, entry))
  ) {
    throw new Error(
      "Creator coverage directory contents changed before retirement: " + custody.path,
    );
  }

  // Remove only individually verified entries. A new child makes the directory removal fail.
  const paths = [...inventory.entries.keys()].sort((a, b) => b.length - a.length);

  for (const path of paths) {
    if (!matches(path, creatorDirectoryEntry(path, inventory.links.get(path)))) {
      throw new Error("Creator coverage entry changed before retirement: " + path);
    }

    const kind = inventory.entries.get(path)!.kind;

    if (kind === "directory") rmdirSync(path);
    else if (kind === "link") rmSync(path);
    else unlinkSync(path);
  }
}

export function bindCreatorModules(directory: string, outputs: readonly CreatorCoverageOutput[]) {
  const stockRoot = resolve(repoPath, "packages/create-hesperia/dist");
  const compiledRoot = resolve(directory, "creator-cli-graph/dist");
  const modules = ["creator.js", "templates/elysia.js", "templates/frontend.js"];
  const expected = ["", "development"].flatMap((profile) =>
    modules.map((module) => join(profile, module)),
  );
  const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
  const within = (root: string, path: string) => {
    const part = relative(root, path);

    return !!part && part !== ".." && !part.startsWith(`..${sep}`) && !isAbsolute(part);
  };
  const pin = (path: string, root: string): CreatorModulePin => {
    const realPath = realpathSync(path);
    const mapRealPath = realpathSync(`${path}.map`);

    if (
      !within(root, path) ||
      !within(root, realPath) ||
      !within(root, mapRealPath) ||
      !statSync(realPath).isFile() ||
      !statSync(mapRealPath).isFile()
    ) {
      throw new Error(`Creator coverage module escaped its profile: ${path}`);
    }

    return {
      path,
      realPath,
      hash: hash(readFileSync(realPath)),
      mapRealPath,
      mapHash: hash(readFileSync(mapRealPath)),
    };
  };

  if (
    outputs.length !== expected.length ||
    canonicalPath(realpathSync(stockRoot)) !== canonicalPath(stockRoot) ||
    canonicalPath(realpathSync(compiledRoot)) !== canonicalPath(compiledRoot)
  ) {
    throw new Error("Creator coverage profile roots or inventory differ");
  }

  const seenOriginal = new Set<string>();
  const seenCompiled = new Set<string>();

  return expected.map((module) => {
    const originalPath = join(stockRoot, module);
    const compiledPath = join(compiledRoot, module);
    const matches = outputs.filter(
      (output) => canonicalPath(output.originalPath) === canonicalPath(originalPath),
    );

    if (
      matches.length !== 1 ||
      canonicalPath(matches[0]!.compiledPath) !== canonicalPath(compiledPath)
    ) {
      throw new Error(`Creator coverage profile has no unique matching output: ${module}`);
    }

    const original = pin(originalPath, stockRoot);
    const compiled = pin(compiledPath, compiledRoot);
    const verified = matches[0]!;

    if (
      canonicalPath(original.realPath) !== canonicalPath(verified.originalRealPath) ||
      original.hash !== verified.originalSha256 ||
      canonicalPath(original.mapRealPath) !== canonicalPath(verified.originalMapRealPath) ||
      original.mapHash !== verified.originalMapSha256 ||
      canonicalPath(compiled.realPath) !== canonicalPath(verified.compiledRealPath) ||
      compiled.hash !== verified.compiledSha256 ||
      canonicalPath(compiled.mapRealPath) !== canonicalPath(verified.compiledMapRealPath) ||
      compiled.mapHash !== verified.compiledMapSha256
    ) {
      throw new Error(`Creator coverage module differs from its verified build: ${module}`);
    }

    const originalKeys = [canonicalPath(original.path), canonicalPath(original.realPath)];
    const compiledKeys = [canonicalPath(compiled.path), canonicalPath(compiled.realPath)];

    if (
      originalKeys.some((key) => seenOriginal.has(key)) ||
      compiledKeys.some((key) => seenCompiled.has(key))
    ) {
      throw new Error(`Creator coverage profile contains a duplicate module: ${module}`);
    }

    originalKeys.forEach((key) => seenOriginal.add(key));
    compiledKeys.forEach((key) => seenCompiled.add(key));
    return { original, compiled };
  });
}

function createBootstrapPreload(
  runId: string,
  preparedSources: readonly PreparedCoverageSource[],
  importAfterSetup:
    | typeof defaultBootstrapImport
    | typeof workerPreloadSource
    | typeof installedCliChildSource = defaultBootstrapImport,
  childProfile: "installed-cli" | "creator-cli" | "configured-plugin-build" = "installed-cli",
  creatorGraph?: { readonly directory: string; readonly outputs: readonly CreatorCoverageOutput[] },
): BootstrapPreload {
  if ((childProfile === "creator-cli") !== (creatorGraph !== undefined)) {
    throw new Error("Creator coverage bootstrap requires its exact compiled graph");
  }

  const creatorBindings =
    creatorGraph && bindCreatorModules(creatorGraph.directory, creatorGraph.outputs);
  const runDirectory = resolve(repoPath, ".hesperia/coverage/bootstrap-builds", runId);
  const directory =
    importAfterSetup === installedCliChildSource
      ? join(runDirectory, `${childProfile}-child`)
      : runDirectory;

  if (existsSync(directory)) throw new Error("Coverage bootstrap build directory already exists");

  const preparedDirectory = join(directory, "prepared");

  mkdirSync(preparedDirectory, { recursive: true });

  const preparedByRelativePath = new Map(
    preparedSources.map((item) => [item.relativePath, item] as const),
  );

  if (preparedByRelativePath.size !== preparedSources.length) {
    throw new Error("Coverage bootstrap preparation contains duplicate paths");
  }

  if (
    importAfterSetup !== defaultBootstrapImport &&
    importAfterSetup !== workerPreloadSource &&
    importAfterSetup !== installedCliChildSource
  ) {
    throw new Error("Coverage bootstrap requested an unsupported import target");
  }

  if (childProfile === "creator-cli" && importAfterSetup !== installedCliChildSource) {
    throw new Error("Creator CLI bootstrap requires its closed child adapter");
  }

  const expectedSources: readonly string[] =
    importAfterSetup === defaultBootstrapImport
      ? bootstrapSources
      : importAfterSetup === workerPreloadSource
        ? [workerPreloadSource]
        : childProfile === "creator-cli"
          ? [installedCliChildSource, ...creatorCliSources]
          : [installedCliChildSource];

  if (preparedSources.some((item) => !expectedSources.includes(item.relativePath))) {
    throw new Error("Coverage bootstrap preparation does not match its known import target");
  }

  const loadSources =
    childProfile === "creator-cli"
      ? expectedSources.filter(
          (source) => source === installedCliChildSource || source === creatorCliSources[0],
        )
      : expectedSources;
  const bindings = loadSources.map((source) => {
    const item = preparedByRelativePath.get(source);

    if (!item) throw new Error(`Coverage bootstrap preparation omitted ${source}`);

    const preparedPath = join(preparedDirectory, basename(item.path));

    writeFileSync(preparedPath, item.instrumentedCode, { flag: "wx" });

    return [item.path, preparedPath] as const;
  });
  const pathsPattern = `^(?:${bindings.map(([source]) => escapeRegularExpression(source)).join("|")})$`;
  const preloadPath = join(directory, "bootstrap-preload.ts");
  const creatorPattern = creatorBindings
    ? "^(?:" +
      creatorBindings
        .flatMap(({ original }) => [original.path, original.realPath])
        .map((path) =>
          escapeRegularExpression(path.replaceAll("\\", "/")).replaceAll("/", String.raw`[\\/]`),
        )
        .join("|") +
      ")$"
    : undefined;
  const creatorPrelude = creatorBindings
    ? `
import { createHash } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
const creatorBindings = ${JSON.stringify(creatorBindings)};
const creatorKey = (path) => process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);
const creatorModules = new Map(creatorBindings.flatMap((binding) =>
  [binding.original.path, binding.original.realPath].map((path) => [creatorKey(path), binding])));
const creatorSeen = new Set();
const creatorFilter = new RegExp(${JSON.stringify(creatorPattern)}, process.platform === "win32" ? "iu" : "u");
function readCreatorPin(pin) {
  const mapPath = pin.path + ".map";
  if (creatorKey(realpathSync(pin.path)) !== creatorKey(pin.realPath) ||
      creatorKey(realpathSync(mapPath)) !== creatorKey(pin.mapRealPath) ||
      !statSync(pin.realPath).isFile() || !statSync(pin.mapRealPath).isFile()) {
    throw new Error("Creator coverage module path changed");
  }
  const bytes = readFileSync(pin.realPath);
  const map = readFileSync(pin.mapRealPath);
  const hash = (value) => createHash("sha256").update(value).digest("hex");
  if (hash(bytes) !== pin.hash || hash(map) !== pin.mapHash ||
      creatorKey(realpathSync(pin.path)) !== creatorKey(pin.realPath) ||
      creatorKey(realpathSync(mapPath)) !== creatorKey(pin.mapRealPath)) {
    throw new Error("Creator coverage module bytes changed");
  }
  return bytes;
}
`
    : "";
  const creatorSetup = creatorBindings
    ? `
    build.onLoad({ filter: creatorFilter }, ({ path }) => {
      const binding = creatorModules.get(creatorKey(path));
      if (!binding) throw new Error("Creator coverage matched an unknown runtime module");
      const key = creatorKey(binding.original.realPath);
      if (creatorSeen.has(key)) throw new Error("Creator coverage loaded a runtime module twice");
      readCreatorPin(binding.original);
      const contents = readCreatorPin(binding.compiled);
      creatorSeen.add(key);
      return { contents: contents.toString("utf8"), loader: "js" };
    });
`
    : "";
  const preloadSource = `
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
${creatorPrelude}

const preparedByPath = new Map(
  ${JSON.stringify(bindings)}.map(([source, prepared]) => [
    process.platform === "win32" ? resolve(source).toLowerCase() : resolve(source),
    prepared,
  ]),
);
const authoredSourceFilter = new RegExp(
  ${JSON.stringify(pathsPattern)},
  process.platform === "win32" ? "iu" : "u",
);

Bun.plugin({
  name: "hesperia-coverage-bootstrap-source-first",
  setup(build) {
    build.onLoad({ filter: authoredSourceFilter }, ({ path }) => {
      const key = process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);
      const preparedPath = preparedByPath.get(key);
      if (!preparedPath) {
        throw new Error("Coverage bootstrap matched an unknown authored source: " + path);
      }
      return { contents: readFileSync(preparedPath, "utf8"), loader: "ts" };
    });
${creatorSetup}
  },
});

await import(pathToFileURL(${JSON.stringify(resolve(repoPath, importAfterSetup))}).href);
`;

  writeFileSync(preloadPath, preloadSource, { flag: "wx" });

  return { directory, preloadPath };
}

function hasCoverageHits(coverage: CoverageFile | undefined): boolean {
  if (!coverage) return false;

  return (
    Object.values(coverage.s).some((count) => count > 0) ||
    Object.values(coverage.f).some((count) => count > 0) ||
    Object.values(coverage.b).some((counts) => counts.some((count) => count > 0))
  );
}

function sourceHasHits(coverage: CoverageArtifact["coverage"], source: string): boolean {
  const authoredPath = resolve(repoPath, source.replaceAll("/", sep));

  return Object.entries(coverage).some(
    ([path, file]) => canonicalPath(path) === canonicalPath(authoredPath) && hasCoverageHits(file),
  );
}

function assertPreparedSourceMatchesPopulation(
  prepared: PreparedCoverageSource,
  population: CoveragePopulation,
  canonicalSeedCoverage: Record<string, CoverageFile>,
): void {
  const populationFile = population.files.find(
    (file) =>
      canonicalPath(resolve(repoPath, file.source.replaceAll("/", sep))) ===
      canonicalPath(prepared.path),
  );
  const canonicalSeed = Object.entries(canonicalSeedCoverage).find(
    ([path]) => canonicalPath(path) === canonicalPath(prepared.path),
  )?.[1];
  const sourceSha256 = createHash("sha256")
    .update(readFileSync(prepared.path, "utf8"), "utf8")
    .digest("hex");

  if (
    !populationFile ||
    populationFile.sourceSha256 !== sourceSha256 ||
    populationFile.canonicalUnitsSha256 !== prepared.ownerFile.unitLayoutSha256 ||
    !canonicalSeed ||
    JSON.stringify(canonicalSeed.inputSourceMap) !== JSON.stringify(prepared.sourceMap) ||
    canonicalSeed.__hesperiaInstrumentedSourceSha256 !== prepared.ownerFile.instrumentedSourceSha256
  ) {
    throw new Error(
      "Coverage bootstrap preparation does not match the current source population: " +
        prepared.relativePath,
    );
  }
}

function supportArtifactSourcesMatch(
  artifact: CoverageArtifact,
  sources: readonly string[],
): boolean {
  const actual = Object.keys(artifact.coverage)
    .map((path) => (process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path)))
    .sort();
  const expected = sources
    .map((source) => {
      const path = resolve(repoPath, source.replaceAll("/", sep));

      return process.platform === "win32" ? path.toLowerCase() : path;
    })
    .sort();

  return JSON.stringify(actual) === JSON.stringify(expected);
}

function assertBootstrapCapture(hits: readonly CoverageArtifact[]): void {
  const ownerHits = hits.filter((artifact) => artifact.ownerId === ownerId);

  for (const source of bootstrapSources) {
    const authoredPath = resolve(repoPath, source.replaceAll("/", sep));
    const captured = ownerHits.some((artifact) =>
      Object.values(artifact.coverage).some(
        (coverage) => resolve(coverage.path) === authoredPath && hasCoverageHits(coverage),
      ),
    );

    if (!captured) {
      throw new Error(`Coverage bootstrap authored-source hit is missing: ${source}`);
    }
  }
}

function assertInstalledCliCapture(artifacts: RunArtifacts, runId: string): void {
  const requiredPaths = [
    installedCliSource,
    installedCliChildSource,
    installedCliSiblingSource("check"),
  ].map((source) => canonicalPath(resolve(repoPath, source)));
  const allowedPaths = new Set([
    ...requiredPaths,
    ...installedCliSiblingModules.map((module) =>
      canonicalPath(resolve(repoPath, installedCliSiblingSource(module))),
    ),
  ]);
  const prefix = runId + "-bun-tests-installed-cli-";
  const uuid = "[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}";
  const pattern = new RegExp(
    "^" +
      escapeRegularExpression(prefix) +
      "([1-5])-" +
      uuid +
      "-hits-\\d+-\\d+-" +
      uuid +
      "\\.json$",
    "u",
  );
  const captures = artifacts.namedArtifacts.filter(({ name }) => name.startsWith(prefix));
  const ordinals = new Set<number>();

  for (const { name, artifact } of captures) {
    const ordinal = Number(pattern.exec(name)?.[1]);
    const entries = Object.entries(artifact.coverage);
    const paths = new Set(entries.map(([path]) => canonicalPath(path)));

    if (
      !Number.isInteger(ordinal) ||
      ordinals.has(ordinal) ||
      artifact.kind !== "hits" ||
      artifact.ownerId !== ownerId ||
      artifact.runId !== runId ||
      paths.size !== entries.length ||
      requiredPaths.some((path) => !paths.has(path)) ||
      entries.some(
        ([path, coverage]) =>
          !allowedPaths.has(canonicalPath(path)) ||
          canonicalPath(path) !== canonicalPath(coverage.path) ||
          !hasCoverageHits(coverage),
      )
    )
      throw new Error("Installed CLI child coverage fragment is foreign or incomplete: " + name);

    ordinals.add(ordinal);
  }

  if (ordinals.size !== 5)
    throw new Error(
      "Installed CLI expected five genuine child fragments with check, CLI and helper hits; found " +
        ordinals.size,
    );
}

function assertConfiguredPluginBuildCapture(
  artifacts: RunArtifacts,
  runId: string,
  preparedSources: readonly PreparedCoverageSource[],
  installedCliMode: boolean,
): void {
  const authoredSources = [installedCliSource, installedCliChildSource] as const;
  const authoredPaths = authoredSources.map((source) =>
    canonicalPath(resolve(repoPath, source.replaceAll("/", sep))),
  );
  const preparedByPath = new Map(
    preparedSources.map((prepared) => [canonicalPath(prepared.path), prepared] as const),
  );

  if (
    preparedByPath.size !== authoredPaths.length ||
    authoredPaths.some((path) => !preparedByPath.has(path))
  ) {
    throw new Error("Configured plugin CLI prepared source identity is incomplete");
  }

  const ordinarySeeds = artifacts.seeds.filter((artifact) => artifact.ownerId === ownerId);

  if (ordinarySeeds.length !== 1) {
    throw new Error("Configured plugin CLI has no unique ordinary source seed");
  }

  if (ordinarySeeds[0]!.runId !== runId) {
    throw new Error("Configured plugin CLI source seed belongs to a different run");
  }

  const expectedSeeds = new Map<string, CoverageFile>();

  for (const path of authoredPaths) {
    const records = Object.entries(ordinarySeeds[0]!.coverage).filter(
      ([recordPath, coverage]) =>
        canonicalPath(recordPath) === path && canonicalPath(coverage.path) === path,
    );

    if (records.length !== 1) {
      throw new Error("Configured plugin CLI ordinary source seed is missing or ambiguous");
    }

    const seed = records[0]![1];
    const preparedSeed = preparedByPath.get(path)?.seed;

    if (
      !preparedSeed ||
      canonicalPath(preparedSeed.path) !== path ||
      JSON.stringify(seed.statementMap) !== JSON.stringify(preparedSeed.statementMap) ||
      JSON.stringify(seed.fnMap) !== JSON.stringify(preparedSeed.fnMap) ||
      JSON.stringify(seed.branchMap) !== JSON.stringify(preparedSeed.branchMap) ||
      JSON.stringify(seed.inputSourceMap) !== JSON.stringify(preparedSeed.inputSourceMap)
    ) {
      throw new Error("Configured plugin CLI seed differs from its fresh prepared graph");
    }

    expectedSeeds.set(path, seed);
  }

  const escapedRunId = escapeRegularExpression(runId);
  const configuredGroupPattern = new RegExp(
    `^${escapedRunId}-bun-tests-configured-plugin-build-(1|2)-hits-\\d+-\\d+-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\\.json$`,
    "u",
  );
  const configuredArtifactPrefix = `${runId}-bun-tests-configured-plugin-build-`;
  const configuredCandidates = artifacts.namedArtifacts.filter((entry) =>
    entry.name.startsWith(configuredArtifactPrefix),
  );
  const configuredGroups = configuredCandidates
    .flatMap((entry) => {
      const match = configuredGroupPattern.exec(entry.name);

      return match ? [{ ...entry, ordinal: Number(match[1]) }] : [];
    })
    .sort((left, right) => left.ordinal - right.ordinal);

  if (
    configuredCandidates.length !== 2 ||
    configuredGroups.length !== 2 ||
    configuredGroups[0]!.ordinal !== 1 ||
    configuredGroups[1]!.ordinal !== 2
  ) {
    throw new Error("Configured plugin CLI expected two distinct ordered child groups");
  }

  const sourcePairArtifacts = artifacts.hits.filter((artifact) => {
    if (artifact.ownerId !== ownerId) return false;

    const paths = Object.keys(artifact.coverage).map(canonicalPath);

    return (
      paths.length === authoredPaths.length &&
      new Set(paths).size === authoredPaths.length &&
      authoredPaths.every((path) => paths.includes(path))
    );
  });

  if (sourcePairArtifacts.length !== 2) {
    throw new Error("Configured plugin CLI found missing or foreign CLI/helper hit groups");
  }

  if (configuredGroups.some(({ artifact }) => !sourcePairArtifacts.includes(artifact))) {
    throw new Error("Configured plugin CLI group has an unexpected authored-source set");
  }

  if (installedCliMode) assertInstalledCliCapture(artifacts, runId);

  for (const { artifact } of configuredGroups) {
    if (
      artifact.kind !== "hits" ||
      artifact.runId !== runId ||
      artifact.ownerId !== ownerId ||
      artifact.populationFingerprint !== ordinarySeeds[0]!.populationFingerprint
    ) {
      throw new Error("Configured plugin CLI child group is not bound to its ordinary run seed");
    }

    for (const [path, coverage] of Object.entries(artifact.coverage)) {
      const key = canonicalPath(path);
      const prepared = preparedByPath.get(key);
      const seed = expectedSeeds.get(key);

      if (
        !prepared?.bootstrapHash ||
        !seed ||
        canonicalPath(coverage.path) !== key ||
        !hasCoverageHits(coverage) ||
        coverage.hash !== prepared.bootstrapHash ||
        coverage._coverageSchema !== preparedRuntimeSchema(prepared) ||
        JSON.stringify(coverage.statementMap) !== JSON.stringify(seed.statementMap) ||
        JSON.stringify(coverage.fnMap) !== JSON.stringify(seed.fnMap) ||
        JSON.stringify(coverage.branchMap) !== JSON.stringify(seed.branchMap) ||
        JSON.stringify(coverage.inputSourceMap) !== JSON.stringify(seed.inputSourceMap) ||
        coverage.__hesperiaInstrumentedSourceSha256 !== prepared.ownerFile.instrumentedSourceSha256
      ) {
        throw new Error("Configured plugin CLI child maps or source identity differ from its seed");
      }
    }
  }
}

interface CreatorParents {
  readonly pid: number;
  readonly records: ReadonlyMap<string, unknown>;
}

interface CreatorChildHit {
  readonly name: string;
  readonly sha256: string;
  readonly admitted: boolean;
}

/** @internal Join checked Creator calls to the test owner and its settled wrapper. */
export function assertCreatorCallOwners(
  runId: string,
  parents: CreatorParents,
  hits: readonly CreatorChildHit[],
  windows: boolean,
): string | undefined {
  const total = creatorCliCaptureCounts.preflight + creatorCliCaptureCounts.admitted;
  const directCount = total - Number(windows);
  const ordinals = new Set<number>();
  const identities = new Set<string>();
  const acknowledgement = parents.records.get("conpty.json");
  const prefix = `${runId}-${ownerId}-creator-cli-`;
  let cancellation: string | undefined;

  if (
    !Number.isSafeInteger(parents.pid) ||
    parents.pid <= 0 ||
    hits.length !== total ||
    parents.records.size !== total + Number(windows) ||
    parents.records.has("conpty.json") !== windows ||
    hits.filter((hit) => hit.admitted).length !== creatorCliCaptureCounts.admitted
  ) {
    throw new Error("Creator CLI parent evidence is incomplete or unexpected");
  }

  for (const hit of hits) {
    if (!hit.name.startsWith(prefix)) throw new Error("Unexpected Creator CLI fragment owner");

    const identity = /^(\d+)-([0-9a-f-]{36})-hits-(\d+)-\d+-[0-9a-f-]{36}\.json$/u.exec(
      hit.name.slice(prefix.length),
    );

    if (!identity || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u.test(identity[2]!)) {
      throw new Error("Invalid Creator CLI invocation identity");
    }

    const ordinal = Number(identity[1]);
    const uuid = identity[2]!;
    const invocationId = `creator-cli-${ordinal}-${uuid}`;
    const call = parents.records.get(invocationId + ".json");

    if (
      !isRecord(call) ||
      call.runId !== runId ||
      call.invocationId !== invocationId ||
      identities.has(uuid) ||
      identity[1] !== String(ordinal) ||
      typeof call.childPid !== "number" ||
      !Number.isSafeInteger(call.childPid) ||
      call.childPid <= 0 ||
      String(call.childPid) !== identity[3] ||
      call.fragment !== hit.name ||
      call.sha256 !== hit.sha256 ||
      !/^[0-9a-f]{64}$/u.test(hit.sha256) ||
      (call.command !== "admitted" && call.command !== "refused" && call.command !== "metadata") ||
      (call.command === "admitted") !== hit.admitted ||
      (call.command === "metadata" && call.exitCode !== 0) ||
      (call.command === "refused" && call.exitCode !== 1) ||
      (hit.admitted && call.exitCode !== 0 && call.exitCode !== 1 && call.exitCode !== 130)
    ) {
      throw new Error("Creator CLI invocation does not match its checked child fragment");
    }

    identities.add(uuid);

    if (call.inherited === true) {
      if (
        !windows ||
        !isRecord(acknowledgement) ||
        acknowledgement.runId !== runId ||
        acknowledgement.ownerPid !== parents.pid ||
        acknowledgement.wrapperPid !== call.parentPid ||
        typeof call.parentPid !== "number" ||
        !Number.isSafeInteger(call.parentPid) ||
        call.parentPid <= 0 ||
        call.parentPid === parents.pid ||
        acknowledgement.invocationId !== invocationId ||
        typeof call.wrapperNonce !== "string" ||
        !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u.test(call.wrapperNonce) ||
        acknowledgement.wrapperNonce !== call.wrapperNonce ||
        acknowledgement.settlement !== "natural-130" ||
        acknowledgement.exitCode !== 130 ||
        ordinal !== 1 ||
        !hit.admitted ||
        call.exitCode !== 130
      ) {
        throw new Error("Creator CLI wrapper did not acknowledge its checked cancellation");
      }
    } else {
      if (
        call.wrapperNonce !== undefined ||
        call.inherited !== false ||
        call.parentPid !== parents.pid ||
        ordinal < 1 ||
        ordinal > directCount ||
        ordinals.has(ordinal)
      ) {
        throw new Error("Creator CLI direct owner or ordinal differs");
      }

      ordinals.add(ordinal);
    }

    if (call.exitCode === 130) {
      if (cancellation || call.inherited !== windows) {
        throw new Error("Unmatched Creator CLI cancellation");
      }

      cancellation = invocationId;
    }
  }

  if (ordinals.size !== directCount || !cancellation) {
    throw new Error("Creator CLI invocation sequence is incomplete");
  }

  return windows ? cancellation : undefined;
}

function readCreatorParents(profile: string, pid: number): CreatorParents {
  const directory = join(dirname(profile), "creator-parents");

  if (
    !lstatSync(directory).isDirectory() ||
    canonicalPath(realpathSync(directory)) !== canonicalPath(directory)
  ) {
    throw new Error("Creator CLI parent directory has been redirected");
  }

  const records = new Map<string, unknown>();

  for (const file of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, file.name);

    if (
      !file.isFile() ||
      lstatSync(path).nlink !== 1 ||
      canonicalPath(realpathSync(path)) !== canonicalPath(path)
    ) {
      throw new Error("Creator invocation evidence is not a private file");
    }

    records.set(file.name, JSON.parse(readFileSync(path, "utf8")) as unknown);
  }

  return { pid, records };
}

function assertCreatorCliCapture(
  seeds: readonly CoverageArtifact[],
  hits: readonly CoverageArtifact[],
  preparedSources: readonly PreparedCoverageSource[],
): void {
  const authoredSources = [...creatorCliSources, installedCliChildSource];
  const authoredPaths = authoredSources.map((source) =>
    canonicalPath(resolve(repoPath, source.replaceAll("/", sep))),
  );
  const seedArtifacts = seeds.filter((artifact) => artifact.ownerId === ownerId);

  if (seedArtifacts.length !== 1) {
    throw new Error("Creator CLI coverage has no unique ordinary source seed");
  }

  const seedCoverage = seedArtifacts[0]!.coverage;
  const expectedSeeds = new Map<string, CoverageFile>();

  for (const path of authoredPaths) {
    const records = Object.entries(seedCoverage).filter(
      ([recordPath, coverage]) =>
        canonicalPath(recordPath) === path && canonicalPath(coverage.path) === path,
    );

    if (records.length !== 1) {
      throw new Error("Creator CLI ordinary source seed is missing or ambiguous");
    }

    expectedSeeds.set(path, records[0]![1]);
  }

  const preparedByPath = new Map(
    preparedSources.map((prepared) => [canonicalPath(prepared.path), prepared] as const),
  );

  if (
    preparedByPath.size !== authoredPaths.length ||
    authoredPaths.some((path) => !preparedByPath.has(path))
  ) {
    throw new Error("Creator CLI prepared source identity is incomplete");
  }

  const expectedRuntimeSchemas = new Map(
    preparedSources.map((prepared) => [
      canonicalPath(prepared.path),
      preparedRuntimeSchema(prepared),
    ]),
  );

  const creatorEntryPath = canonicalPath(resolve(repoPath, creatorCliSources[0]));
  const creatorHits = hits.filter(
    (artifact) =>
      artifact.ownerId === ownerId &&
      Object.keys(artifact.coverage).some((path) => canonicalPath(path) === creatorEntryPath),
  );

  const expectedChildCount = creatorCliCaptureCounts.preflight + creatorCliCaptureCounts.admitted;

  if (creatorHits.length !== expectedChildCount) {
    throw new Error(
      `Creator CLI coverage expected ${expectedChildCount} genuine child fragments; found ${creatorHits.length}`,
    );
  }

  const preflightPaths = [
    creatorEntryPath,
    canonicalPath(resolve(repoPath, installedCliChildSource)),
  ];
  let preflightCount = 0;
  let admittedCount = 0;

  for (const artifact of creatorHits) {
    const entries = Object.entries(artifact.coverage);
    const entryPaths = new Set(entries.map(([path]) => canonicalPath(path)));
    const hasExactly = (paths: readonly string[]): boolean =>
      entries.length === paths.length &&
      entryPaths.size === paths.length &&
      paths.every((path) => entryPaths.has(path));

    if (hasExactly(preflightPaths)) preflightCount++;
    else if (hasExactly(authoredPaths)) admittedCount++;
    else throw new Error("Creator CLI child fragment has an unexpected authored-source set");

    for (const [path, coverage] of entries) {
      const key = canonicalPath(path);
      const seed = expectedSeeds.get(key);
      const prepared = preparedByPath.get(key);

      if (
        !seed ||
        !prepared?.bootstrapHash ||
        canonicalPath(coverage.path) !== key ||
        !hasCoverageHits(coverage) ||
        coverage.hash !== prepared.bootstrapHash ||
        coverage._coverageSchema !== expectedRuntimeSchemas.get(key) ||
        JSON.stringify(coverage.statementMap) !== JSON.stringify(seed.statementMap) ||
        JSON.stringify(coverage.fnMap) !== JSON.stringify(seed.fnMap) ||
        JSON.stringify(coverage.branchMap) !== JSON.stringify(seed.branchMap) ||
        JSON.stringify(coverage.inputSourceMap) !== JSON.stringify(seed.inputSourceMap) ||
        coverage.__hesperiaInstrumentedSourceSha256 !== prepared.ownerFile.instrumentedSourceSha256
      ) {
        throw new Error("Creator CLI child maps or source identity differ from its ordinary seed");
      }
    }
  }

  if (
    preflightCount !== creatorCliCaptureCounts.preflight ||
    admittedCount !== creatorCliCaptureCounts.admitted
  ) {
    throw new Error(
      `Creator CLI child coverage cohort differs: ${preflightCount} preflight, ${admittedCount} admitted`,
    );
  }
}

function testPathsFromArguments(args: readonly string[]): readonly string[] {
  const targets = args[0] === "--" ? args.slice(1) : args;

  if (targets.length === 0) {
    throw new Error("Usage: bun run scripts/ci/run-coverage.ts <test-path>...");
  }

  return targets.map((target) => {
    if (target.startsWith("-"))
      throw new Error(`Coverage runner accepts test paths only: ${target}`);

    const absolutePath = resolve(repoPath, target);
    const relativePath = relative(repoPath, absolutePath);

    if (
      relativePath === "" ||
      relativePath === ".." ||
      relativePath.startsWith(`..${sep}`) ||
      resolve(repoPath, relativePath) !== absolutePath
    ) {
      throw new Error(`Coverage test path must be inside the repository: ${target}`);
    }

    const stat = statSync(absolutePath);

    if (!stat.isFile() && !stat.isDirectory()) {
      throw new Error(`Coverage test path is not a file or directory: ${target}`);
    }

    return relativePath.split(sep).join("/");
  });
}

function validateWorkerManifest(
  value: unknown,
  runId: string,
  population: CoveragePopulation,
  supportRequired: boolean,
): WorkerInvocationManifest {
  if (
    !isRecord(value) ||
    value.format !== "hesperia-coverage-worker-invocations" ||
    value.version !== 1 ||
    value.runId !== runId ||
    value.populationFingerprint !== population.fingerprint ||
    !Array.isArray(value.invocations) ||
    (value.supportInvocations !== undefined && !Array.isArray(value.supportInvocations)) ||
    !Array.isArray(value.productionProtocolFixtures) ||
    !Number.isSafeInteger(value.uncorrelatedAbortErrors) ||
    value.uncorrelatedAbortErrors !== 0 ||
    !Number.isSafeInteger(value.untrackedSpawnCount) ||
    value.untrackedSpawnCount !== 0 ||
    value.writeError !== undefined
  ) {
    throw new Error("Malformed or stale project worker invocation receipt");
  }

  const seen = new Set<string>();
  let expectedProductionExitSeen = false;
  const invocations = value.invocations.map((item) => {
    if (
      !isRecord(item) ||
      typeof item.invocationId !== "string" ||
      !/^[a-f0-9-]{36}$/u.test(item.invocationId) ||
      item.ownerId !== `${workerOwnerPrefix}${item.invocationId}` ||
      seen.has(item.ownerId) ||
      typeof item.parentPid !== "number" ||
      !Number.isSafeInteger(item.parentPid) ||
      typeof item.childPid !== "number" ||
      !Number.isSafeInteger(item.childPid) ||
      Number(item.parentPid) <= 0 ||
      Number(item.childPid) <= 0 ||
      item.spawnSucceeded !== true ||
      item.terminationObserved !== true ||
      typeof item.exitCode !== "number" ||
      !Number.isSafeInteger(item.exitCode) ||
      typeof item.target !== "string" ||
      item.target !== "packages/tooling/dist/project-worker.js" ||
      typeof item.seedArtifact !== "string" ||
      !item.seedArtifact.startsWith(`${runId}-`) ||
      !item.seedArtifact.endsWith(".json") ||
      basename(item.seedArtifact) !== item.seedArtifact ||
      typeof item.preTerminationKillCount !== "number" ||
      !Number.isSafeInteger(item.preTerminationKillCount) ||
      Number(item.preTerminationKillCount) < 0 ||
      typeof item.postTerminationKillCount !== "number" ||
      !Number.isSafeInteger(item.postTerminationKillCount) ||
      Number(item.postTerminationKillCount) < 0 ||
      typeof item.abortErrorObserved !== "boolean" ||
      (item.abortErrorName !== undefined && typeof item.abortErrorName !== "string") ||
      (item.packageCaptureReceipt !== undefined &&
        (!isRecord(item.packageCaptureReceipt) ||
          typeof item.packageCaptureReceipt.fileName !== "string" ||
          basename(item.packageCaptureReceipt.fileName) !== item.packageCaptureReceipt.fileName ||
          typeof item.packageCaptureReceipt.sha256 !== "string" ||
          !/^[a-f0-9]{64}$/u.test(item.packageCaptureReceipt.sha256)))
    ) {
      throw new Error("Project worker receipt contains an invalid invocation");
    }

    if (
      (item.preTerminationKillCount > 0 &&
        (item.abortErrorObserved !== true || item.abortErrorName !== "AbortError")) ||
      (item.abortErrorObserved && item.preTerminationKillCount === 0)
    ) {
      throw new Error(`Project worker cancellation is not correlated for ${item.ownerId}`);
    }

    if (item.expectedProductionExit !== undefined) {
      if (
        expectedProductionExitSeen ||
        item.expectedProductionExit !== 23 ||
        item.exitCode !== 23 ||
        item.preTerminationKillCount !== 0 ||
        item.postTerminationKillCount !== 0 ||
        item.abortErrorObserved ||
        item.abortErrorName !== undefined
      ) {
        throw new Error(`Invalid production worker early-exit receipt for ${item.ownerId}`);
      }

      expectedProductionExitSeen = true;
    } else if (item.exitCode !== 0 && item.exitCode !== 1 && !item.abortErrorObserved) {
      throw new Error(`Project worker exited unexpectedly for ${item.ownerId}: ${item.exitCode}`);
    }

    seen.add(item.ownerId);

    return item as unknown as WorkerInvocationReceipt;
  });

  if (invocations.length === 0) throw new Error("Project worker receipt has no invocations");

  const supportIds = new Set<string>();
  const expectedExecutablePath =
    Array.isArray(value.supportInvocations) && value.supportInvocations.length > 0
      ? expectedTypeScriptApiExecutablePath()
      : undefined;
  const supportParentPid = invocations[0]!.parentPid;
  const supportValues = Array.isArray(value.supportInvocations) ? value.supportInvocations : [];
  const supportInvocations = supportValues.map((item) => {
    const validArgv =
      isRecord(item) &&
      Array.isArray(item.argv) &&
      item.argv.every((argument) => typeof argument === "string") &&
      item.argv.length === 5 &&
      item.argv[0] === "--api" &&
      item.argv[1] === "--async" &&
      item.argv[2] === "--cwd" &&
      isAbsolute(String(item.argv[3])) &&
      (item.argv[4] === "--callbacks=readFile,fileExists" ||
        item.argv[4] === "--callbacks=readFile,fileExists,directoryExists" ||
        item.argv[4] ===
          "--callbacks=readFile,fileExists,directoryExists,getAccessibleEntries,realpath");
    const validExecutable =
      isRecord(item) &&
      expectedExecutablePath !== undefined &&
      typeof item.executablePath === "string" &&
      isAbsolute(item.executablePath) &&
      typeof item.executableRealPath === "string" &&
      (() => {
        try {
          return (
            canonicalPath(realpathSync(item.executablePath)) ===
              canonicalPath(expectedExecutablePath) &&
            canonicalPath(item.executableRealPath) === canonicalPath(expectedExecutablePath)
          );
        } catch {
          return false;
        }
      })();

    if (
      !isRecord(item) ||
      typeof item.invocationId !== "string" ||
      !/^[a-f0-9-]{36}$/u.test(item.invocationId) ||
      supportIds.has(item.invocationId) ||
      item.parentPid !== supportParentPid ||
      !Number.isSafeInteger(item.parentPid) ||
      typeof item.childPid !== "number" ||
      !Number.isSafeInteger(item.childPid) ||
      Number(item.childPid) <= 0 ||
      !validExecutable ||
      !validArgv ||
      (item.processWorkingDirectory !== null &&
        (typeof item.processWorkingDirectory !== "string" ||
          !isAbsolute(item.processWorkingDirectory) ||
          canonicalPath(item.processWorkingDirectory) !== canonicalPath(repoPath))) ||
      (item.environmentSha256 !== null &&
        (typeof item.environmentSha256 !== "string" ||
          !/^[a-f0-9]{64}$/u.test(item.environmentSha256))) ||
      !Array.isArray(item.stdio) ||
      item.stdio.length !== 3 ||
      item.stdio[0] !== "pipe" ||
      item.stdio[1] !== "pipe" ||
      item.stdio[2] !== "inherit" ||
      item.signalProvided !== false ||
      item.spawnSucceeded !== true ||
      item.terminationObserved !== true ||
      item.exitCode !== 0 ||
      item.signalCode !== null
    ) {
      throw new Error("TypeScript API support receipt contains an invalid invocation");
    }

    supportIds.add(item.invocationId);

    return item as unknown as SupportInvocationReceipt;
  });

  if (supportRequired !== supportInvocations.length > 0) {
    throw new Error("TypeScript API support receipt does not match the selected coverage owner");
  }

  const observedModes = new Set<ProductionProtocolMode>();
  const productionProtocolFixtures = value.productionProtocolFixtures.map((item) => {
    const mode =
      isRecord(item) && productionProtocolModes.find((candidate) => candidate === item.mode);

    if (
      !isRecord(item) ||
      !mode ||
      observedModes.has(mode) ||
      item.parentPid !== invocations[0]!.parentPid ||
      typeof item.childPid !== "number" ||
      !Number.isSafeInteger(item.childPid) ||
      item.childPid <= 0 ||
      item.childPid === item.parentPid ||
      typeof item.exitCode !== "number" ||
      !Number.isSafeInteger(item.exitCode) ||
      item.terminationObserved !== true
    ) {
      throw new Error("Invalid production protocol fixture retirement receipt");
    }

    observedModes.add(mode);

    return {
      mode,
      parentPid: invocations[0]!.parentPid,
      childPid: item.childPid,
      exitCode: item.exitCode,
      terminationObserved: true,
    };
  });

  return {
    ...(value as unknown as WorkerInvocationManifest),
    invocations,
    supportInvocations,
    productionProtocolFixtures,
  };
}

interface WorkerPackageCaptureReceipt {
  readonly format: "hesperia-worker-package-capture";
  readonly version: 1;
  readonly runId: string;
  readonly ownerId: string;
  readonly processId: number;
  readonly compiledModulePaths: readonly { readonly path: string; readonly realPath: string }[];
  readonly directSourcePaths: readonly { readonly path: string; readonly realPath: string }[];
  readonly buildSubstitutionPaths: readonly { readonly path: string; readonly realPath: string }[];
}

interface WorkerCaptureContext {
  readonly directory: string;
  readonly outputs: readonly WorkerCoverageOutput[];
  readonly sourceOutputs: readonly WorkerCoverageSourceOutput[];
  readonly elysiaTestPaths: readonly string[];
}

function readPackageCaptureReceipt(
  reference: { readonly fileName: string; readonly sha256: string } | undefined,
  expectedFileName: string,
  expectedOwnerId: string,
  expectedPid: number,
  runId: string,
  directory: string,
): WorkerPackageCaptureReceipt | undefined {
  if (!reference) return undefined;

  if (reference.fileName !== expectedFileName) {
    throw new Error(`Project worker package receipt filename does not match ${expectedOwnerId}`);
  }

  const path = resolve(directory, reference.fileName);

  if (relative(directory, path).startsWith(`..${sep}`) || !existsSync(path)) {
    throw new Error(`Project worker package receipt sidecar is missing: ${reference.fileName}`);
  }

  const content = readFileSync(path, "utf8");

  if (createHash("sha256").update(content).digest("hex") !== reference.sha256) {
    throw new Error(`Project worker package receipt hash mismatch: ${reference.fileName}`);
  }

  let value: unknown;

  try {
    value = JSON.parse(content);
  } catch (error) {
    throw new Error(`Project worker package receipt is malformed: ${reference.fileName}`, {
      cause: error,
    });
  }

  if (
    !isRecord(value) ||
    value.format !== "hesperia-worker-package-capture" ||
    value.version !== 1 ||
    value.runId !== runId ||
    value.ownerId !== expectedOwnerId ||
    value.processId !== expectedPid ||
    !Array.isArray(value.compiledModulePaths) ||
    !Array.isArray(value.directSourcePaths) ||
    !Array.isArray(value.buildSubstitutionPaths)
  ) {
    throw new Error(`Project worker package receipt identity mismatch: ${reference.fileName}`);
  }

  for (const field of [
    "compiledModulePaths",
    "directSourcePaths",
    "buildSubstitutionPaths",
  ] as const) {
    for (const entry of value[field] as unknown[]) {
      if (
        !isRecord(entry) ||
        typeof entry.path !== "string" ||
        typeof entry.realPath !== "string" ||
        canonicalPath(realpathSync(entry.path)) !== canonicalPath(entry.realPath)
      ) {
        throw new Error(
          `Project worker package receipt has an invalid realpath: ${reference.fileName}`,
        );
      }
    }
  }

  return value as unknown as WorkerPackageCaptureReceipt;
}

function validateWorkerPackageCapture(
  manifest: WorkerInvocationManifest,
  runId: string,
  context: WorkerCaptureContext,
): void {
  const elysiaDist = context.outputs.filter((output) =>
    output.originalPath.replaceAll("\\", "/").includes("/packages/elysia/dist/"),
  );
  const distRealpaths = new Set(
    elysiaDist.map((output) => canonicalPath(realpathSync(output.originalPath))),
  );
  const sourceRealpaths = new Set(
    context.sourceOutputs.map((output) => canonicalPath(realpathSync(output.originalPath))),
  );

  const validatePaths = (
    records: readonly { readonly path: string; readonly realPath: string }[],
    allowedRealpaths: ReadonlySet<string>,
    pathPredicate: (path: string) => boolean,
    label: string,
  ) => {
    for (const record of records) {
      if (!pathPredicate(record.path) || !allowedRealpaths.has(canonicalPath(record.realPath))) {
        throw new Error(
          `Project worker ${label} is outside the admitted Elysia map: ${record.path}`,
        );
      }
    }
  };

  const isElysiaDistPath = (path: string) => {
    const normalized = path.replaceAll("\\", "/").toLowerCase();

    return (
      normalized.includes("/packages/elysia/dist/") ||
      normalized.includes("/node_modules/@hesperia/elysia/dist/")
    );
  };

  const sourcePaths = new Set(
    context.sourceOutputs.map((output) => canonicalPath(output.originalPath)),
  );
  const childReceipts: WorkerPackageCaptureReceipt[] = [];
  const referencedSidecars = new Set<string>();

  for (const invocation of manifest.invocations) {
    const aborted =
      invocation.preTerminationKillCount > 0 &&
      invocation.abortErrorObserved &&
      invocation.exitCode !== 0 &&
      invocation.exitCode !== 1;
    const receipt = readPackageCaptureReceipt(
      invocation.packageCaptureReceipt,
      `${invocation.invocationId}.json`,
      invocation.ownerId,
      invocation.childPid!,
      runId,
      context.directory,
    );

    if (invocation.packageCaptureReceipt) {
      const fileName = invocation.packageCaptureReceipt.fileName;

      if (referencedSidecars.has(fileName)) {
        throw new Error(
          `Project worker package receipt sidecar is referenced more than once: ${fileName}`,
        );
      }

      referencedSidecars.add(fileName);
    }

    if (!aborted && !receipt) {
      throw new Error(
        `Completed project worker omitted its Elysia capture receipt: ${invocation.ownerId}`,
      );
    }

    if (receipt) {
      validatePaths(
        receipt.compiledModulePaths,
        distRealpaths,
        isElysiaDistPath,
        "compiled module receipt",
      );

      validatePaths(
        receipt.directSourcePaths,
        sourceRealpaths,
        (path) => sourcePaths.has(canonicalPath(path)),
        "direct source receipt",
      );

      validatePaths(
        receipt.buildSubstitutionPaths,
        distRealpaths,
        isElysiaDistPath,
        "Bun.build receipt",
      );

      childReceipts.push(receipt);
    }
  }

  const sidecarEntries = readdirSync(context.directory, { withFileTypes: true });

  if (
    sidecarEntries.length !== referencedSidecars.size ||
    sidecarEntries.some((entry) => !entry.isFile() || !referencedSidecars.has(entry.name))
  ) {
    throw new Error(
      "Project worker capture directory contains an orphan, duplicate, or unknown sidecar",
    );
  }

  const importedApiSelected = context.elysiaTestPaths.includes(
    "tests/compiler/imported-api.test.ts",
  );
  const analyzeProjectSelected = context.elysiaTestPaths.includes(
    "tests/tooling/analyze-project.test.ts",
  );

  if (analyzeProjectSelected) {
    const directSources = new Set(
      childReceipts.flatMap((receipt) =>
        receipt.directSourcePaths.map((entry) =>
          relative(repoPath, entry.realPath).split(sep).join("/"),
        ),
      ),
    );

    for (const source of [
      "packages/elysia/src/project-plugin.ts",
      "packages/elysia/src/app-analysis.ts",
    ]) {
      if (!directSources.has(source))
        throw new Error(`Elysia direct-source receipt omitted ${source}`);
    }
  }

  if (importedApiSelected) {
    const buildModules = new Set(
      childReceipts.flatMap((receipt) =>
        receipt.buildSubstitutionPaths.map((entry) =>
          relative(repoPath, entry.realPath).split(sep).join("/"),
        ),
      ),
    );

    for (const module of [
      "packages/elysia/dist/client.js",
      "packages/elysia/dist/http-adapter.js",
    ]) {
      if (!buildModules.has(module)) throw new Error(`Elysia Bun.build receipt omitted ${module}`);
    }
  }
}

function readRunResultArtifacts(
  directory: string,
  runId: string,
  workerMode: boolean,
  population?: CoveragePopulation,
  captureContext?: WorkerCaptureContext,
): RunArtifacts {
  const entries = readdirSync(directory, { withFileTypes: true });

  if (entries.length === 0) throw new Error("Bun test owner produced no coverage artifacts");

  const receiptEntries = entries.filter((entry) => entry.name === "worker-invocations.json");

  if ((workerMode && receiptEntries.length !== 1) || (!workerMode && receiptEntries.length !== 0)) {
    throw new Error("Coverage output has a missing or unexpected project worker receipt");
  }

  if (receiptEntries.some((entry) => !entry.isFile())) {
    throw new Error("Project worker invocation receipt is not a file");
  }

  const workerManifest = workerMode
    ? validateWorkerManifest(
        JSON.parse(readFileSync(join(directory, "worker-invocations.json"), "utf8")),
        runId,
        population!,
        captureContext?.elysiaTestPaths.some(
          (path) =>
            path === "tests/compiler/imported-api.test.ts" ||
            path === "tests/tooling/analyze-project.test.ts",
        ) ?? false,
      )
    : undefined;

  if (workerManifest && captureContext) {
    validateWorkerPackageCapture(workerManifest, runId, captureContext);
  }

  const workerOwners = new Set(workerManifest?.invocations.map((item) => item.ownerId));

  const namedArtifacts = entries
    .filter((entry) => entry.name !== "worker-invocations.json")
    .map((entry) => {
      if (!entry.isFile() || !entry.name.endsWith(".json") || !entry.name.startsWith(`${runId}-`)) {
        throw new Error(`Unexpected coverage output in the owned run directory: ${entry.name}`);
      }

      const content = readFileSync(join(directory, entry.name), "utf8");
      let value: unknown;

      try {
        value = JSON.parse(content);
      } catch (error) {
        throw new Error(`Malformed coverage artifact ${entry.name}`, { cause: error });
      }

      if (!isRecord(value)) throw new Error(`Malformed coverage artifact ${entry.name}`);

      if (value.runId !== runId) throw new Error(`Stale coverage artifact ${entry.name}`);

      if (
        value.ownerId !== ownerId &&
        value.ownerId !== driverOwnerId &&
        !workerOwners.has(String(value.ownerId))
      ) {
        throw new Error(`Unexpected coverage owner in artifact ${entry.name}`);
      }

      if (value.platform !== process.platform) {
        throw new Error(`Coverage artifact platform mismatch in ${entry.name}`);
      }

      if (value.kind !== "seed" && value.kind !== "hits") {
        throw new Error(`Coverage artifact has an invalid kind: ${entry.name}`);
      }

      return {
        name: entry.name,
        artifact: value as unknown as CoverageArtifact,
        ...(entry.name.startsWith(`${runId}-${ownerId}-creator-cli-`)
          ? { creatorDigest: createHash("sha256").update(content).digest("hex") }
          : {}),
      };
    });
  const artifacts = namedArtifacts.map(({ artifact }) => artifact);

  const seeds = artifacts.filter((artifact) => artifact.kind === "seed");
  const hits = artifacts.filter((artifact) => artifact.kind === "hits");

  if (seeds.length === 0) throw new Error("Bun test owner produced no source seed artifact");

  if (hits.length === 0) throw new Error("Bun test owner produced no hit artifact");

  let workerAbortedUncaptured = 0;

  if (workerManifest) {
    const workerSeedIds = new Set(workerManifest.invocations.map((item) => item.ownerId));
    const completedCoverage: CoverageArtifact["coverage"][] = [];

    for (const invocation of workerManifest.invocations) {
      const ownerSeeds = seeds.filter((artifact) => artifact.ownerId === invocation.ownerId);
      const ownerHits = hits.filter((artifact) => artifact.ownerId === invocation.ownerId);

      if (ownerSeeds.length !== 1 || ownerSeeds[0]!.kind !== "seed") {
        throw new Error(
          `Project worker invocation has no unique source seed: ${invocation.ownerId}`,
        );
      }

      const seedFile = basename(invocation.seedArtifact);

      if (!entries.some((entry) => entry.isFile() && entry.name === seedFile)) {
        throw new Error(`Project worker seed receipt is missing: ${invocation.ownerId}`);
      }

      const seedPayload: unknown = JSON.parse(readFileSync(join(directory, seedFile), "utf8"));

      if (
        !isRecord(seedPayload) ||
        seedPayload.kind !== "seed" ||
        seedPayload.runId !== runId ||
        seedPayload.ownerId !== invocation.ownerId
      ) {
        throw new Error(
          `Project worker seed receipt does not match its invocation: ${invocation.ownerId}`,
        );
      }

      const aborted =
        invocation.preTerminationKillCount > 0 &&
        invocation.abortErrorObserved &&
        invocation.exitCode !== 0 &&
        invocation.exitCode !== 1;

      if ((!aborted && ownerHits.length !== 1) || (aborted && ownerHits.length > 1)) {
        throw new Error(
          `Project worker invocation has missing or duplicate hit results: ${invocation.ownerId}`,
        );
      }

      if (ownerHits.length === 0) {
        workerAbortedUncaptured++;
        continue;
      }

      const hitCoverage = ownerHits[0]!.coverage;

      if (!aborted) {
        const workerEntryPath = resolve(
          repoPath,
          "packages/tooling/src/project-worker.ts".replaceAll("/", sep),
        );
        const workerEntry = Object.entries(hitCoverage).find(
          ([path]) => resolve(path) === workerEntryPath,
        )?.[1];

        if (
          !workerEntry ||
          !Object.values(workerEntry.s).some((count) => count > 0) ||
          !Object.values(workerEntry.f).some((count) => count > 0)
        ) {
          throw new Error(
            `Project worker entry emitted no authored-source hits: ${invocation.ownerId}`,
          );
        }

        completedCoverage.push(hitCoverage);
      }
    }

    const workerArtifacts = [...seeds, ...hits].filter((artifact) =>
      artifact.ownerId.startsWith(workerOwnerPrefix),
    );

    if (workerArtifacts.some((artifact) => !workerSeedIds.has(artifact.ownerId))) {
      throw new Error("Project worker output contains an orphan owner artifact");
    }

    const requiredPackages = captureContext
      ? (["tooling", "compiler", "hosting", "elysia"] as const)
      : (["tooling", "compiler", "hosting"] as const);

    for (const packageName of requiredPackages) {
      const packageHit = completedCoverage.some((coverage) =>
        Object.entries(coverage).some(([path, file]) => {
          if (!path.replaceAll("\\", "/").includes(`/packages/${packageName}/src/`)) return false;

          return (
            Object.values(file.s).some((count) => count > 0) ||
            Object.values(file.f).some((count) => count > 0) ||
            Object.values(file.b).some((counts) => counts.some((count) => count > 0))
          );
        }),
      );

      if (!packageHit) {
        throw new Error(
          `Project worker hit artifacts did not execute an authored ${packageName} source`,
        );
      }
    }

    if (captureContext) {
      for (const source of [
        "packages/elysia/src/app-analysis.ts",
        "packages/elysia/src/effect-analysis.ts",
      ]) {
        if (!completedCoverage.some((coverage) => sourceHasHits(coverage, source))) {
          throw new Error(`Elysia project-worker hit is missing: ${source}`);
        }
      }

      if (captureContext.elysiaTestPaths.includes("tests/compiler/imported-api.test.ts")) {
        const parentHit = hits.find((artifact) => artifact.ownerId === ownerId);

        if (
          !parentHit ||
          !sourceHasHits(parentHit.coverage, "packages/elysia/src/client.ts") ||
          !sourceHasHits(parentHit.coverage, "packages/elysia/src/http-adapter.ts")
        ) {
          throw new Error("Imported browser shell produced no parent-process Elysia adapter hits");
        }
      }
    }

    if (workerMode) {
      const parentHits = hits.find((artifact) => artifact.ownerId === ownerId);

      if (!parentHits || !sourceHasHits(parentHits.coverage, workerPreloadSource)) {
        throw new Error("Bun test process did not execute its authored worker coverage preload");
      }

      if (completedCoverage.some((coverage) => !sourceHasHits(coverage, workerPreloadSource))) {
        throw new Error("Completed project worker omitted its authored worker coverage preload");
      }
    }
  }

  return {
    seeds,
    hits,
    namedArtifacts,
    ...(workerManifest ? { workerManifest } : {}),
    workerAbortedUncaptured,
  };
}

function readCurrentRunArtifacts(
  directory: string,
  runId: string,
  workerMode: boolean,
  population?: CoveragePopulation,
  captureContext?: WorkerCaptureContext,
): RunArtifacts {
  const artifacts = readRunResultArtifacts(
    directory,
    runId,
    workerMode,
    population,
    captureContext,
  );
  const driverProfile = coverageOwnerProfile("driver");

  if (driverProfile) {
    const driverSeeds = artifacts.seeds.filter((artifact) => artifact.ownerId === driverOwnerId);
    const driverHits = artifacts.hits.filter((artifact) => artifact.ownerId === driverOwnerId);

    if (
      driverSeeds.length !== 1 ||
      driverHits.length !== 1 ||
      !supportArtifactSourcesMatch(driverSeeds[0]!, driverProfile.sources) ||
      !supportArtifactSourcesMatch(driverHits[0]!, driverProfile.sources)
    ) {
      throw new Error("Coverage owner driver support artifacts are missing or duplicated");
    }
  }

  return artifacts;
}

function validateRunResultsBeforeSnapshot(
  directory: string,
  runId: string,
  workerMode: boolean,
  installedCliMode: boolean,
  configuredPluginMode: boolean,
  creatorCliMode: boolean,
  population?: CoveragePopulation,
  captureContext?: WorkerCaptureContext,
  creatorPreparedSources?: readonly PreparedCoverageSource[],
  configuredPluginPreparedSources?: readonly PreparedCoverageSource[],
): void {
  const artifacts = readRunResultArtifacts(
    directory,
    runId,
    workerMode,
    population,
    captureContext,
  );
  const driverProfile = coverageOwnerProfile("driver");

  if (driverProfile) {
    const driverSeeds = artifacts.seeds.filter((artifact) => artifact.ownerId === driverOwnerId);
    const driverHits = artifacts.hits.filter((artifact) => artifact.ownerId === driverOwnerId);

    if (
      driverSeeds.length !== 1 ||
      driverHits.length !== 0 ||
      !supportArtifactSourcesMatch(driverSeeds[0]!, driverProfile.sources)
    ) {
      throw new Error("Coverage owner driver support artifacts are missing or duplicated");
    }
  }

  if (!workerMode) assertBootstrapCapture(artifacts.hits);

  if (configuredPluginMode) {
    assertConfiguredPluginBuildCapture(
      artifacts,
      runId,
      configuredPluginPreparedSources ?? [],
      installedCliMode,
    );
  } else if (installedCliMode) {
    assertInstalledCliCapture(artifacts, runId);
  }

  if (creatorCliMode) {
    assertCreatorCliCapture(artifacts.seeds, artifacts.hits, creatorPreparedSources ?? []);
  }
}

function currentRunPopulation(directory: string, runId: string): CoveragePopulation | undefined {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".json") || !entry.name.startsWith(`${runId}-`)) {
      continue;
    }

    let value: unknown;

    try {
      value = JSON.parse(readFileSync(join(directory, entry.name), "utf8"));
    } catch {
      continue;
    }

    if (
      isRecord(value) &&
      value.kind === "seed" &&
      value.ownerId === ownerId &&
      value.runId === runId &&
      isRecord(value.population) &&
      value.population.schema === 1 &&
      typeof value.population.fingerprint === "string" &&
      Array.isArray(value.population.files)
    ) {
      return value.population as unknown as CoveragePopulation;
    }
  }

  return undefined;
}

function assertDriverSupportCapture(hits: readonly CoverageArtifact[]): void {
  const profile = coverageOwnerProfile("driver");

  if (!profile) return;

  const artifacts = hits.filter((artifact) => artifact.ownerId === profile.ownerId);

  if (artifacts.length !== 1) {
    throw new Error("Coverage owner driver support hits are missing or duplicated");
  }

  const artifact = artifacts[0]!;

  if (!supportArtifactSourcesMatch(artifact, profile.sources)) {
    throw new Error("Coverage owner driver support hit has an incomplete source allowlist");
  }

  for (const source of profile.requiredHitSources) {
    const authoredPath = resolve(repoPath, source.replaceAll("/", sep));
    const coverage = Object.values(artifact.coverage).find(
      (item) => resolve(item.path) === authoredPath,
    );

    if (!hasCoverageHits(coverage!)) {
      throw new Error(`Coverage owner driver support hit is missing: ${source}`);
    }
  }
}

type NativeWorkerCoverageSelection = NonNullable<
  ReturnType<typeof classifyProjectWorkerOwnerSelection>
>;

function requireIsolatedNativeWorkerCheckout(selection: NativeWorkerCoverageSelection): void {
  const selected = process.env.HESPERIA_NATIVE_WORKER_COVERAGE_ROOT;
  const temp = process.env.RUNNER_TEMP;
  const ordinary = process.env.GITHUB_WORKSPACE;

  if (process.env.GITHUB_ACTIONS !== "true" || !selected || !temp || !ordinary) {
    throw new Error("Native worker coverage requires a selected isolated hosted checkout");
  }

  const canonicalRoot = realpathSync(repoPath);
  const tempRelative = relative(realpathSync(temp), canonicalRoot);
  const ordinaryRoot = realpathSync(ordinary);
  const ordinaryRelative = relative(ordinaryRoot, canonicalRoot);
  const workspaceRelative = relative(canonicalRoot, ordinaryRoot);

  if (
    canonicalPath(canonicalRoot) !== canonicalPath(repoPath) ||
    canonicalPath(realpathSync(selected)) !== canonicalPath(canonicalRoot) ||
    !tempRelative ||
    isAbsolute(tempRelative) ||
    tempRelative === ".." ||
    tempRelative.startsWith(`..${sep}`) ||
    (!isAbsolute(ordinaryRelative) &&
      ordinaryRelative !== ".." &&
      !ordinaryRelative.startsWith(`..${sep}`)) ||
    (!isAbsolute(workspaceRelative) &&
      workspaceRelative !== ".." &&
      !workspaceRelative.startsWith(`..${sep}`))
  ) {
    throw new Error(
      "Native worker coverage checkout must be physically isolated under RUNNER_TEMP",
    );
  }

  const receipt: unknown = JSON.parse(
    readFileSync(join(canonicalRoot, ".hesperia/native-worker-checkout.json"), "utf8"),
  );
  const revision = process.env.HESPERIA_CI_COVERAGE_REVISION;

  if (
    !isRecord(receipt) ||
    !revision ||
    !/^[0-9a-f]{40}$/u.test(revision) ||
    receipt.revision !== revision ||
    receipt.ordinary !== ordinaryRoot ||
    receipt.stage !== canonicalRoot ||
    receipt.selection !== selection
  ) {
    throw new Error(
      "Native worker coverage checkout does not match the selected workflow revision and owner",
    );
  }
}

function snapshotNativeStage(path: string): Record<string, string> {
  const files: Record<string, string> = Object.create(null);

  const visit = (entryPath: string, key: string): void => {
    if (canonicalPath(realpathSync(entryPath)) !== canonicalPath(entryPath)) {
      throw new Error(`Native worker coverage stage contains a redirected path: ${entryPath}`);
    }

    const stat = statSync(entryPath);

    if (stat.isDirectory()) {
      for (const name of readdirSync(entryPath).sort())
        visit(join(entryPath, name), key + "/" + name);
    } else if (stat.isFile()) {
      files[key] = createHash("sha256").update(readFileSync(entryPath)).digest("hex");
    } else {
      throw new Error(`Native worker coverage stage contains a non-file entry: ${entryPath}`);
    }
  };

  visit(path, "");

  return files;
}

async function runNativeWorkerCoverage(options: {
  readonly selection: NativeWorkerCoverageSelection;
  readonly buildDirectory: string;
  readonly bootstrapDirectory: string;
  readonly outputDirectory: string;
  readonly runId: string;
  readonly population: CoveragePopulation;
  readonly outputs: readonly WorkerCoverageOutput[];
  readonly argv: string[];
  readonly environment: Record<string, string | undefined>;
}): Promise<number> {
  const { selection, buildDirectory, bootstrapDirectory, argv, environment } = options;

  requireIsolatedNativeWorkerCheckout(selection);
  const adoption = join(buildDirectory, "native-adoption");
  const lock = resolve(repoPath, ".hesperia/coverage/native-worker-stage.lock");
  const lockRoot = dirname(lock);

  if (canonicalPath(realpathSync(lockRoot)) !== canonicalPath(lockRoot)) {
    throw new Error("Native worker coverage lock root must be physically inside its checkout");
  }

  mkdirSync(adoption);

  const packages =
    selection === "elysia"
      ? elysiaWorkerCoveragePackages
      : (["tooling", "compiler", "hosting"] as const);
  const mutable = new Set(
    options.outputs.flatMap(({ originalPath }) => [
      canonicalPath(originalPath),
      canonicalPath(`${originalPath}.map`),
    ]),
  );
  const files = packages.map((name) => {
    const packageRoot = resolve(repoPath, "packages", name);
    const graphRoot = join(buildDirectory, "packages", name);
    const canonical = join(packageRoot, "dist");
    const staged = join(graphRoot, "dist");
    const prepared = join(adoption, name);
    const stock = snapshotNativeStage(canonical);
    const graph = snapshotNativeStage(staged);
    const manifest = snapshotNativeStage(join(packageRoot, "package.json"));

    if (
      JSON.stringify(manifest) !==
        JSON.stringify(snapshotNativeStage(join(graphRoot, "package.json"))) ||
      JSON.stringify(Object.keys(stock)) !== JSON.stringify(Object.keys(graph)) ||
      Object.keys(stock).some(
        (key) => stock[key] !== graph[key] && !mutable.has(canonicalPath(join(canonical, key))),
      )
    ) {
      throw new Error(
        `Native worker coverage detected inventory or retained-file drift for ${name}`,
      );
    }

    cpSync(staged, prepared, { recursive: true, force: false, errorOnExist: true });

    if (JSON.stringify(snapshotNativeStage(prepared)) !== JSON.stringify(graph)) {
      throw new Error(`Native worker coverage could not copy the exact ${name} profile graph`);
    }

    if (name === "tooling") {
      for (const file of ["project-worker.js", "project-worker.js.map"]) {
        copyFileSync(join(bootstrapDirectory, "native-worker-entry", file), join(prepared, file));
      }
    }

    return { canonical, prepared, stock, graph, manifest, staged: snapshotNativeStage(prepared) };
  });
  const canonicalConfig = resolve(repoPath, "bunfig.toml");
  const preparedConfig = join(adoption, "bunfig.toml");

  copyFileSync(join(bootstrapDirectory, "native-worker-bunfig.toml"), preparedConfig);

  const config = {
    canonical: canonicalConfig,
    prepared: preparedConfig,
    stock: snapshotNativeStage(canonicalConfig),
    staged: snapshotNativeStage(preparedConfig),
  };
  const actions = [...files, config];
  const changes: ((typeof actions)[number] & { backup: string; activated: boolean })[] = [];
  let contained = true;
  let outcome: { readonly result: number } | { readonly error: unknown };

  writeFileSync(lock, JSON.stringify({ runId: options.runId, pid: process.pid, adoption }), {
    flag: "wx",
  });

  try {
    writeFileSync(
      join(adoption, "launch.json"),
      JSON.stringify({
        runId: options.runId,
        selection,
        cwd: repoPath,
        argv,
        environmentSha256: createHash("sha256")
          .update(
            JSON.stringify(
              Object.entries(environment).sort(([left], [right]) => left.localeCompare(right)),
            ),
          )
          .digest("hex"),
        streams: ["inherit", "pipe", "pipe"],
        packages: files,
        config,
      }),
      { flag: "wx" },
    );

    for (const [index, action] of actions.entries()) {
      if (JSON.stringify(snapshotNativeStage(action.canonical)) !== JSON.stringify(action.stock)) {
        throw new Error(`Native worker coverage stock input changed: ${action.canonical}`);
      }

      const change = { ...action, backup: join(adoption, `stock-${index}`), activated: false };

      renameSync(change.canonical, change.backup);
      changes.push(change);
      renameSync(change.prepared, change.canonical);
      change.activated = true;

      if (JSON.stringify(snapshotNativeStage(change.canonical)) !== JSON.stringify(change.staged)) {
        throw new Error(`Native worker coverage adopted stage did not match: ${change.canonical}`);
      }
    }

    const child = Bun.spawn(argv, {
      cwd: repoPath,
      env: environment,
      stdin: "inherit",
      stdout: "pipe",
      stderr: "pipe",
    });

    contained = false;

    const [exit, stdout, stderr] = await Promise.allSettled([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);

    if (stdout.status === "fulfilled" && stdout.value) process.stdout.write(stdout.value);
    if (stderr.status === "fulfilled" && stderr.value) process.stderr.write(stderr.value);

    writeFileSync(
      join(adoption, "terminal.json"),
      JSON.stringify({
        runId: options.runId,
        pid: child.pid,
        exit: exit.status === "fulfilled" ? exit.value : String(exit.reason),
        signal: child.signalCode,
        stdout:
          stdout.status === "fulfilled"
            ? createHash("sha256").update(stdout.value).digest("hex")
            : String(stdout.reason),
        stderr:
          stderr.status === "fulfilled"
            ? createHash("sha256").update(stderr.value).digest("hex")
            : String(stderr.reason),
      }),
      { flag: "wx" },
    );

    const manifest = validateWorkerManifest(
      JSON.parse(readFileSync(join(options.outputDirectory, "worker-invocations.json"), "utf8")),
      options.runId,
      options.population,
      selection === "elysia",
    );

    if (
      exit.status !== "fulfilled" ||
      manifest.invocations.some(
        (record) => record.parentPid !== child.pid || !record.terminationObserved,
      ) ||
      manifest.supportInvocations?.some(
        (record) => record.parentPid !== child.pid || !record.terminationObserved,
      ) ||
      manifest.productionProtocolFixtures.some(
        (record) => record.parentPid !== child.pid || !record.terminationObserved,
      )
    ) {
      throw new Error(
        "Native worker coverage cannot establish retirement in its isolated checkout",
      );
    }

    contained = true;

    if (stdout.status !== "fulfilled" || stderr.status !== "fulfilled") {
      throw new Error("Native worker coverage did not complete its stdout and stderr joins");
    }

    const protocolPath = canonicalPath(resolve(repoPath, productionProtocolTestPath));
    const protocolSelected = argv
      .slice(3)
      .some((path) => canonicalPath(resolve(repoPath, path)) === protocolPath);
    const protocolFixtures = manifest.productionProtocolFixtures.length;
    const earlyExit = manifest.invocations.some((record) => record.expectedProductionExit === 23);

    if (
      (!protocolSelected && (protocolFixtures !== 0 || earlyExit)) ||
      (protocolSelected &&
        exit.value === 0 &&
        (protocolFixtures !== productionProtocolModes.length || !earlyExit))
    ) {
      throw new Error("Production protocol receipts do not match the selected coverage owner");
    }

    outcome = { result: exit.value };
  } catch (error) {
    outcome = { error };
  }

  if (contained) {
    const failures: unknown[] = [];

    for (const change of changes.reverse()) {
      try {
        if (change.activated) {
          if (
            JSON.stringify(snapshotNativeStage(change.canonical)) !== JSON.stringify(change.staged)
          ) {
            throw new Error(
              `Native worker coverage stage changed before restoration: ${change.canonical}`,
            );
          }

          renameSync(change.canonical, change.prepared);
        }

        renameSync(change.backup, change.canonical);

        if (
          JSON.stringify(snapshotNativeStage(change.canonical)) !== JSON.stringify(change.stock)
        ) {
          throw new Error(
            `Native worker coverage original input did not restore: ${change.canonical}`,
          );
        }
      } catch (error) {
        failures.push(error);
      }
    }

    if (failures.length) {
      throw new AggregateError(
        "error" in outcome ? [outcome.error, ...failures] : failures,
        "Native worker coverage restoration failed",
      );
    }

    unlinkSync(lock);

    writeFileSync(
      join(adoption, "restored.json"),
      JSON.stringify({ runId: options.runId, paths: changes.map((change) => change.canonical) }),
      { flag: "wx" },
    );
  }

  if ("error" in outcome) throw outcome.error;

  return outcome.result;
}

async function main(): Promise<void> {
  let runId: string | undefined;
  let outputDirectory: string | undefined;
  let bootstrapDirectory: string | undefined;
  let workerBuildDirectory: string | undefined;
  let creatorDirectoryCustody: CreatorDirectoryCustody | undefined;
  let creatorDirectoryInventory: CreatorDirectoryInventory | undefined;
  let workerGraph: Awaited<ReturnType<typeof buildCoverageWorkerGraph>> | undefined;
  let browserPageBuildDirectory: string | undefined;
  let browserPageGraph: Awaited<ReturnType<typeof buildCoverageWorkerGraph>> | undefined;
  let installedCliHelperSource: PreparedCoverageSource | undefined;
  let installedCliChildPreloadPath: string | undefined;
  let configuredPluginChildPreloadPath: string | undefined;
  let configuredPluginPreparedSources: PreparedCoverageSource[] | undefined;
  let configuredPluginCaptureValidatedBeforeSnapshot = false;
  let creatorParents: CreatorParents | undefined;
  let creatorWrapperInvocation: string | undefined;
  let creatorCliProfilePath: string | undefined;
  let creatorCliChildPreloadPath: string | undefined;
  let creatorPreparedSourcesForCapture: PreparedCoverageSource[] | undefined;
  let supportBound = false;
  let installedCliCaptureValidatedBeforeSnapshot = false;
  let creatorCliCaptureValidatedBeforeSnapshot = false;
  let preserveNativeBootstrap = false;

  try {
    const testPaths = testPathsFromArguments(Bun.argv.slice(2));
    const workerSelection = classifyProjectWorkerOwnerSelection(testPaths);
    const workerMode = workerSelection !== undefined;

    if (workerSelection) requireIsolatedNativeWorkerCheckout(workerSelection);

    const installedCliSelectionCount = testPaths.filter(
      (path) => path === installedCliCoverageTest,
    ).length;

    if (installedCliSelectionCount > 1) {
      throw new Error("Installed CLI coverage owner was selected more than once");
    }

    const installedCliMode = installedCliSelectionCount === 1;
    const configuredPluginSelectionCount = testPaths.filter(
      (path) => path === configuredPluginCoverageTest,
    ).length;

    if (configuredPluginSelectionCount > 1) {
      throw new Error("Configured plugin coverage owner was selected more than once");
    }

    const configuredPluginMode = configuredPluginSelectionCount === 1;
    const creatorCliSelectionCount = testPaths.filter(
      (path) => path === creatorCliCoverageTest,
    ).length;

    if (creatorCliSelectionCount > 1) {
      throw new Error("Creator CLI coverage owner was selected more than once");
    }

    const creatorCliMode = creatorCliSelectionCount === 1;
    const workerGraphMode = workerMode || installedCliMode || configuredPluginMode;
    const elysiaMode = workerSelection === "elysia";
    const elysiaTestPaths = testPaths.filter((path) =>
      (elysiaWorkerOwnerTestPaths as readonly string[]).includes(path),
    );
    const expectedSources = inventoryCoverageSources(repoPath);

    runId = randomUUID();
    outputDirectory = resolve(outputRoot, runId);

    mkdirSync(outputRoot, { recursive: true });

    mkdirSync(outputDirectory);

    if (readdirSync(outputDirectory).length !== 0) {
      throw new Error("New coverage run directory was not empty");
    }

    let workerPopulation: CoveragePopulation | undefined;
    let workerTemplatePath: string | undefined;
    let workerOutputMapPath: string | undefined;
    let workerPreloadBootstrapPath: string | undefined;

    if (workerGraphMode) {
      workerBuildDirectory = resolve(repoPath, ".hesperia/coverage/worker-builds", runId);
      workerGraph = await buildCoverageWorkerGraph({
        repoPath,
        directory: workerBuildDirectory,
        sources: expectedSources,
        ...(installedCliMode || configuredPluginMode
          ? {
              exposePreparedSourcePaths: [
                installedCliSource,
                ...(installedCliMode
                  ? installedCliSiblingModules.map(installedCliSiblingSource)
                  : []),
              ],
            }
          : {}),
        ...(workerMode || installedCliMode || configuredPluginMode
          ? {
              additionalSeededSources: [
                ...(workerMode ? [workerPreloadSource] : []),
                ...(installedCliMode || configuredPluginMode ? [installedCliChildSource] : []),
              ],
            }
          : {}),
        ...(workerMode
          ? { nativeWorkerDefaultProfile: true }
          : { stockProfileOwner: "installed-cli" as const }),
        ...(elysiaMode ? { packages: elysiaWorkerCoveragePackages } : {}),
      });
      workerPopulation = workerGraph.sourcePopulation;
      workerTemplatePath = join(workerBuildDirectory, "worker-seed-template.json");
      workerOutputMapPath = join(workerBuildDirectory, "worker-output-map.json");

      if (workerMode) {
        supportBound = bindCoverageOwnerRun({
          runId,
          outputDirectory,
          population: workerPopulation,
        });
        const preparedWorkerPreload = await prepareCoverageSource(workerPreloadSource, repoPath);

        assertPreparedSourceMatchesPopulation(
          preparedWorkerPreload,
          workerPopulation,
          workerGraph.canonicalSeedCoverage,
        );

        const workerBootstrap = createBootstrapPreload(
          runId,
          [preparedWorkerPreload],
          workerPreloadSource,
        );

        bootstrapDirectory = workerBootstrap.directory;
        workerPreloadBootstrapPath = workerBootstrap.preloadPath;

        const workerEntryPath = resolve(repoPath, "packages/tooling/dist/project-worker.js");
        const workerEntry = workerGraph.outputs.find(
          ({ originalPath }) => originalPath === workerEntryPath,
        );

        if (
          workerEntry?.compiledPath !==
          resolve(workerBuildDirectory, "packages/tooling/dist/project-worker.js")
        ) {
          throw new Error("Coverage graph omitted the exact default project worker entry");
        }

        const directEntryPrefix = Buffer.from(
          'if (!process.env.HESPERIA_COVERAGE_WORKER_OWNER_ID) throw new Error("Missing project worker coverage owner");\n' +
            `await import(${JSON.stringify(pathToFileURL(workerPreloadBootstrapPath).href)});\n`,
        );

        const nativeEntryDirectory = join(bootstrapDirectory, "native-worker-entry");

        mkdirSync(nativeEntryDirectory);

        // Keep the graph output intact so the preload and direct entry share the same authored maps.
        writeFileSync(
          join(nativeEntryDirectory, "project-worker.js"),
          Buffer.concat([directEntryPrefix, readFileSync(workerEntry.compiledPath)]),
          { flag: "wx" },
        );

        const entryMap = JSON.parse(readFileSync(`${workerEntry.compiledPath}.map`, "utf8")) as {
          readonly file?: string;
          readonly mappings?: string;
        };

        if (entryMap.file !== "project-worker.js" || typeof entryMap.mappings !== "string") {
          throw new Error("Native direct worker entry has no composed JavaScript map");
        }

        const prefixLines = directEntryPrefix.toString("utf8").split("\n").length - 1;

        writeFileSync(
          join(nativeEntryDirectory, "project-worker.js.map"),
          JSON.stringify({ ...entryMap, mappings: ";".repeat(prefixLines) + entryMap.mappings }),
          { flag: "wx" },
        );

        const parentBootstrapPath = join(bootstrapDirectory, "native-worker-test-owner.ts");
        const parentBootstrap = [
          workerPreloadBootstrapPath,
          resolve(repoPath, defaultBootstrapImport),
        ]
          .map((path) => `await import(${JSON.stringify(pathToFileURL(path).href)});\n`)
          .join("");

        writeFileSync(parentBootstrapPath, parentBootstrap, { flag: "wx" });

        const parentBootstrapSpecifier =
          "./" + relative(repoPath, parentBootstrapPath).split(sep).join("/");
        const config = readFileSync(resolve(repoPath, "bunfig.toml"), "utf8");
        const testHeader = /^\[test\](\r?\n)/u.exec(config)?.[0];

        if (!testHeader) throw new Error("Native worker coverage requires the stock test config");

        const stagedConfig =
          testHeader +
          `preload = [${JSON.stringify(parentBootstrapSpecifier)}]${testHeader.slice("[test]".length)}` +
          config.slice(testHeader.length);
        const options: unknown = Bun.TOML.parse(stagedConfig);

        if (!isRecord(options) || Object.hasOwn(options, "preload")) {
          throw new Error("Native worker coverage config may only initialize the test owner");
        }

        writeFileSync(join(bootstrapDirectory, "native-worker-bunfig.toml"), stagedConfig, {
          flag: "wx",
        });
      }
    }

    if (!workerMode && testPaths.some((testPath) => browserPageCoverageTests.has(testPath))) {
      browserPageBuildDirectory = resolve(
        repoPath,
        ".hesperia/coverage/browser-page-builds",
        runId,
      );
      browserPageGraph = await buildCoverageWorkerGraph({
        repoPath,
        directory: browserPageBuildDirectory,
        sources: expectedSources,
        packages: ["tooling", "compiler", "hosting", "hesperia"] as const,
        stockProfileOwner: "browser",
      });
      const browserPopulationSources = browserPageGraph.sourcePopulation.files
        .map((file) => file.source)
        .sort();
      const expectedPopulationSources = expectedSources
        .map((source) => relative(repoPath, source).split(sep).join("/"))
        .sort();

      if (
        JSON.stringify(browserPopulationSources) !== JSON.stringify(expectedPopulationSources) ||
        new Set(browserPopulationSources).size !== expectedPopulationSources.length
      ) {
        throw new Error(
          "Browser page worker graph does not preserve the complete source population",
        );
      }
    }

    let testPreloadPath = resolve(repoPath, "scripts/ci/coverage-preload.ts");

    if (!workerMode) {
      const prepared = await Promise.all(
        bootstrapSources.map((source) => prepareCoverageSource(source, repoPath)),
      );
      const bootstrap = createBootstrapPreload(runId, prepared);

      bootstrapDirectory = bootstrap.directory;
      testPreloadPath = bootstrap.preloadPath;
    }

    if (installedCliMode || configuredPluginMode) {
      installedCliHelperSource = await prepareCoverageSource(installedCliChildSource, repoPath);

      assertPreparedSourceMatchesPopulation(
        installedCliHelperSource,
        workerGraph!.sourcePopulation,
        workerGraph!.canonicalSeedCoverage,
      );

      if (!installedCliHelperSource.bootstrapHash) {
        throw new Error("CLI graph omitted its prepared child-helper runtime identity");
      }

      if (installedCliMode) {
        const childBootstrap = createBootstrapPreload(
          runId,
          [installedCliHelperSource],
          installedCliChildSource,
        );

        installedCliChildPreloadPath = childBootstrap.preloadPath;
      }

      if (configuredPluginMode) {
        const preparedCliSource = workerGraph!.preparedCoverageSources?.find(
          (prepared) =>
            canonicalPath(prepared.path) ===
            canonicalPath(resolve(repoPath, installedCliSource.replaceAll("/", sep))),
        );

        if (!preparedCliSource?.bootstrapHash) {
          throw new Error("Configured plugin graph omitted its prepared CLI runtime identity");
        }

        assertPreparedSourceMatchesPopulation(
          preparedCliSource,
          workerGraph!.sourcePopulation,
          workerGraph!.canonicalSeedCoverage,
        );

        const childBootstrap = createBootstrapPreload(
          runId,
          [installedCliHelperSource],
          installedCliChildSource,
          "configured-plugin-build",
        );

        configuredPluginChildPreloadPath = childBootstrap.preloadPath;
        configuredPluginPreparedSources = [preparedCliSource, installedCliHelperSource];
      }

      bootstrapDirectory ??= resolve(repoPath, ".hesperia/coverage/bootstrap-builds", runId);
    }

    if (creatorCliMode) {
      let creatorPopulation = workerGraph?.sourcePopulation;
      let creatorCanonicalSeedCoverage = workerGraph?.canonicalSeedCoverage;
      let creatorPreparedSources: PreparedCoverageSource[];
      let creatorHelperSource = installedCliHelperSource;

      if (creatorPopulation && creatorCanonicalSeedCoverage) {
        creatorPreparedSources = await Promise.all(
          creatorCliSources.map((source) => prepareCoverageSource(source, repoPath)),
        );
        creatorHelperSource ??= await prepareCoverageSource(installedCliChildSource, repoPath);
      } else {
        const seeded = await seedCoverageSources(expectedSources, repoPath);

        creatorPopulation = seeded.population;
        creatorCanonicalSeedCoverage = seeded.coverage;
        const preparedBySource = new Map(
          seeded.prepared.map((prepared) => [prepared.relativePath, prepared] as const),
        );

        creatorPreparedSources = creatorCliSources.map((source) => {
          const prepared = preparedBySource.get(source);

          if (!prepared) throw new Error(`Creator CLI seed preparation omitted ${source}`);

          return prepared;
        });
        creatorHelperSource = preparedBySource.get(installedCliChildSource);
      }

      if (!creatorPopulation || !creatorCanonicalSeedCoverage || !creatorHelperSource) {
        throw new Error("Creator CLI source preparation is incomplete");
      }

      const preparedCaptureSources = [creatorHelperSource, ...creatorPreparedSources];

      for (const prepared of preparedCaptureSources) {
        assertPreparedSourceMatchesPopulation(
          prepared,
          creatorPopulation,
          creatorCanonicalSeedCoverage,
        );

        if (!prepared.bootstrapHash) {
          throw new Error(
            `Creator CLI source has no prepared runtime identity: ${prepared.relativePath}`,
          );
        }
      }

      if (!creatorHelperSource.bootstrapHash) {
        throw new Error("Creator CLI graph omitted its prepared child-helper runtime identity");
      }

      creatorPreparedSourcesForCapture = preparedCaptureSources;
      const creatorGraphDirectory = resolve(repoPath, ".hesperia/coverage/creator-builds", runId);

      creatorDirectoryCustody = claimCreatorDirectory(creatorGraphDirectory);
      const creatorGraph = await buildCreatorCoverageGraph({
        repoPath,
        directory: creatorGraphDirectory,
      });

      creatorDirectoryInventory = inventoryCreatorDirectory(
        creatorDirectoryCustody,
        creatorDependencyLinks(creatorGraphDirectory),
      );
      const creatorGraphSources = creatorGraph.preparedSources;

      if (creatorGraphSources.length !== creatorCliSources.length - 1) {
        throw new Error("Creator compiled graph has an unexpected source inventory");
      }

      const graphSourcesSeen = new Set<string>();

      for (const prepared of creatorGraphSources) {
        const key = canonicalPath(prepared.path);
        const ordinary = creatorPreparedSources.find((item) => canonicalPath(item.path) === key);

        if (
          !ordinary ||
          graphSourcesSeen.has(key) ||
          !creatorCliSources
            .slice(1)
            .includes(prepared.relativePath as (typeof creatorCliSources)[number])
        ) {
          throw new Error("Creator compiled graph has a foreign or duplicate source");
        }

        assertPreparedSourceMatchesPopulation(
          prepared,
          creatorPopulation,
          creatorCanonicalSeedCoverage,
        );

        if (
          prepared.relativePath !== ordinary.relativePath ||
          prepared.bootstrapHash !== ordinary.bootstrapHash ||
          preparedRuntimeSchema(prepared) !== preparedRuntimeSchema(ordinary) ||
          prepared.instrumentedCode !== ordinary.instrumentedCode ||
          JSON.stringify(prepared.seed) !== JSON.stringify(ordinary.seed) ||
          JSON.stringify(prepared.ownerFile) !== JSON.stringify(ordinary.ownerFile)
        ) {
          throw new Error("Creator compiled graph differs from the ordinary source identity");
        }

        graphSourcesSeen.add(key);
      }

      const creatorBootstrap = createBootstrapPreload(
        runId,
        preparedCaptureSources,
        installedCliChildSource,
        "creator-cli",
        { directory: creatorGraphDirectory, outputs: creatorGraph.outputs },
      );

      creatorCliChildPreloadPath = creatorBootstrap.preloadPath;
      creatorCliProfilePath = join(creatorBootstrap.directory, "creator-cli-profile.json");
      mkdirSync(join(creatorBootstrap.directory, "creator-parents"));

      writeFileSync(
        creatorCliProfilePath,
        JSON.stringify({
          format: "hesperia-creator-cli-profile",
          version: 1,
          runId,
          ownerId,
          populationFingerprint: creatorPopulation.fingerprint,
          outputDirectory,
          sourcePopulation: creatorPopulation,
          childPreloadPath: creatorCliChildPreloadPath,
          sources: preparedCaptureSources.map((prepared) => ({
            source: prepared.relativePath,
            path: prepared.path,
            runtimeHash: prepared.bootstrapHash,
            runtimeSchema: preparedRuntimeSchema(prepared),
            seed: prepared.seed,
          })),
        }),
        { flag: "wx" },
      );

      bootstrapDirectory ??= resolve(repoPath, ".hesperia/coverage/bootstrap-builds", runId);
    }

    const childEnvironment: Record<string, string | undefined> = {
      ...process.env,
      HESPERIA_COVERAGE_RUN_ID: runId,
      HESPERIA_COVERAGE_OUTPUT_DIR: outputDirectory,
      HESPERIA_COVERAGE_CONTEXT: "coverage-runner",
      HESPERIA_COVERAGE_OWNER_ID: ownerId,
    };

    delete childEnvironment.BUN_OPTIONS;
    delete childEnvironment.NODE_OPTIONS;
    delete childEnvironment.HESPERIA_COVERAGE_OWNER_LAUNCHED;
    delete childEnvironment.HESPERIA_COVERAGE_BROWSER_PAGE_TEMPLATE;
    delete childEnvironment.HESPERIA_COVERAGE_BROWSER_PAGE_OUTPUT_MAP;
    delete childEnvironment.HESPERIA_COVERAGE_BROWSER_PAGE_BUILD_DIRECTORY;
    delete childEnvironment.HESPERIA_COVERAGE_BROWSER_PAGE_POPULATION;
    delete childEnvironment.HESPERIA_COVERAGE_WORKER_CAPTURE;
    delete childEnvironment.HESPERIA_COVERAGE_WORKER_TEMPLATE;
    delete childEnvironment.HESPERIA_COVERAGE_WORKER_OUTPUT_MAP;

    for (const key of Object.keys(childEnvironment)) {
      if (
        key.startsWith("HESPERIA_COVERAGE_INSTALLED_CLI_") ||
        key.startsWith("HESPERIA_COVERAGE_CONFIGURED_PLUGIN_") ||
        key.startsWith("HESPERIA_COVERAGE_CREATOR_CLI_") ||
        key.startsWith("HESPERIA_CONFIGURED_PLUGIN_BUILD_") ||
        key.startsWith("HESPERIA_CLI_CAPTURE_") ||
        key.startsWith("HESPERIA_CREATOR_CLI_CAPTURE_")
      ) {
        delete childEnvironment[key];
      }
    }

    if (workerMode) {
      for (const key of Object.keys(childEnvironment)) {
        if (
          ["BUN_OPTIONS", "NODE_OPTIONS", "HESPERIA_COVERAGE_WORKER_OWNER_ID"].includes(
            key.toUpperCase(),
          )
        ) {
          delete childEnvironment[key];
        }
      }

      childEnvironment.HESPERIA_COVERAGE_WORKER_CAPTURE = "1";
      childEnvironment.HESPERIA_COVERAGE_WORKER_TEMPLATE = workerTemplatePath!;
      childEnvironment.HESPERIA_COVERAGE_WORKER_OUTPUT_MAP = workerOutputMapPath!;
    }

    if (installedCliMode) {
      if (!installedCliHelperSource?.bootstrapHash || !installedCliChildPreloadPath) {
        throw new Error("Installed CLI child-helper bootstrap is incomplete");
      }

      const preparedCliSource = workerGraph!.preparedCoverageSources?.find(
        (prepared) =>
          canonicalPath(prepared.path) ===
          canonicalPath(resolve(repoPath, installedCliSource.replaceAll("/", sep))),
      );

      if (!preparedCliSource?.bootstrapHash) {
        throw new Error("Installed CLI graph omitted its fresh prepared runtime identity");
      }

      childEnvironment.HESPERIA_COVERAGE_WORKER_TEMPLATE = workerTemplatePath!;
      childEnvironment.HESPERIA_COVERAGE_WORKER_OUTPUT_MAP = workerOutputMapPath!;
      const siblings = Object.fromEntries(
        installedCliSiblingModules.map((module) => {
          const path = canonicalPath(resolve(repoPath, installedCliSiblingSource(module)));
          const prepared = workerGraph!.preparedCoverageSources?.find(
            (source) => canonicalPath(source.path) === path,
          );

          if (!prepared?.bootstrapHash)
            throw new Error("Installed CLI graph omitted sibling runtime identity: " + module);

          return [
            module,
            { hash: prepared.bootstrapHash, schema: preparedRuntimeSchema(prepared) },
          ];
        }),
      );

      childEnvironment.HESPERIA_COVERAGE_INSTALLED_CLI_RUNTIME = JSON.stringify({
        hash: preparedCliSource.bootstrapHash,
        siblings,
        schema: preparedRuntimeSchema(preparedCliSource),
        helperHash: installedCliHelperSource.bootstrapHash,
        helperSchema: preparedRuntimeSchema(installedCliHelperSource),
        childPreloadPath: installedCliChildPreloadPath,
      });
      childEnvironment.HESPERIA_CLI_CAPTURE_ADAPTER = resolve(
        repoPath,
        "scripts/ci/coverage-installed-cli.ts",
      );
    }

    if (configuredPluginMode) {
      if (!configuredPluginChildPreloadPath || !configuredPluginPreparedSources) {
        throw new Error("Configured plugin build child capture profile is incomplete");
      }

      childEnvironment.HESPERIA_COVERAGE_WORKER_TEMPLATE = workerTemplatePath!;
      childEnvironment.HESPERIA_COVERAGE_WORKER_OUTPUT_MAP = workerOutputMapPath!;
      childEnvironment.HESPERIA_COVERAGE_CONFIGURED_PLUGIN_RUNTIME = JSON.stringify({
        hash: configuredPluginPreparedSources[0]!.bootstrapHash,
        schema: preparedRuntimeSchema(configuredPluginPreparedSources[0]!),
        helperHash: configuredPluginPreparedSources[1]!.bootstrapHash,
        helperSchema: preparedRuntimeSchema(configuredPluginPreparedSources[1]!),
        childPreloadPath: configuredPluginChildPreloadPath,
      });
      childEnvironment.HESPERIA_CONFIGURED_PLUGIN_BUILD_ADAPTER = resolve(
        repoPath,
        "scripts/ci/coverage-installed-cli.ts",
      );
    }

    if (creatorCliMode) {
      if (!creatorCliProfilePath || !creatorCliChildPreloadPath) {
        throw new Error("Creator CLI child capture profile is incomplete");
      }

      childEnvironment.HESPERIA_CREATOR_CLI_CAPTURE_ADAPTER = resolve(
        repoPath,
        "scripts/ci/coverage-installed-cli.ts",
      );
      childEnvironment.HESPERIA_COVERAGE_CREATOR_CLI_PROFILE = creatorCliProfilePath;
    }

    if (browserPageGraph) {
      childEnvironment.HESPERIA_COVERAGE_BROWSER_PAGE_TEMPLATE = join(
        browserPageBuildDirectory!,
        "worker-seed-template.json",
      );
      childEnvironment.HESPERIA_COVERAGE_BROWSER_PAGE_OUTPUT_MAP = join(
        browserPageBuildDirectory!,
        "worker-output-map.json",
      );
      childEnvironment.HESPERIA_COVERAGE_BROWSER_PAGE_BUILD_DIRECTORY = browserPageBuildDirectory!;
      childEnvironment.HESPERIA_COVERAGE_BROWSER_PAGE_POPULATION =
        browserPageGraph.sourcePopulation.fingerprint;
    }

    let exitCode = 1;

    try {
      if (workerSelection) {
        if (!workerBuildDirectory || !bootstrapDirectory || !workerGraph || !workerPopulation) {
          throw new Error("Native worker coverage stage has no complete graph or test config");
        }

        preserveNativeBootstrap = true;

        exitCode = await runNativeWorkerCoverage({
          selection: workerSelection,
          argv: [process.execPath, "test", "--timeout=45000", ...testPaths],
          environment: childEnvironment,
          buildDirectory: workerBuildDirectory,
          bootstrapDirectory,
          outputDirectory,
          runId,
          outputs: workerGraph.outputs,
          population: workerPopulation,
        });

        preserveNativeBootstrap = false;
      } else {
        const child = Bun.spawn(
          [process.execPath, "test", "--preload", testPreloadPath, "--timeout=45000", ...testPaths],
          {
            cwd: repoPath,
            env: childEnvironment,
            stdin: "inherit",
            stdout: "inherit",
            stderr: "inherit",
          },
        );

        exitCode = await child.exited;

        if (exitCode === 0 && creatorCliMode && creatorCliProfilePath) {
          creatorParents = readCreatorParents(creatorCliProfilePath, child.pid);
        }
      }
    } finally {
      if (bootstrapDirectory && !preserveNativeBootstrap) {
        const directory = bootstrapDirectory;

        bootstrapDirectory = undefined;

        rmSync(directory, { recursive: true, force: true });
      }
    }

    const sourcePopulation = workerPopulation ?? currentRunPopulation(outputDirectory, runId);

    if (sourcePopulation) {
      if (!supportBound) {
        supportBound = bindCoverageOwnerRun({
          runId,
          outputDirectory,
          population: sourcePopulation,
        });
      }
    }

    if (exitCode !== 0) {
      if (sourcePopulation && supportBound) {
        try {
          snapshotCoverageOwnerHits();
        } catch {}
      }

      throw new Error(`Bun test owner failed with exit code ${exitCode}`);
    }

    const captureContext = elysiaMode
      ? {
          directory: join(workerBuildDirectory!, "captures"),
          outputs: workerGraph!.outputs,
          sourceOutputs: workerGraph!.sourceOutputs,
          elysiaTestPaths,
        }
      : undefined;

    if (sourcePopulation && supportBound) {
      validateRunResultsBeforeSnapshot(
        outputDirectory,
        runId,
        workerMode,
        installedCliMode,
        configuredPluginMode,
        creatorCliMode,
        workerPopulation,
        captureContext,
        creatorPreparedSourcesForCapture,
        configuredPluginPreparedSources,
      );

      installedCliCaptureValidatedBeforeSnapshot = installedCliMode;
      configuredPluginCaptureValidatedBeforeSnapshot = configuredPluginMode;
      creatorCliCaptureValidatedBeforeSnapshot = creatorCliMode;

      snapshotCoverageOwnerHits();
    }

    const artifacts = readCurrentRunArtifacts(
      outputDirectory,
      runId,
      workerMode,
      workerPopulation,
      captureContext,
    );

    if (configuredPluginMode && !configuredPluginCaptureValidatedBeforeSnapshot) {
      assertConfiguredPluginBuildCapture(
        artifacts,
        runId,
        configuredPluginPreparedSources ?? [],
        installedCliMode,
      );
    } else if (installedCliMode && !installedCliCaptureValidatedBeforeSnapshot) {
      assertInstalledCliCapture(artifacts, runId);
    }

    if (creatorCliMode) {
      if (!creatorParents) throw new Error("Creator CLI coverage omitted its parent receipts");

      const creatorEntry = canonicalPath(resolve(repoPath, creatorCliSources[0]));
      const fragmentPrefix = `${runId}-${ownerId}-creator-cli-`;
      const childHits = artifacts.namedArtifacts
        .filter(
          ({ name, artifact }) =>
            name.startsWith(fragmentPrefix) ||
            (artifact.kind === "hits" &&
              artifact.ownerId === ownerId &&
              Object.keys(artifact.coverage).some((path) => canonicalPath(path) === creatorEntry)),
        )
        .map(({ name, artifact, creatorDigest }) => {
          if (!creatorDigest || artifact.kind !== "hits" || artifact.ownerId !== ownerId) {
            throw new Error("Creator CLI receipt is not bound to an ordinary hit");
          }

          return {
            name,
            sha256: creatorDigest,
            admitted: Object.keys(artifact.coverage).length === creatorCliSources.length + 1,
          };
        });

      creatorWrapperInvocation = assertCreatorCallOwners(
        runId,
        creatorParents,
        childHits,
        process.platform === "win32",
      );
    }

    if (creatorCliMode && !creatorCliCaptureValidatedBeforeSnapshot) {
      assertCreatorCliCapture(
        artifacts.seeds,
        artifacts.hits,
        creatorPreparedSourcesForCapture ?? [],
      );
    }

    assertDriverSupportCapture(artifacts.hits);

    const merged = await mergeCoverageArtifacts({
      repoPath,
      expectedSources,
      seeds: artifacts.seeds,
      fragments: artifacts.hits,
    });

    if (merged.files().length !== expectedSources.length) {
      throw new Error("Coverage merge did not preserve the full authored-source inventory");
    }

    if (!workerMode) assertBootstrapCapture(artifacts.hits);

    if (creatorDirectoryCustody) {
      const custody = creatorDirectoryCustody;

      creatorDirectoryCustody = undefined;
      retireCreatorDirectory(custody, creatorDirectoryInventory);
    }

    const lcovPath = join(outputDirectory, "lcov.info");

    writeLcovReport(merged, lcovPath);

    console.log(
      JSON.stringify({
        status: "completed",
        runId,
        ownerId,
        outputDirectory,
        lcovPath,
        seedArtifacts: artifacts.seeds.length,
        hitArtifacts: artifacts.hits.length,
        mergedSources: merged.files().length,
        ...(creatorWrapperInvocation ? { creatorWrapperInvocation } : {}),
        ...(artifacts.workerManifest
          ? {
              workerInvocations: artifacts.workerManifest.invocations.length,
              workerAbortedUncaptured: artifacts.workerAbortedUncaptured,
            }
          : {}),
      }),
    );
  } catch (error) {
    if (bootstrapDirectory && !preserveNativeBootstrap) {
      try {
        rmSync(bootstrapDirectory, { recursive: true, force: true });
      } catch {}
    }

    console.error(
      JSON.stringify({
        status: "failed",
        ...(runId === undefined ? {} : { runId }),
        ...(outputDirectory === undefined ? {} : { outputDirectory }),
        error: error instanceof Error ? error.message : String(error),
      }),
    );

    process.exitCode = 1;
  } finally {
    if (creatorDirectoryCustody) {
      const custody = creatorDirectoryCustody;

      creatorDirectoryCustody = undefined;

      try {
        retireCreatorDirectory(custody, creatorDirectoryInventory);
      } catch (error) {
        console.error(
          JSON.stringify({
            status: "creator-coverage-retirement-failed",
            error: error instanceof Error ? error.message : String(error),
          }),
        );
      }
    }
  }
}

if (import.meta.main) await main();
