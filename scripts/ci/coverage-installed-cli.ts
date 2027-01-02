import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { threadId } from "node:worker_threads";
import {
  createCoverageArtifact,
  writeCoverageFragment,
  type CoverageFile,
  type CoveragePopulation,
} from "./coverage-collector.ts";

interface CommandResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

interface InstalledCliAdapterInput {
  readonly cwd: string;
  readonly execPath: string;
  readonly args: readonly string[];
}

interface ConfiguredPluginBuildAdapterInput {
  readonly cwd: string;
  readonly execPath: string;
  readonly entryPath: string;
  readonly args: readonly string[];
}

export type CreatorCliSettlement =
  | "natural-130"
  | "natural-1"
  | "natural-other"
  | "signal-int"
  | "signal-other"
  | "rejected";

interface CreatorCliAdapterInput {
  readonly cwd: string;
  readonly execPath: string;
  readonly entryPath: string;
  readonly args: readonly string[];
  readonly preload?: string;
  readonly env: Record<string, string | undefined>;
  readonly stdin?: "inherit";
  readonly wrapperNonce?: string;
  readonly onCreatorCliSettled?: (settlement: CreatorCliSettlement) => void;
}

interface CreatorCaptureProfileSource {
  readonly source: string;
  readonly path: string;
  readonly runtimeHash: string;
  readonly runtimeSchema: string;
  readonly seed: CoverageFile;
}

interface CreatorCaptureProfile {
  readonly format: "hesperia-creator-cli-profile";
  readonly version: 1;
  readonly runId: string;
  readonly ownerId: string;
  readonly populationFingerprint: string;
  readonly outputDirectory: string;
  readonly sourcePopulation: CoveragePopulation;
  readonly childPreloadPath: string;
  readonly sources: readonly CreatorCaptureProfileSource[];
}

interface CreatorChildConfiguration {
  readonly format: "hesperia-creator-cli-invocation";
  readonly version: 1;
  readonly runId: string;
  readonly ownerId: string;
  readonly populationFingerprint: string;
  readonly outputDirectory: string;
  readonly profilePath: string;
  readonly receiptPath: string;
  readonly contextId: string;
  readonly invocationId: string;
  readonly parentPid: number;
  readonly expectedExecPath: string;
  readonly expectedCwd: string;
  readonly expectedEntryPath: string;
  readonly expectedEntryRealPath: string;
  readonly expectedArgs: readonly string[];
  readonly expectedCommand: "metadata" | "refused" | "admitted";
}

const creatorCaptureErrorStages = [
  "profile",
  "owner",
  "counter-store",
  "source-set",
  "source-maps",
  "source-hits",
  "artifact-create",
  "artifact-write",
] as const;

type CreatorCaptureErrorStage = (typeof creatorCaptureErrorStages)[number];

const creatorSourceSetReasons = ["unexpected", "missing", "duplicate", "identity"] as const;

type CreatorSourceSetReason = (typeof creatorSourceSetReasons)[number];

type CreatorCallbackExitVerdict =
  | "hook-unobserved"
  | "predicate-refused"
  | "write-succeeded"
  | "write-threw"
  | "unknown";

interface CreatorCallbackExit {
  readonly nonce: string;
  readonly installerPid: number;
  readonly verdict: CreatorCallbackExitVerdict;
}

interface CreatorChildReceipt {
  readonly callbackExit?: CreatorCallbackExit;
  readonly format: "hesperia-creator-cli-capture";
  readonly version: 1;
  readonly runId: string;
  readonly ownerId: string;
  readonly populationFingerprint: string;
  readonly contextId: string;
  readonly invocationId: string;
  readonly parentPid: number;
  readonly pid: number;
  readonly execPath: string;
  readonly cwd: string;
  readonly processArgv: readonly string[];
  readonly bunArgv: readonly string[];
  readonly naturalExitCode: number;
  readonly capturedSources: readonly string[];
  readonly captureErrors: readonly string[];
  readonly sourceSetReason?: CreatorSourceSetReason;
  readonly sourceSetIndex?: number;
  readonly hitArtifactPath?: string;
  readonly hitArtifactSha256?: string;
}

interface CreatorCaptureState {
  readonly configuration?: CreatorChildConfiguration;
  readonly errors: string[];
  readonly capturedSources: string[];
  profile?: CreatorCaptureProfile;
}

interface WorkerOutput {
  readonly originalPath: string;
  readonly compiledPath: string;
}

interface WorkerTemplate {
  readonly seedCoverage: Record<string, CoverageFile>;
  readonly sourcePopulation: CoveragePopulation;
}

interface InstalledCliSibling {
  readonly module: InstalledCliSiblingModule;
  readonly path: string;
  readonly realPath: string;
  readonly sha256: string;
  readonly graphPath: string;
  readonly graphSha256: string;
  readonly hash: string;
  readonly schema: string;
}

interface InstalledCliSiblingLoad {
  readonly module: InstalledCliSiblingModule;
  readonly path: string;
  readonly realPath: string;
  readonly sha256: string;
  readonly graphSha256: string;
}

interface ChildCaptureConfiguration {
  readonly mode: "installed-cli" | "configured-plugin-build";
  readonly runId: string;
  readonly ownerId: string;
  readonly populationFingerprint: string;
  readonly outputDirectory: string;
  readonly workerTemplatePath: string;
  readonly binRealPath: string;
  readonly binSha256: string;
  readonly entryPath: string;
  readonly entryRealPath: string;
  readonly entrySha256: string;
  readonly relativeImports: readonly string[];
  readonly siblings?: readonly InstalledCliSibling[];
  readonly graphEntryPath: string;
  readonly graphEntrySha256: string;
  readonly runtimeHash: string;
  readonly runtimeSchema: string;
  readonly helperRuntimeHash: string;
  readonly helperRuntimeSchema: string;
  readonly childPreloadPath: string;
  readonly contextId: string;
  readonly invocationId: string;
  readonly receiptPath: string;
  readonly parentPid: number;
  readonly expectedExecPath: string;
  readonly expectedCwd: string;
  readonly expectedArgs: readonly string[];
}

interface ChildCaptureReceipt {
  readonly format: "hesperia-installed-cli-capture" | "hesperia-configured-plugin-build-capture";
  readonly version: 1;
  readonly mode: "installed-cli" | "configured-plugin-build";
  readonly runId: string;
  readonly ownerId: string;
  readonly populationFingerprint: string;
  readonly contextId: string;
  readonly invocationId: string;
  readonly parentPid: number;
  readonly pid: number;
  readonly execPath: string;
  readonly cwd: string;
  readonly processArgv: readonly string[];
  readonly bunArgv: readonly string[];
  readonly naturalExitCode: number;
  readonly entryLoadCount: number;
  readonly substitutedEntryPath?: string;
  readonly substitutedEntryRealPath?: string;
  readonly entrySha256?: string;
  readonly graphEntryPath: string;
  readonly graphEntrySha256: string;
  readonly siblingLoads: readonly InstalledCliSiblingLoad[];
  readonly onResolveRequests: readonly {
    readonly importer: string;
    readonly specifier: string;
    readonly returnedUndefined: true;
  }[];
  readonly captureErrors: readonly string[];
  readonly hitArtifactPath?: string;
  readonly hitArtifactSha256?: string;
}

interface CaptureState {
  readonly configuration?: ChildCaptureConfiguration;
  readonly errors: string[];
  readonly siblingLoads: Map<InstalledCliSiblingModule, InstalledCliSiblingLoad>;
  readonly onResolveRequests: ChildCaptureReceipt["onResolveRequests"][number][];
  sourcePopulation?: CoveragePopulation;
  helperSeed?: CoverageFile;
  entryLoadCount: number;
  substitutedEntryPath?: string;
  substitutedEntryRealPath?: string;
  entrySha256?: string;
  hitArtifactPath?: string;
  hitArtifactSha256?: string;
}

const repoPath = resolve(import.meta.dir, "../..");
const cliSource = "packages/tooling/src/cli-main.ts";
const cliMainDist = "packages/tooling/dist/cli-main.js";
const cliBinDist = "packages/tooling/dist/cli.js";
const installedCliChildSource = "scripts/ci/coverage-installed-cli.ts";

export const installedCliSiblingModules = [
  "check",
  "eslint-check",
  "oxc-check",
  "project",
  "project-worker-client",
] as const;
type InstalledCliSiblingModule = (typeof installedCliSiblingModules)[number];

export function installedCliSiblingSource(module: InstalledCliSiblingModule): string {
  return "packages/tooling/src/" + module + ".ts";
}

const coverageVariable = "__hesperiaCoverage__";
const installedCliChildMarker = "HESPERIA_COVERAGE_INSTALLED_CLI_CHILD";
const installedCliChildConfig = "HESPERIA_COVERAGE_INSTALLED_CLI_CONFIG";
const parentInvocationLimit = 5;
let parentInvocationCount = 0;
const creatorCliChildMarker = "HESPERIA_COVERAGE_CREATOR_CLI_CHILD";
const creatorCliChildConfig = "HESPERIA_COVERAGE_CREATOR_CLI_CONFIG";
const creatorCliProfileEnvironment = "HESPERIA_COVERAGE_CREATOR_CLI_PROFILE";
const creatorCliSource = "packages/create-hesperia/src/cli.ts";
const creatorCliSources = [
  installedCliChildSource,
  creatorCliSource,
  "packages/create-hesperia/src/creator.ts",
  "packages/create-hesperia/src/templates/elysia.ts",
  "packages/create-hesperia/src/templates/frontend.ts",
] as const;

export const creatorCliCaptureCounts = {
  preflight: 12,
  admitted: 7,
} as const;
// ConPTY imports the adapter in its own process for just the cancellation command.
const creatorParentInvocationLimit =
  creatorCliCaptureCounts.preflight +
  creatorCliCaptureCounts.admitted -
  Number(process.platform === "win32");
let creatorParentInvocationCount = 0;
const configuredPluginBuildChildMarker = "HESPERIA_COVERAGE_CONFIGURED_PLUGIN_BUILD_CHILD";
const configuredPluginBuildChildConfig = "HESPERIA_COVERAGE_CONFIGURED_PLUGIN_BUILD_CONFIG";
const configuredPluginBuildRuntimeEnvironment = "HESPERIA_COVERAGE_CONFIGURED_PLUGIN_RUNTIME";
const configuredPluginBuildAdapterEnvironment = "HESPERIA_CONFIGURED_PLUGIN_BUILD_ADAPTER";
const configuredPluginBuildParentInvocationLimit = 2;
let configuredPluginBuildParentInvocationCount = 0;
let configuredPluginBuildCwd: string | undefined;

function canonicalPath(path: string): string {
  const absolute = resolve(path);

  return process.platform === "win32" ? absolute.toLowerCase() : absolute;
}

function isWithin(parent: string, candidate: string): boolean {
  const path = relative(resolve(parent), resolve(candidate));

  return path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

function sha256(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function bindCliMain(
  binPath: string,
): Pick<
  ChildCaptureConfiguration,
  "binRealPath" | "binSha256" | "entryPath" | "entryRealPath" | "entrySha256" | "relativeImports"
> {
  const bin = readFileSync(binPath);
  const normalBin = readFileSync(resolve(repoPath, cliBinDist));

  if (!bin.equals(normalBin))
    throw new Error("CLI executable differs from the current package dist entry");

  const binRealPath = realpathSync.native(binPath);
  const entryPath = Bun.resolveSync("#hesperia-cli-main", dirname(binPath));
  const entryRealPath = realpathSync.native(entryPath);

  if (canonicalPath(entryRealPath) !== canonicalPath(join(dirname(binRealPath), "cli-main.js")))
    throw new Error("CLI private main did not resolve to the executable's package");

  const main = readFileSync(entryPath);
  const normalMain = readFileSync(resolve(repoPath, cliMainDist));

  if (!main.equals(normalMain))
    throw new Error("CLI private main differs from the current package dist output");

  return {
    binRealPath,
    binSha256: sha256(bin),
    entryPath,
    entryRealPath,
    entrySha256: sha256(main),
    relativeImports: relativeCliImports(main),
  };
}

function scanCliImports(bytes: Buffer) {
  const source = bytes.toString("utf8").replace(/^#![^\r\n]*/u, "");

  return new Bun.Transpiler({ loader: "js" }).scanImports(source);
}

function relativeCliImports(bytes: Buffer): readonly string[] {
  return scanCliImports(bytes)
    .filter((item) => item.kind === "import-statement" && /^\.\.?\//u.test(item.path))
    .map((item) => item.path);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function bindInstalledCliSiblings(
  entryPath: string,
  entryRealPath: string,
  graphRoot: string,
  outputs: readonly WorkerOutput[],
  runtime: unknown,
): InstalledCliSibling[] {
  if (!isRecord(runtime) || Object.keys(runtime).length !== installedCliSiblingModules.length)
    throw new Error("Installed CLI sibling runtime identities are incomplete");

  const realGraphRoot = realpathSync.native(graphRoot);

  return installedCliSiblingModules.map((module) => {
    const identity = runtime[module];

    if (
      !isRecord(identity) ||
      typeof identity.hash !== "string" ||
      !/^[a-f0-9]{40}$/u.test(identity.hash) ||
      typeof identity.schema !== "string" ||
      !/^[a-f0-9]{40}$/u.test(identity.schema)
    )
      throw new Error("Invalid installed CLI runtime identity for " + module);

    const filename = module + ".js";
    const path = join(dirname(entryPath), filename);
    const realPath = realpathSync.native(path);
    const originalPath = resolve(repoPath, "packages/tooling/dist", filename);

    if (canonicalPath(realPath) !== canonicalPath(join(dirname(entryRealPath), filename)))
      throw new Error("Installed CLI sibling escaped the executable's package: " + module);

    const installed = readFileSync(path);

    if (!installed.equals(readFileSync(originalPath)))
      throw new Error("Installed CLI sibling differs from the current package: " + module);

    const matches = outputs.filter(
      (output) => canonicalPath(output.originalPath) === canonicalPath(originalPath),
    );

    if (matches.length !== 1)
      throw new Error("Installed CLI sibling has no unique worker output: " + module);

    const graphPath = realpathSync.native(matches[0]!.compiledPath);

    if (!isWithin(realGraphRoot, graphPath))
      throw new Error("Installed CLI sibling worker output escaped its graph: " + module);

    const graph = readFileSync(graphPath);

    if (JSON.stringify(scanCliImports(installed)) !== JSON.stringify(scanCliImports(graph)))
      throw new Error("Installed CLI sibling worker output changed its imports: " + module);

    return {
      module,
      path,
      realPath,
      sha256: sha256(installed),
      graphPath,
      graphSha256: sha256(graph),
      hash: identity.hash,
      schema: identity.schema,
    };
  });
}

function validateSiblingLoads(expected: readonly InstalledCliSibling[], loads: unknown): void {
  if (!Array.isArray(loads)) throw new Error("Installed CLI sibling load evidence is malformed");

  const seen = new Set<InstalledCliSiblingModule>();

  for (const load of loads as unknown[]) {
    if (!isRecord(load)) throw new Error("Malformed installed CLI sibling load");

    const sibling = expected.find((item) => item.module === load.module);

    if (
      !sibling ||
      seen.has(sibling.module) ||
      typeof load.path !== "string" ||
      (canonicalPath(load.path) !== canonicalPath(sibling.path) &&
        canonicalPath(load.path) !== canonicalPath(sibling.realPath)) ||
      typeof load.realPath !== "string" ||
      canonicalPath(load.realPath) !== canonicalPath(sibling.realPath) ||
      load.sha256 !== sibling.sha256 ||
      load.graphSha256 !== sibling.graphSha256
    )
      throw new Error("Installed CLI sibling load is foreign, stale, or duplicated");

    seen.add(sibling.module);
  }

  if (expected.some(({ module }) => module !== "project-worker-client" && !seen.has(module)))
    throw new Error("Installed CLI did not load every required check sibling");
}

function hasCoverageHits(coverage: CoverageFile): boolean {
  return (
    Object.values(coverage.s).some((count) => count > 0) ||
    Object.values(coverage.f).some((count) => count > 0) ||
    Object.values(coverage.b).some((counts) => counts.some((count) => count > 0))
  );
}

function matchesPreparedHelperMaps(actual: CoverageFile, prepared: CoverageFile): boolean {
  return (
    canonicalPath(actual.path) === canonicalPath(prepared.path) &&
    JSON.stringify(actual.statementMap) === JSON.stringify(prepared.statementMap) &&
    JSON.stringify(actual.fnMap) === JSON.stringify(prepared.fnMap) &&
    JSON.stringify(actual.branchMap) === JSON.stringify(prepared.branchMap) &&
    JSON.stringify(actual.inputSourceMap) === JSON.stringify(prepared.inputSourceMap) &&
    actual.__hesperiaInstrumentedSourceSha256 === prepared.__hesperiaInstrumentedSourceSha256
  );
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function escapeSiblingLoadPath(path: string): string {
  if (process.platform !== "win32") return escapeRegex(path);

  return path.split(/[\\/]/u).map(escapeRegex).join("[\\\\/]");
}

function installedCliHitBasenameMatches(
  name: string,
  runId: string,
  ownerId: string,
  contextId: string,
  childPid: number,
): boolean {
  const prefix = [runId, ownerId, contextId, "hits", childPid].join("-");
  const suffix = "-\\d+-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\\.json$";

  return new RegExp("^" + escapeRegex(prefix) + suffix, "u").test(name);
}

function requiredEnvironment(name: string): string {
  const value = process.env[name];

  if (!value) throw new Error(`Installed CLI coverage is missing ${name}`);

  return value;
}

function readWorkerInputs(mode: ChildCaptureConfiguration["mode"] = "installed-cli"): {
  readonly runId: string;
  readonly ownerId: string;
  readonly outputDirectory: string;
  readonly workerTemplatePath: string;
  readonly workerOutputMapPath: string;
  readonly outputs: readonly WorkerOutput[];
  readonly siblingRuntime: unknown;
  readonly template: WorkerTemplate;
  readonly graphEntryPath: string;
  readonly graphEntrySha256: string;
  readonly runtimeHash: string;
  readonly runtimeSchema: string;
  readonly helperRuntimeHash: string;
  readonly helperRuntimeSchema: string;
  readonly childPreloadPath: string;
} {
  const runId = requiredEnvironment("HESPERIA_COVERAGE_RUN_ID");
  const ownerId = requiredEnvironment("HESPERIA_COVERAGE_OWNER_ID");

  if (ownerId !== "bun-tests")
    throw new Error("Installed CLI coverage requires the bun-tests owner");

  const outputDirectory = resolve(requiredEnvironment("HESPERIA_COVERAGE_OUTPUT_DIR"));
  const workerTemplatePath = resolve(requiredEnvironment("HESPERIA_COVERAGE_WORKER_TEMPLATE"));
  const workerOutputMapPath = resolve(requiredEnvironment("HESPERIA_COVERAGE_WORKER_OUTPUT_MAP"));
  const runtimeMetadata = JSON.parse(
    requiredEnvironment(
      mode === "installed-cli"
        ? "HESPERIA_COVERAGE_INSTALLED_CLI_RUNTIME"
        : configuredPluginBuildRuntimeEnvironment,
    ),
  ) as unknown;

  if (
    !isRecord(runtimeMetadata) ||
    typeof runtimeMetadata.hash !== "string" ||
    !/^[a-f0-9]{40}$/u.test(runtimeMetadata.hash) ||
    typeof runtimeMetadata.schema !== "string" ||
    !/^[a-f0-9]{40}$/u.test(runtimeMetadata.schema) ||
    typeof runtimeMetadata.helperHash !== "string" ||
    !/^[a-f0-9]{40}$/u.test(runtimeMetadata.helperHash) ||
    typeof runtimeMetadata.helperSchema !== "string" ||
    !/^[a-f0-9]{40}$/u.test(runtimeMetadata.helperSchema) ||
    typeof runtimeMetadata.childPreloadPath !== "string"
  ) {
    throw new Error("Installed CLI coverage runtime identity is malformed");
  }

  const childPreloadPath = resolve(runtimeMetadata.childPreloadPath);
  const expectedChildPreloadPath = resolve(
    repoPath,
    ".hesperia",
    "coverage",
    "bootstrap-builds",
    runId,
    `${mode}-child`,
    "bootstrap-preload.ts",
  );

  if (
    canonicalPath(childPreloadPath) !== canonicalPath(expectedChildPreloadPath) ||
    !existsSync(childPreloadPath)
  ) {
    throw new Error("Installed CLI child bootstrap is missing or stale");
  }

  const template = JSON.parse(readFileSync(workerTemplatePath, "utf8")) as WorkerTemplate;

  if (
    !isRecord(template) ||
    !isRecord(template.seedCoverage) ||
    !isRecord(template.sourcePopulation) ||
    typeof template.sourcePopulation.fingerprint !== "string" ||
    !Array.isArray(template.sourcePopulation.files)
  ) {
    throw new Error("Installed CLI coverage graph template is malformed");
  }

  const authoredPath = resolve(repoPath, cliSource.replaceAll("/", sep));
  const seedRecords = Object.values(template.seedCoverage).filter(
    (coverage) => canonicalPath(coverage.path) === canonicalPath(authoredPath),
  );

  if (seedRecords.length !== 1) {
    throw new Error("Installed CLI coverage graph has no unique authored CLI seed");
  }

  const helperSourcePath = resolve(repoPath, installedCliChildSource.replaceAll("/", sep));
  const helperSeedRecords = Object.values(template.seedCoverage).filter(
    (coverage) => canonicalPath(coverage.path) === canonicalPath(helperSourcePath),
  );
  const helperPopulationRecords = template.sourcePopulation.files.filter(
    (file) => file.source === installedCliChildSource,
  );

  if (helperSeedRecords.length !== 1 || helperPopulationRecords.length !== 1) {
    throw new Error("Installed CLI coverage graph has no unique authored child-helper seed");
  }

  const normalCliPath = resolve(repoPath, cliMainDist.replaceAll("/", sep));
  const outputs = JSON.parse(readFileSync(workerOutputMapPath, "utf8")) as WorkerOutput[];

  if (!Array.isArray(outputs)) throw new Error("Installed CLI worker output map is malformed");

  const cliOutputs = outputs.filter(
    (output) => canonicalPath(output.originalPath) === canonicalPath(normalCliPath),
  );

  if (cliOutputs.length !== 1) {
    throw new Error("Installed CLI worker output map has no unique CLI entry");
  }

  const graphEntryPath = resolve(cliOutputs[0]!.compiledPath);

  if (!isWithin(dirname(workerTemplatePath), graphEntryPath) || !existsSync(graphEntryPath)) {
    throw new Error("Installed CLI worker output is missing or outside its fresh graph");
  }

  return {
    runId,
    ownerId,
    outputDirectory,
    workerTemplatePath,
    workerOutputMapPath,
    outputs,
    siblingRuntime: runtimeMetadata.siblings,
    template,
    graphEntryPath,
    graphEntrySha256: sha256(readFileSync(graphEntryPath)),
    runtimeHash: runtimeMetadata.hash,
    runtimeSchema: runtimeMetadata.schema,
    helperRuntimeHash: runtimeMetadata.helperHash,
    helperRuntimeSchema: runtimeMetadata.helperSchema,
    childPreloadPath,
  };
}

function validateChildReceipt(
  value: unknown,
  configuration: ChildCaptureConfiguration,
  childPid: number,
  status: number,
): asserts value is ChildCaptureReceipt {
  if (isRecord(value) && isStringArray(value.captureErrors) && value.captureErrors.length > 0) {
    throw new Error(`Installed CLI child capture failed: ${value.captureErrors.join("; ")}`);
  }

  const entryPaths = new Set([
    canonicalPath(configuration.entryPath),
    canonicalPath(configuration.entryRealPath),
  ]);

  if (
    !isRecord(value) ||
    value.format !==
      (configuration.mode === "installed-cli"
        ? "hesperia-installed-cli-capture"
        : "hesperia-configured-plugin-build-capture") ||
    value.version !== 1 ||
    value.mode !== configuration.mode ||
    value.runId !== configuration.runId ||
    value.ownerId !== configuration.ownerId ||
    value.populationFingerprint !== configuration.populationFingerprint ||
    value.contextId !== configuration.contextId ||
    value.invocationId !== configuration.invocationId ||
    value.parentPid !== configuration.parentPid ||
    value.pid !== childPid ||
    value.execPath !== configuration.expectedExecPath ||
    canonicalPath(String(value.cwd)) !== canonicalPath(configuration.expectedCwd) ||
    value.naturalExitCode !== status ||
    value.entryLoadCount !== 1 ||
    typeof value.substitutedEntryPath !== "string" ||
    !entryPaths.has(canonicalPath(value.substitutedEntryPath)) ||
    typeof value.substitutedEntryRealPath !== "string" ||
    canonicalPath(value.substitutedEntryRealPath) !== canonicalPath(configuration.entryRealPath) ||
    value.entrySha256 !== configuration.entrySha256 ||
    value.graphEntryPath !== configuration.graphEntryPath ||
    value.graphEntrySha256 !== configuration.graphEntrySha256 ||
    !isStringArray(value.processArgv) ||
    !isStringArray(value.bunArgv) ||
    !Array.isArray(value.onResolveRequests) ||
    !Array.isArray(value.captureErrors) ||
    value.captureErrors.length !== 0 ||
    typeof value.hitArtifactPath !== "string" ||
    typeof value.hitArtifactSha256 !== "string"
  ) {
    throw new Error("Installed CLI child capture receipt is missing, malformed, or stale");
  }

  const expectedArgv = [configuration.expectedExecPath, ...configuration.expectedArgs];
  const binPaths = new Set([
    canonicalPath(expectedArgv[1]!),
    canonicalPath(configuration.binRealPath),
  ]);

  const actualArgvMatches = (actual: readonly string[]) =>
    actual.length === expectedArgv.length &&
    canonicalPath(actual[0]!) === canonicalPath(expectedArgv[0]!) &&
    binPaths.has(canonicalPath(actual[1]!)) &&
    actual.slice(2).every((item, index) => item === expectedArgv[index + 2]);

  if (!actualArgvMatches(value.processArgv) || !actualArgvMatches(value.bunArgv)) {
    throw new Error("Installed CLI child arguments differ from the installed owner request");
  }

  const declaredImports = new Set(configuration.relativeImports);
  const observedImports = new Set<string>();

  for (const request of value.onResolveRequests) {
    if (
      !isRecord(request) ||
      typeof request.importer !== "string" ||
      typeof request.specifier !== "string" ||
      !entryPaths.has(canonicalPath(request.importer)) ||
      !declaredImports.has(request.specifier) ||
      request.returnedUndefined !== true
    ) {
      throw new Error("Installed CLI child changed a recorded relative import resolution");
    }

    observedImports.add(request.specifier);
  }

  if (observedImports.size !== declaredImports.size) {
    throw new Error("Installed CLI child did not observe every declared sibling import");
  }

  validateSiblingLoads(configuration.siblings ?? [], value.siblingLoads);

  const hitPath = resolve(value.hitArtifactPath);

  if (
    configuration.mode === "installed-cli" &&
    (canonicalPath(dirname(hitPath)) !== canonicalPath(configuration.outputDirectory) ||
      !installedCliHitBasenameMatches(
        basename(hitPath),
        configuration.runId,
        configuration.ownerId,
        configuration.contextId,
        childPid,
      ))
  )
    throw new Error("Installed CLI child hit artifact does not match the invocation and process");

  if (
    !isWithin(configuration.outputDirectory, hitPath) ||
    sha256(readFileSync(hitPath)) !== value.hitArtifactSha256
  ) {
    throw new Error("Installed CLI child hit artifact is missing or has changed");
  }
}

async function runCapturedChild(
  configuration: ChildCaptureConfiguration,
  receiptDirectory: string,
  spawnArgs: string[],
  expectedStatus?: { readonly code: 0 | 1; readonly label: string },
): Promise<CommandResult> {
  const installedMode = configuration.mode === "installed-cli";
  const childEnvironment: Record<string, string | undefined> = { ...process.env };

  delete childEnvironment.BUN_OPTIONS;
  delete childEnvironment.NODE_OPTIONS;

  for (const key of Object.keys(childEnvironment)) {
    if (
      key.startsWith("HESPERIA_COVERAGE_") ||
      key.startsWith("HESPERIA_CLI_CAPTURE_") ||
      key === configuredPluginBuildAdapterEnvironment
    ) {
      delete childEnvironment[key];
    }
  }

  childEnvironment[installedMode ? installedCliChildMarker : configuredPluginBuildChildMarker] =
    "1";
  childEnvironment[installedMode ? installedCliChildConfig : configuredPluginBuildChildConfig] =
    JSON.stringify(configuration);
  const modeLabel = installedMode ? "Installed CLI" : "Configured plugin";

  try {
    const child = Bun.spawn(spawnArgs, {
      cwd: configuration.expectedCwd,
      env: childEnvironment,
      stdin: "inherit",
      stdout: "pipe",
      stderr: "pipe",
    });
    const streamsPromise = Promise.allSettled([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    const status = await child.exited;
    const [stdoutResult, stderrResult] = await streamsPromise;

    if (child.signalCode !== null) {
      throw new Error(
        `${modeLabel} child was terminated by signal ${child.signalCode}; natural exit code was ${status}`,
      );
    }

    if (stdoutResult.status === "rejected" || stderrResult.status === "rejected") {
      const reasons = [stdoutResult, stderrResult]
        .filter((result) => result.status === "rejected")
        .map((result) => String(result.reason));

      throw new Error(
        `${modeLabel} child exited naturally with ${status}, but output capture failed: ${reasons.join("; ")}`,
      );
    }

    const stdout = stdoutResult.value;
    const stderr = stderrResult.value;

    try {
      const receipt = JSON.parse(readFileSync(configuration.receiptPath, "utf8")) as unknown;

      validateChildReceipt(receipt, configuration, child.pid, status);

      if (expectedStatus && status !== expectedStatus.code) {
        throw new Error(
          `${expectedStatus.label} exited ${status}; expected its existing owner result ${expectedStatus.code}`,
        );
      }

      return { status, stdout, stderr };
    } catch (error) {
      throw new Error(
        `${modeLabel} coverage failed after natural child exit ${status}: ${error instanceof Error ? error.message : String(error)}\n${stdout}\n${stderr}`,
      );
    }
  } finally {
    rmSync(receiptDirectory, { recursive: true, force: true });
  }
}

export async function runInstalledCli(input: InstalledCliAdapterInput): Promise<CommandResult> {
  if (process.env[installedCliChildMarker] === "1") {
    throw new Error("Installed CLI adapter cannot run inside its standalone child");
  }

  if (parentInvocationCount >= parentInvocationLimit) {
    throw new Error("Installed CLI coverage received more calls than its existing owner");
  }

  parentInvocationCount += 1;

  if (input.args.length < 2 || canonicalPath(input.execPath) !== canonicalPath(process.execPath)) {
    throw new Error("Installed CLI owner supplied an invalid executable or entry");
  }

  const workerInputs = readWorkerInputs("installed-cli");
  const expectedCwd = resolve(input.cwd);
  const entryPath = resolve(input.args[0]!);
  const expectedEntryPath = resolve(
    expectedCwd,
    "node_modules",
    "@hesperia",
    "tooling",
    "dist",
    "cli.js",
  );

  if (canonicalPath(entryPath) !== canonicalPath(expectedEntryPath)) {
    throw new Error("Installed CLI owner did not use its packed tooling entry");
  }

  const main = bindCliMain(entryPath);
  const siblings = bindInstalledCliSiblings(
    main.entryPath,
    main.entryRealPath,
    dirname(workerInputs.workerTemplatePath),
    workerInputs.outputs,
    workerInputs.siblingRuntime,
  );
  const invocationId = `installed-cli-${parentInvocationCount}-${randomUUID()}`;
  const contextId = invocationId;
  const receiptDirectory = mkdtempSync(join(tmpdir(), "hesperia-installed-cli-"));
  const receiptPath = join(receiptDirectory, "child-receipt.json");
  const configuration: ChildCaptureConfiguration = {
    mode: "installed-cli",
    runId: workerInputs.runId,
    ownerId: workerInputs.ownerId,
    populationFingerprint: workerInputs.template.sourcePopulation.fingerprint,
    outputDirectory: workerInputs.outputDirectory,
    workerTemplatePath: workerInputs.workerTemplatePath,
    ...main,
    siblings,
    graphEntryPath: workerInputs.graphEntryPath,
    graphEntrySha256: workerInputs.graphEntrySha256,
    runtimeHash: workerInputs.runtimeHash,
    runtimeSchema: workerInputs.runtimeSchema,
    helperRuntimeHash: workerInputs.helperRuntimeHash,
    helperRuntimeSchema: workerInputs.helperRuntimeSchema,
    childPreloadPath: workerInputs.childPreloadPath,
    contextId,
    invocationId,
    receiptPath,
    parentPid: process.pid,
    expectedExecPath: resolve(input.execPath),
    expectedCwd: realpathSync.native(expectedCwd),
    expectedArgs: input.args,
  };
  const spawnArgs = [input.execPath, "--preload", configuration.childPreloadPath, ...input.args];

  return runCapturedChild(configuration, receiptDirectory, spawnArgs);
}

export async function runConfiguredPluginBuildCli(
  input: ConfiguredPluginBuildAdapterInput,
): Promise<CommandResult> {
  if (process.env[configuredPluginBuildChildMarker] === "1") {
    throw new Error("Configured plugin build adapter cannot run inside its standalone child");
  }

  if (configuredPluginBuildParentInvocationCount >= configuredPluginBuildParentInvocationLimit) {
    throw new Error("Configured plugin coverage received more calls than its existing owner");
  }

  const ordinal = ++configuredPluginBuildParentInvocationCount;

  if (
    canonicalPath(input.execPath) !== canonicalPath(process.execPath) ||
    input.args.length !== 1 ||
    input.args[0] !== "build"
  ) {
    throw new Error("Configured plugin owner supplied an invalid executable or build command");
  }

  const workerInputs = readWorkerInputs("configured-plugin-build");
  const expectedCwd = resolve(input.cwd);

  if (
    (configuredPluginBuildCwd &&
      canonicalPath(configuredPluginBuildCwd) !== canonicalPath(expectedCwd)) ||
    !isWithin(tmpdir(), expectedCwd) ||
    !existsSync(join(expectedCwd, "hesperia.config.ts"))
  ) {
    throw new Error("Configured plugin owner did not reuse its temporary project root");
  }

  configuredPluginBuildCwd = expectedCwd;

  const entryPath = resolve(input.entryPath);
  const expectedEntryPath = resolve(repoPath, cliBinDist);

  if (canonicalPath(entryPath) !== canonicalPath(expectedEntryPath)) {
    throw new Error("Configured plugin owner did not use the current tooling CLI entry");
  }

  const main = bindCliMain(entryPath);
  const invocationId = `configured-plugin-build-${ordinal}-${randomUUID()}`;
  const contextId = `configured-plugin-build-${ordinal}`;
  const receiptDirectory = mkdtempSync(join(tmpdir(), "hesperia-configured-plugin-build-"));
  const receiptPath = join(receiptDirectory, "child-receipt.json");
  const configuration: ChildCaptureConfiguration = {
    mode: "configured-plugin-build",
    runId: workerInputs.runId,
    ownerId: workerInputs.ownerId,
    populationFingerprint: workerInputs.template.sourcePopulation.fingerprint,
    outputDirectory: workerInputs.outputDirectory,
    workerTemplatePath: workerInputs.workerTemplatePath,
    ...main,
    graphEntryPath: workerInputs.graphEntryPath,
    graphEntrySha256: workerInputs.graphEntrySha256,
    runtimeHash: workerInputs.runtimeHash,
    runtimeSchema: workerInputs.runtimeSchema,
    helperRuntimeHash: workerInputs.helperRuntimeHash,
    helperRuntimeSchema: workerInputs.helperRuntimeSchema,
    childPreloadPath: workerInputs.childPreloadPath,
    contextId,
    invocationId,
    receiptPath,
    parentPid: process.pid,
    expectedExecPath: resolve(input.execPath),
    expectedCwd: realpathSync.native(expectedCwd),
    expectedArgs: [entryPath, ...input.args],
  };
  const spawnArgs = [
    input.execPath,
    "--preload",
    configuration.childPreloadPath,
    ...configuration.expectedArgs,
  ];
  const expectedStatus = ordinal === 1 ? 0 : 1;

  return runCapturedChild(configuration, receiptDirectory, spawnArgs, {
    code: expectedStatus,
    label: `Configured plugin build ${ordinal}`,
  });
}

function creatorProfileFromValue(
  value: unknown,
  profilePath: string,
  runId: string,
  ownerId: string,
  outputDirectory: string,
): CreatorCaptureProfile {
  const expectedProfilePath = resolve(
    repoPath,
    ".hesperia",
    "coverage",
    "bootstrap-builds",
    runId,
    "creator-cli-child",
    "creator-cli-profile.json",
  );

  if (
    canonicalPath(profilePath) !== canonicalPath(expectedProfilePath) ||
    !existsSync(profilePath) ||
    !isWithin(resolve(repoPath, ".hesperia", "coverage", "runs"), outputDirectory)
  ) {
    throw new Error("Creator CLI coverage profile is missing or outside its current run");
  }

  if (
    !isRecord(value) ||
    value.format !== "hesperia-creator-cli-profile" ||
    value.version !== 1 ||
    value.runId !== runId ||
    value.ownerId !== ownerId ||
    ownerId !== "bun-tests" ||
    value.outputDirectory !== outputDirectory ||
    typeof value.populationFingerprint !== "string" ||
    !/^[a-f0-9]{64}$/u.test(value.populationFingerprint) ||
    !isRecord(value.sourcePopulation) ||
    value.sourcePopulation.schema !== 1 ||
    value.sourcePopulation.fingerprint !== value.populationFingerprint ||
    !Array.isArray(value.sourcePopulation.files) ||
    !Array.isArray(value.sources)
  ) {
    throw new Error("Creator CLI coverage profile is malformed or stale");
  }

  const expectedPreloadPath = resolve(
    repoPath,
    ".hesperia",
    "coverage",
    "bootstrap-builds",
    runId,
    "creator-cli-child",
    "bootstrap-preload.ts",
  );

  if (
    typeof value.childPreloadPath !== "string" ||
    canonicalPath(value.childPreloadPath) !== canonicalPath(expectedPreloadPath) ||
    !existsSync(value.childPreloadPath) ||
    value.sources.length !== creatorCliSources.length
  ) {
    throw new Error("Creator CLI child preload or source profile is incomplete");
  }

  const sourcePopulation = value.sourcePopulation as unknown as CoveragePopulation;

  for (let index = 0; index < creatorCliSources.length; index += 1) {
    const expectedSource = creatorCliSources[index]!;
    const source = value.sources[index];

    if (
      !isRecord(source) ||
      source.source !== expectedSource ||
      typeof source.path !== "string" ||
      canonicalPath(source.path) !==
        canonicalPath(resolve(repoPath, expectedSource.replaceAll("/", sep))) ||
      typeof source.runtimeHash !== "string" ||
      !/^[a-f0-9]{40}$/u.test(source.runtimeHash) ||
      typeof source.runtimeSchema !== "string" ||
      !/^[a-f0-9]{40}$/u.test(source.runtimeSchema) ||
      !isRecord(source.seed) ||
      typeof source.seed.path !== "string" ||
      canonicalPath(source.seed.path) !== canonicalPath(source.path) ||
      !isRecord(source.seed.statementMap) ||
      !isRecord(source.seed.fnMap) ||
      !isRecord(source.seed.branchMap)
    ) {
      throw new Error(`Creator CLI profile has an invalid prepared source: ${expectedSource}`);
    }

    const populationRecords = sourcePopulation.files.filter(
      (file) => isRecord(file) && file.source === expectedSource,
    );

    if (populationRecords.length !== 1) {
      throw new Error(`Creator CLI profile population omitted ${expectedSource}`);
    }
  }

  return value as unknown as CreatorCaptureProfile;
}

function creatorProfileFromEnvironment(): CreatorCaptureProfile {
  const runId = requiredEnvironment("HESPERIA_COVERAGE_RUN_ID");
  const ownerId = requiredEnvironment("HESPERIA_COVERAGE_OWNER_ID");
  const outputDirectory = resolve(requiredEnvironment("HESPERIA_COVERAGE_OUTPUT_DIR"));
  const profilePath = resolve(requiredEnvironment(creatorCliProfileEnvironment));

  return creatorProfileFromValue(
    JSON.parse(readFileSync(profilePath, "utf8")) as unknown,
    profilePath,
    runId,
    ownerId,
    outputDirectory,
  );
}

function creatorInvocationSources(
  profile: CreatorCaptureProfile,
  command: CreatorChildConfiguration["expectedCommand"],
): readonly CreatorCaptureProfileSource[] {
  return command === "admitted"
    ? profile.sources
    : profile.sources.filter(
        ({ source }) => source === installedCliChildSource || source === creatorCliSource,
      );
}

function validateCreatorChildReceipt(
  value: unknown,
  configuration: CreatorChildConfiguration,
  profile: CreatorCaptureProfile,
  childPid: number,
  status: number,
): asserts value is CreatorChildReceipt & { readonly hitArtifactPath: string } {
  function invalid(field: string, detail = ""): never {
    throw new Error(
      "Creator CLI child capture receipt is missing, malformed, or stale (" + field + ")" + detail,
    );
  }

  if (!isRecord(value)) invalid("receiptRecord");
  if (value.format !== "hesperia-creator-cli-capture") invalid("format");
  if (value.version !== 1) invalid("version");
  if (value.runId !== configuration.runId) invalid("runId");
  if (value.ownerId !== configuration.ownerId) invalid("ownerId");

  if (value.populationFingerprint !== configuration.populationFingerprint)
    invalid("populationFingerprint");

  if (value.contextId !== configuration.contextId) invalid("contextId");
  if (value.invocationId !== configuration.invocationId) invalid("invocationId");
  if (value.parentPid !== configuration.parentPid) invalid("parentPid");
  if (value.pid !== childPid) invalid("pid");
  if (value.execPath !== configuration.expectedExecPath) invalid("execPath");
  if (canonicalPath(String(value.cwd)) !== canonicalPath(configuration.expectedCwd)) invalid("cwd");

  if (
    value.naturalExitCode !== status ||
    (configuration.expectedCommand === "metadata" && status !== 0) ||
    (configuration.expectedCommand === "refused" && status !== 1)
  ) {
    invalid("naturalExitCode");
  }

  if (!isStringArray(value.processArgv)) invalid("processArgv");
  if (!isStringArray(value.bunArgv)) invalid("bunArgv");
  if (!isStringArray(value.capturedSources)) invalid("capturedSources");
  if (!Array.isArray(value.captureErrors)) invalid("captureErrorsShape");

  if (value.captureErrors.length !== 0) {
    const stage = value.captureErrorStage;
    const detail =
      typeof stage === "string" &&
      creatorCaptureErrorStages.some((candidate) => candidate === stage)
        ? " [stage=" + stage + "]"
        : "";

    const reason = value.sourceSetReason;
    const index = value.sourceSetIndex;
    const invocation = /^creator-cli-([1-9]|1[0-9])-[a-f0-9-]{36}$/u.exec(
      configuration.invocationId,
    )?.[1];
    const sourceSetDetail =
      stage === "source-set" &&
      invocation !== undefined &&
      typeof reason === "string" &&
      creatorSourceSetReasons.some((candidate) => candidate === reason) &&
      typeof index === "number" &&
      Number.isInteger(index) &&
      index >= 0 &&
      index < profile.sources.length
        ? ` [source-set invocation=${invocation} command=${configuration.expectedCommand} sourceIndex=${index} reason=${reason}]`
        : "";

    invalid("captureErrors", detail + sourceSetDetail);
  }

  if (typeof value.hitArtifactPath !== "string") invalid("hitArtifactPath");
  if (typeof value.hitArtifactSha256 !== "string") invalid("hitArtifactSha256");

  const expectedArgv = [
    configuration.expectedExecPath,
    configuration.expectedEntryPath,
    ...configuration.expectedArgs,
  ];

  const actualArgvMatches = (actual: readonly string[]) =>
    actual.length === expectedArgv.length &&
    canonicalPath(actual[0]!) === canonicalPath(expectedArgv[0]!) &&
    canonicalPath(actual[1]!) === canonicalPath(expectedArgv[1]!) &&
    actual.slice(2).every((item, index) => item === expectedArgv[index + 2]);

  const expectedSources = creatorInvocationSources(profile, configuration.expectedCommand)
    .map(({ source }) => source)
    .sort();

  if (
    !actualArgvMatches(value.processArgv) ||
    !actualArgvMatches(value.bunArgv) ||
    canonicalPath(configuration.expectedEntryPath) !==
      canonicalPath(resolve(repoPath, creatorCliSource.replaceAll("/", sep))) ||
    canonicalPath(configuration.expectedEntryRealPath) !==
      canonicalPath(realpathSync(configuration.expectedEntryPath)) ||
    JSON.stringify([...value.capturedSources].sort()) !== JSON.stringify(expectedSources)
  ) {
    throw new Error("Creator CLI child identity or captured source set differs from its profile");
  }

  const hitPath = resolve(value.hitArtifactPath);

  if (
    !isWithin(configuration.outputDirectory, hitPath) ||
    sha256(readFileSync(hitPath)) !== value.hitArtifactSha256
  ) {
    throw new Error("Creator CLI child hit artifact is missing or has changed");
  }
}

/** @internal Report only a bounded category without changing the child outcome. */
export function reportCreatorCliSettlement(
  onSettled: (settlement: CreatorCliSettlement) => void,
  outcome:
    | { readonly status: "rejected" }
    | { readonly status: "fulfilled"; readonly code: number; readonly signalCode: string | null },
): void {
  const settlement =
    outcome.status === "rejected"
      ? "rejected"
      : outcome.signalCode !== null
        ? outcome.signalCode === "SIGINT"
          ? "signal-int"
          : "signal-other"
        : outcome.code === 130
          ? "natural-130"
          : outcome.code === 1
            ? "natural-1"
            : "natural-other";

  try {
    onSettled(settlement);
  } catch {
    // A diagnostic observer must not replace the original child outcome.
  }
}

export async function runCreatorCli(input: CreatorCliAdapterInput): Promise<{
  readonly checkedInvocation?: string;
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}> {
  if (process.env[creatorCliChildMarker] === "1") {
    throw new Error("Creator CLI adapter cannot run inside its standalone child");
  }

  if (creatorParentInvocationCount >= creatorParentInvocationLimit) {
    throw new Error("Creator CLI coverage received more calls than its existing owner");
  }

  creatorParentInvocationCount += 1;
  const ordinal = creatorParentInvocationCount;

  if (canonicalPath(input.execPath) !== canonicalPath(process.execPath)) {
    throw new Error("Creator CLI owner supplied an unexpected executable");
  }

  const profile = creatorProfileFromEnvironment();
  const expectedEntryPath = resolve(input.entryPath);

  if (
    canonicalPath(expectedEntryPath) !==
    canonicalPath(resolve(repoPath, creatorCliSource.replaceAll("/", sep)))
  ) {
    throw new Error("Creator CLI owner supplied an unexpected authored entry");
  }

  // The binary child uses pipes. Read the stock parser so classification adds no authored hits.
  const { preflightCreatorArguments } =
    await import("../../packages/create-hesperia/dist/cli-arguments.js");
  const preflight = preflightCreatorArguments(input.args, false);
  const expectedCommand =
    preflight.kind === "run" ? "admitted" : preflight.kind === "invalid" ? "refused" : "metadata";
  const expectedEntryRealPath = realpathSync(expectedEntryPath);
  const expectedCwd = resolve(input.cwd);
  const invocationId = `creator-cli-${ordinal}-${randomUUID()}`;
  const contextId = invocationId;
  const receiptDirectory = mkdtempSync(join(tmpdir(), "hesperia-creator-cli-"));
  const receiptPath = join(receiptDirectory, "child-receipt.json");
  const configuration: CreatorChildConfiguration = {
    format: "hesperia-creator-cli-invocation",
    version: 1,
    runId: profile.runId,
    ownerId: profile.ownerId,
    populationFingerprint: profile.populationFingerprint,
    outputDirectory: profile.outputDirectory,
    profilePath: resolve(requiredEnvironment(creatorCliProfileEnvironment)),
    receiptPath,
    contextId,
    invocationId,
    parentPid: process.pid,
    expectedExecPath: resolve(input.execPath),
    expectedCwd,
    expectedEntryPath,
    expectedEntryRealPath,
    expectedArgs: input.args,
    expectedCommand,
  };
  const configPath = join(receiptDirectory, "child-config.json");

  writeFileSync(configPath, JSON.stringify(configuration), { flag: "wx" });

  const childEnvironment: Record<string, string | undefined> = { ...input.env };

  delete childEnvironment.BUN_OPTIONS;
  delete childEnvironment.NODE_OPTIONS;

  for (const key of Object.keys(childEnvironment)) {
    if (
      key.startsWith("HESPERIA_COVERAGE_") ||
      key.startsWith("HESPERIA_CLI_CAPTURE_") ||
      key.startsWith("HESPERIA_CREATOR_CLI_CAPTURE_")
    ) {
      delete childEnvironment[key];
    }
  }

  childEnvironment[creatorCliChildMarker] = "1";
  childEnvironment[creatorCliChildConfig] = configPath;
  const spawnArgs = [input.execPath, "--preload", profile.childPreloadPath];

  if (input.preload) spawnArgs.push("--preload", input.preload);

  spawnArgs.push(input.entryPath, ...input.args);

  try {
    const child = Bun.spawn(spawnArgs, {
      cwd: expectedCwd,
      env: childEnvironment,
      ...(input.stdin === "inherit" ? { stdin: "inherit" } : {}),
      stdout: "pipe",
      stderr: "pipe",
    });
    const streamsPromise = Promise.allSettled([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    let status: number;

    try {
      status = await child.exited;
    } catch (error) {
      if (input.onCreatorCliSettled)
        reportCreatorCliSettlement(input.onCreatorCliSettled, { status: "rejected" });

      throw error;
    }

    if (input.onCreatorCliSettled)
      reportCreatorCliSettlement(input.onCreatorCliSettled, {
        status: "fulfilled",
        code: status,
        signalCode: child.signalCode,
      });

    const [stdoutResult, stderrResult] = await streamsPromise;

    if (child.signalCode !== null) {
      throw new Error(
        `Creator CLI child was terminated by signal ${child.signalCode}; natural exit code was ${status}`,
      );
    }

    if (stdoutResult.status === "rejected" || stderrResult.status === "rejected") {
      const reasons = [stdoutResult, stderrResult]
        .filter((result) => result.status === "rejected")
        .map((result) => String(result.reason));

      throw new Error(
        `Creator CLI child exited naturally with ${status}, but output capture failed: ${reasons.join("; ")}`,
      );
    }

    const stdout = stdoutResult.value;
    const stderr = stderrResult.value;

    try {
      const receipt = JSON.parse(readFileSync(receiptPath, "utf8")) as unknown;

      validateCreatorChildReceipt(receipt, configuration, profile, child.pid, status);

      // Preserve the checked spawn edge before the private child receipt is retired.
      const inherited = input.stdin === "inherit";
      const exitProbe = receipt.callbackExit;
      const callbackExit =
        process.platform === "win32" &&
        inherited &&
        expectedCommand === "admitted" &&
        input.wrapperNonce !== undefined &&
        isRecord(exitProbe) &&
        Object.keys(exitProbe).length === 3 &&
        exitProbe.nonce === input.wrapperNonce &&
        Number.isSafeInteger(exitProbe.installerPid) &&
        exitProbe.installerPid > 0 &&
        (exitProbe.verdict === "hook-unobserved" ||
          exitProbe.verdict === "predicate-refused" ||
          exitProbe.verdict === "write-succeeded" ||
          exitProbe.verdict === "write-threw" ||
          exitProbe.verdict === "unknown")
          ? {
              nonce: input.wrapperNonce,
              installerPid: exitProbe.installerPid,
              verdict: exitProbe.verdict,
            }
          : undefined;
      const scope = dirname(configuration.profilePath);
      const call = {
        runId: profile.runId,
        invocationId,
        parentPid: receipt.parentPid,
        childPid: receipt.pid,
        command: expectedCommand,
        inherited,
        ...(input.wrapperNonce === undefined ? {} : { wrapperNonce: input.wrapperNonce }),
        ...(callbackExit === undefined ? {} : { callbackExit }),
        exitCode: receipt.naturalExitCode,
        fragment: basename(receipt.hitArtifactPath),
        sha256: receipt.hitArtifactSha256,
      };

      writeFileSync(join(scope, "creator-parents", invocationId + ".json"), JSON.stringify(call), {
        flag: "wx",
      });

      return {
        exitCode: status,
        stdout,
        stderr,
        ...(inherited ? { checkedInvocation: invocationId } : {}),
      };
    } catch (error) {
      throw new Error(
        `Creator CLI coverage failed after natural child exit ${status}: ${error instanceof Error ? error.message : String(error)}\n${stdout}\n${stderr}`,
      );
    }
  } finally {
    rmSync(receiptDirectory, { recursive: true, force: true });
  }
}

function childConfiguration(): ChildCaptureConfiguration | undefined {
  const installedMode = process.env[installedCliChildMarker] === "1";
  const configuredMode = process.env[configuredPluginBuildChildMarker] === "1";

  if (installedMode === configuredMode) return undefined;

  const mode = installedMode ? "installed-cli" : "configured-plugin-build";
  const raw =
    process.env[installedMode ? installedCliChildConfig : configuredPluginBuildChildConfig];

  if (!raw) return undefined;

  try {
    const configuration = JSON.parse(raw) as ChildCaptureConfiguration;

    return configuration.mode === mode &&
      isStringArray(configuration.relativeImports) &&
      (mode === "installed-cli"
        ? Array.isArray(configuration.siblings) &&
          configuration.siblings.length === installedCliSiblingModules.length &&
          installedCliSiblingModules.every(
            (module, index) => configuration.siblings?.[index]?.module === module,
          )
        : configuration.siblings === undefined) &&
      isStringArray(configuration.expectedArgs) &&
      configuration.expectedArgs.length > 0
      ? configuration
      : undefined;
  } catch {
    return undefined;
  }
}

function installChildCapture(): void {
  const configuration = childConfiguration();
  const state: CaptureState = {
    ...(configuration ? { configuration } : {}),
    errors: [],
    onResolveRequests: [],
    siblingLoads: new Map(),
    entryLoadCount: 0,
  };

  if (!configuration) state.errors.push("Standalone child configuration is missing or malformed");

  const siblingSeeds = new Map<InstalledCliSiblingModule, CoverageFile>();

  if (configuration) {
    try {
      const template = JSON.parse(
        readFileSync(configuration.workerTemplatePath, "utf8"),
      ) as WorkerTemplate;
      const population = template.sourcePopulation;

      if (population.fingerprint !== configuration.populationFingerprint) {
        throw new Error("Standalone child graph seed does not match its run population");
      }

      state.sourcePopulation = population;
      const helperSourcePath = resolve(repoPath, installedCliChildSource.replaceAll("/", sep));
      const helperSeedRecords = Object.values(template.seedCoverage).filter(
        (coverage) => canonicalPath(coverage.path) === canonicalPath(helperSourcePath),
      );
      const helperPopulationRecords = population.files.filter(
        (file) => file.source === installedCliChildSource,
      );

      if (helperSeedRecords.length !== 1 || helperPopulationRecords.length !== 1) {
        throw new Error("Standalone child graph has no unique authored helper seed");
      }

      state.helperSeed = helperSeedRecords[0];

      for (const { module } of configuration.siblings ?? []) {
        const source = installedCliSiblingSource(module);
        const path = canonicalPath(resolve(repoPath, source));
        const seeds = Object.values(template.seedCoverage).filter(
          (seed) => canonicalPath(seed.path) === path,
        );

        if (seeds.length !== 1 || !population.files.some((file) => file.source === source))
          throw new Error("No unique authored coverage seed for installed CLI sibling: " + module);

        siblingSeeds.set(module, seeds[0]!);
      }

      const expectedChildPreloadPath = resolve(
        repoPath,
        ".hesperia",
        "coverage",
        "bootstrap-builds",
        configuration.runId,
        `${configuration.mode}-child`,
        "bootstrap-preload.ts",
      );

      if (
        canonicalPath(configuration.childPreloadPath) !== canonicalPath(expectedChildPreloadPath) ||
        !existsSync(configuration.childPreloadPath) ||
        !/^[a-f0-9]{40}$/u.test(configuration.helperRuntimeHash) ||
        !/^[a-f0-9]{40}$/u.test(configuration.helperRuntimeSchema)
      ) {
        throw new Error("Standalone child helper runtime identity or bootstrap is stale");
      }

      const main = bindCliMain(configuration.expectedArgs[0]!);

      if (
        canonicalPath(main.binRealPath) !== canonicalPath(configuration.binRealPath) ||
        main.binSha256 !== configuration.binSha256 ||
        canonicalPath(main.entryPath) !== canonicalPath(configuration.entryPath) ||
        canonicalPath(main.entryRealPath) !== canonicalPath(configuration.entryRealPath) ||
        main.entrySha256 !== configuration.entrySha256 ||
        JSON.stringify(main.relativeImports) !== JSON.stringify(configuration.relativeImports)
      )
        throw new Error("CLI executable or private main changed after parent validation");

      const graphBytes = readFileSync(configuration.graphEntryPath);

      if (sha256(graphBytes) !== configuration.graphEntrySha256) {
        throw new Error("Standalone child graph entry changed after parent validation");
      }

      const entryPaths = new Set([
        canonicalPath(configuration.entryPath),
        canonicalPath(configuration.entryRealPath),
      ]);
      const expectedImports = new Set(configuration.relativeImports);
      const entryFilter = new RegExp(
        `^(?:${escapeRegex(configuration.entryPath)}|${escapeRegex(configuration.entryRealPath)})$`,
        process.platform === "win32" ? "iu" : "u",
      );

      Bun.plugin({
        name: "hesperia-installed-cli-coverage",

        setup(build) {
          for (const sibling of configuration.siblings ?? []) {
            const { module, path, realPath } = sibling;
            const allowedPaths = new Set([canonicalPath(path), canonicalPath(realPath)]);
            const filter = new RegExp(
              "^(?:" + escapeSiblingLoadPath(path) + "|" + escapeSiblingLoadPath(realPath) + ")$",
              process.platform === "win32" ? "iu" : "u",
            );

            build.onLoad({ filter }, (args) => {
              try {
                const actualPath = realpathSync.native(args.path);
                const originalSha256 = sha256(readFileSync(args.path));
                const graph = readFileSync(sibling.graphPath);

                if (
                  state.siblingLoads.has(module) ||
                  !allowedPaths.has(canonicalPath(args.path)) ||
                  canonicalPath(actualPath) !== canonicalPath(realPath) ||
                  originalSha256 !== sibling.sha256 ||
                  sha256(graph) !== sibling.graphSha256
                )
                  throw new Error(
                    "Installed CLI sibling output changed or was loaded twice: " + module,
                  );

                state.siblingLoads.set(module, {
                  module,
                  path: args.path,
                  realPath: actualPath,
                  sha256: originalSha256,
                  graphSha256: sibling.graphSha256,
                });

                return { contents: graph.toString("utf8"), loader: "js" };
              } catch (error) {
                state.errors.push(error instanceof Error ? error.message : String(error));

                return undefined;
              }
            });
          }

          build.onResolve({ filter: /^\.\.?\//u }, (args) => {
            if (entryPaths.has(canonicalPath(args.importer))) {
              state.onResolveRequests.push({
                importer: args.importer,
                specifier: args.path,
                returnedUndefined: true,
              });

              if (!expectedImports.has(args.path)) {
                state.errors.push(`Unexpected installed CLI relative import: ${args.path}`);
              }
            }

            return undefined;
          });

          build.onLoad({ filter: entryFilter }, (args) => {
            state.entryLoadCount += 1;
            let installedBytes: Buffer | undefined;

            try {
              if (state.entryLoadCount !== 1) {
                throw new Error("Installed CLI entry loaded more than once");
              }

              installedBytes = readFileSync(args.path);
              const originalSha256 = sha256(installedBytes);

              state.substitutedEntryPath = args.path;
              state.entrySha256 = originalSha256;
              const realPath = realpathSync.native(args.path);

              if (!entryPaths.has(canonicalPath(realPath))) {
                throw new Error("Installed CLI loader resolved an unexpected entry path");
              }

              if (originalSha256 !== configuration.entrySha256) {
                throw new Error("Installed CLI entry changed after parent validation");
              }

              const compiledBytes = readFileSync(configuration.graphEntryPath);

              if (sha256(compiledBytes) !== configuration.graphEntrySha256) {
                throw new Error("Installed CLI worker output changed during capture");
              }

              state.substitutedEntryRealPath = realPath;
              return { contents: compiledBytes.toString("utf8"), loader: "js" };
            } catch (error) {
              state.errors.push(error instanceof Error ? error.message : String(error));

              if (installedBytes)
                return { contents: installedBytes.toString("utf8"), loader: "js" };

              return undefined;
            }
          });
        },
      });
    } catch (error) {
      state.errors.push(error instanceof Error ? error.message : String(error));
    }
  }

  process.once("exit", (naturalExitCode) => {
    const configuration = state.configuration;

    if (!configuration) return;

    const declaredImports = new Set(configuration.relativeImports);
    const observedImports = new Set(state.onResolveRequests.map((request) => request.specifier));

    if (state.entryLoadCount !== 1 || !state.substitutedEntryPath) {
      state.errors.push("Installed CLI entry was not substituted exactly once");
    }

    if ([...declaredImports].some((specifier) => !observedImports.has(specifier))) {
      state.errors.push("Installed CLI sibling import resolution was incomplete");
    }

    let hitArtifactPath: string | undefined;
    let hitArtifactSha256: string | undefined;

    if (state.errors.length === 0) {
      try {
        const raw = Reflect.get(globalThis, coverageVariable) as
          | Record<string, CoverageFile>
          | undefined;
        const expectedRecords = [
          {
            source: cliSource,
            hash: configuration.runtimeHash,
            schema: configuration.runtimeSchema,
          },
          {
            source: installedCliChildSource,
            hash: configuration.helperRuntimeHash,
            schema: configuration.helperRuntimeSchema,
          },
        ].map((expected) => ({
          ...expected,
          path: resolve(repoPath, expected.source.replaceAll("/", sep)),
        }));
        const records = new Map<string, CoverageFile>();

        for (const [path, coverage] of Object.entries(raw ?? {})) {
          const expected = expectedRecords.find(
            (item) => canonicalPath(path) === canonicalPath(item.path),
          );

          if (!expected) continue;

          const key = canonicalPath(expected.path);

          if (canonicalPath(coverage.path) !== key || records.has(key)) {
            throw new Error(
              `Standalone child produced an ambiguous authored record: ${expected.source}`,
            );
          }

          if (coverage.hash !== expected.hash || coverage._coverageSchema !== expected.schema) {
            throw new Error(
              `Standalone child runtime hash or coverage schema differs for ${expected.source}`,
            );
          }

          if (!hasCoverageHits(coverage)) {
            throw new Error(`Standalone child produced no genuine hits for ${expected.source}`);
          }

          if (
            expected.source === installedCliChildSource &&
            (!state.helperSeed || !matchesPreparedHelperMaps(coverage, state.helperSeed))
          ) {
            throw new Error(
              "Standalone child helper maps differ from its prepared authored source",
            );
          }

          records.set(key, coverage);
        }

        if (records.size !== expectedRecords.length) {
          throw new Error("Standalone child did not produce exactly its CLI and helper records");
        }

        const sourcePopulation = state.sourcePopulation;

        if (!sourcePopulation)
          throw new Error("Standalone child has no validated source population");

        validateSiblingLoads(configuration.siblings ?? [], [...state.siblingLoads.values()]);

        for (const sibling of configuration.siblings ?? []) {
          const sourcePath = canonicalPath(
            resolve(repoPath, installedCliSiblingSource(sibling.module)),
          );
          const siblingRecords = Object.entries(raw ?? {}).filter(
            ([path, record]) =>
              canonicalPath(path) === sourcePath || canonicalPath(record.path) === sourcePath,
          );
          const loaded = state.siblingLoads.has(sibling.module);

          if (siblingRecords.length !== Number(loaded))
            throw new Error(
              "Installed CLI sibling coverage has no unique matching load: " + sibling.module,
            );

          if (!loaded) continue;

          const [path, record] = siblingRecords[0]!;
          const seed = siblingSeeds.get(sibling.module);

          if (
            !seed ||
            canonicalPath(path) !== sourcePath ||
            record.hash !== sibling.hash ||
            record._coverageSchema !== sibling.schema ||
            !matchesPreparedHelperMaps(record, seed)
          )
            throw new Error(
              "Installed CLI sibling coverage does not match its prepared maps: " + sibling.module,
            );

          if (hasCoverageHits(record)) records.set(sourcePath, record);
        }

        const coverage = Object.fromEntries(
          [...records.values()].map((record) => [record.path, record] as const),
        );
        const artifact = createCoverageArtifact({
          repoPath,
          kind: "hits",
          runId: configuration.runId,
          ownerId: configuration.ownerId,
          populationFingerprint: configuration.populationFingerprint,
          sourcePopulation,
          coverage,
        });

        hitArtifactPath = writeCoverageFragment({
          directory: configuration.outputDirectory,
          contextId: `${configuration.contextId}-hits`,
          pid: process.pid,
          threadId,
          repoPath,
          artifact,
          sourcePopulation,
        });
        hitArtifactSha256 = sha256(readFileSync(hitArtifactPath));
        state.hitArtifactPath = hitArtifactPath;
        state.hitArtifactSha256 = hitArtifactSha256;
      } catch (error) {
        state.errors.push(error instanceof Error ? error.message : String(error));
      }
    }

    const receipt: ChildCaptureReceipt = {
      format:
        configuration.mode === "installed-cli"
          ? "hesperia-installed-cli-capture"
          : "hesperia-configured-plugin-build-capture",
      version: 1,
      mode: configuration.mode,
      runId: configuration.runId,
      ownerId: configuration.ownerId,
      populationFingerprint: configuration.populationFingerprint,
      contextId: configuration.contextId,
      invocationId: configuration.invocationId,
      parentPid: process.ppid,
      pid: process.pid,
      execPath: process.execPath,
      cwd: process.cwd(),
      processArgv: [...process.argv],
      bunArgv: [...Bun.argv],
      naturalExitCode,
      entryLoadCount: state.entryLoadCount,
      ...(state.substitutedEntryPath ? { substitutedEntryPath: state.substitutedEntryPath } : {}),
      ...(state.substitutedEntryRealPath
        ? { substitutedEntryRealPath: state.substitutedEntryRealPath }
        : {}),
      ...(state.entrySha256 ? { entrySha256: state.entrySha256 } : {}),
      graphEntryPath: configuration.graphEntryPath,
      graphEntrySha256: configuration.graphEntrySha256,
      siblingLoads: [...state.siblingLoads.values()],
      onResolveRequests: state.onResolveRequests,
      captureErrors: state.errors,
      ...(hitArtifactPath ? { hitArtifactPath } : {}),
      ...(hitArtifactSha256 ? { hitArtifactSha256 } : {}),
    };

    try {
      writeFileSync(configuration.receiptPath, JSON.stringify(receipt), { flag: "wx" });
    } catch {}
  });
}

function creatorChildConfiguration(): CreatorChildConfiguration | undefined {
  if (process.env[creatorCliChildMarker] !== "1") return undefined;

  const configPath = process.env[creatorCliChildConfig];

  if (!configPath) return undefined;

  try {
    const value = JSON.parse(readFileSync(configPath, "utf8")) as unknown;

    if (
      !isRecord(value) ||
      value.format !== "hesperia-creator-cli-invocation" ||
      value.version !== 1 ||
      typeof value.runId !== "string" ||
      typeof value.ownerId !== "string" ||
      typeof value.populationFingerprint !== "string" ||
      typeof value.outputDirectory !== "string" ||
      typeof value.profilePath !== "string" ||
      typeof value.receiptPath !== "string" ||
      typeof value.contextId !== "string" ||
      typeof value.invocationId !== "string" ||
      !Number.isSafeInteger(value.parentPid) ||
      typeof value.expectedExecPath !== "string" ||
      typeof value.expectedCwd !== "string" ||
      typeof value.expectedEntryPath !== "string" ||
      typeof value.expectedEntryRealPath !== "string" ||
      !isStringArray(value.expectedArgs) ||
      (value.expectedCommand !== "metadata" &&
        value.expectedCommand !== "refused" &&
        value.expectedCommand !== "admitted")
    ) {
      return undefined;
    }

    return value as unknown as CreatorChildConfiguration;
  } catch {
    return undefined;
  }
}

/** @internal Read the exact authored SIGINT callback, independently of the fixture write. */
export function classifyCreatorCallbackExit(
  cli: Pick<CoverageFile, "f" | "fnMap" | "inputSourceMap">,
  snapshot: unknown,
  nonce: string | undefined,
): CreatorCallbackExit | undefined {
  if (
    !nonce ||
    !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(nonce) ||
    !isRecord(snapshot) ||
    Object.keys(snapshot).length !== 4 ||
    snapshot.nonce !== nonce ||
    snapshot.installerSpawns !== 1 ||
    typeof snapshot.installerPid !== "number" ||
    !Number.isSafeInteger(snapshot.installerPid) ||
    snapshot.installerPid <= 0
  ) {
    return undefined;
  }

  const source = cli.inputSourceMap?.sourcesContent?.[0]?.split("\n")[225];
  const callbacks = Object.entries(cli.fnMap).filter(
    ([, callback]) =>
      callback.loc.start.line === 226 &&
      callback.loc.start.column === 34 &&
      callback.loc.end?.line === 226 &&
      callback.loc.end.column === 48,
  );
  const hits = callbacks.length === 1 ? cli.f[callbacks[0]![0]] : undefined;
  let verdict: CreatorCallbackExitVerdict = "unknown";

  if (source === '  const onInterrupt = (): void => stop("SIGINT");') {
    if (hits === 0 && snapshot.write === "unobserved") verdict = "hook-unobserved";

    if (
      hits === 1 &&
      (snapshot.write === "predicate-refused" ||
        snapshot.write === "write-succeeded" ||
        snapshot.write === "write-threw")
    ) {
      verdict = snapshot.write;
    }
  }

  return { nonce, installerPid: snapshot.installerPid, verdict };
}

function installCreatorChildCapture(): void {
  const configuration = creatorChildConfiguration();
  const state: CreatorCaptureState = {
    ...(configuration ? { configuration } : {}),
    errors: [],
    capturedSources: [],
  };

  let captureErrorStage: CreatorCaptureErrorStage = "profile";
  let firstCaptureErrorStage: CreatorCaptureErrorStage | undefined;
  let sourceSetReason: CreatorSourceSetReason | undefined;
  let sourceSetIndex: number | undefined;

  function recordCaptureError(error: unknown): void {
    firstCaptureErrorStage ??= captureErrorStage;
    state.errors.push(error instanceof Error ? error.message : String(error));
  }

  if (!configuration) recordCaptureError("Creator CLI child configuration is missing or malformed");

  if (configuration) {
    try {
      state.profile = creatorProfileFromValue(
        JSON.parse(readFileSync(configuration.profilePath, "utf8")) as unknown,
        configuration.profilePath,
        configuration.runId,
        configuration.ownerId,
        configuration.outputDirectory,
      );

      captureErrorStage = "owner";

      if (
        state.profile.populationFingerprint !== configuration.populationFingerprint ||
        canonicalPath(configuration.expectedExecPath) !== canonicalPath(process.execPath) ||
        canonicalPath(configuration.expectedEntryPath) !==
          canonicalPath(resolve(repoPath, creatorCliSource.replaceAll("/", sep))) ||
        canonicalPath(configuration.expectedEntryRealPath) !==
          canonicalPath(realpathSync(configuration.expectedEntryPath))
      ) {
        throw new Error(
          "Creator CLI child configuration does not match its prepared owner profile",
        );
      }
    } catch (error) {
      recordCaptureError(error);
    }
  }

  process.once("exit", (naturalExitCode) => {
    const configuration = state.configuration;

    if (!configuration) return;

    let hitArtifactPath: string | undefined;
    let hitArtifactSha256: string | undefined;
    let callbackExit: CreatorCallbackExit | undefined;

    if (state.errors.length === 0 && state.profile) {
      try {
        captureErrorStage = "counter-store";
        const raw = Reflect.get(globalThis, coverageVariable) as
          | Record<string, CoverageFile>
          | undefined;

        if (!raw || !isRecord(raw)) {
          throw new Error("Creator CLI child has no ordinary coverage runtime counters");
        }

        const captured = new Map<string, CoverageFile>();
        const expectedSources = creatorInvocationSources(
          state.profile,
          configuration.expectedCommand,
        );
        const expectedPaths = new Set(expectedSources.map(({ path }) => canonicalPath(path)));

        for (const [index, prepared] of state.profile.sources.entries()) {
          captureErrorStage = "source-set";
          const expectedPath = canonicalPath(prepared.path);
          const records = Object.entries(raw).filter(
            ([path, coverage]) =>
              canonicalPath(path) === expectedPath || canonicalPath(coverage.path) === expectedPath,
          );

          if (!expectedPaths.has(expectedPath)) {
            if (records.length !== 0) {
              sourceSetReason = "unexpected";
              sourceSetIndex = index;
              throw new Error(`Creator CLI preflight unexpectedly reached ${prepared.source}`);
            }

            continue;
          }

          const record = records[0];

          if (
            records.length !== 1 ||
            !record ||
            canonicalPath(record[0]) !== expectedPath ||
            canonicalPath(record[1].path) !== expectedPath
          ) {
            sourceSetReason =
              records.length === 0 ? "missing" : records.length > 1 ? "duplicate" : "identity";
            sourceSetIndex = index;
            throw new Error(
              `Creator CLI child omitted, duplicated, or misidentified ${prepared.source}`,
            );
          }

          const coverage = record[1];

          captureErrorStage = "source-maps";
          const mapsMatch = matchesCreatorPreparedSource(coverage, prepared);

          if (mapsMatch) captureErrorStage = "source-hits";

          if (!mapsMatch || !hasCoverageHits(coverage)) {
            throw new Error(
              `Creator CLI child runtime maps, source identity, or genuine hits differ for ${prepared.source}`,
            );
          }

          captured.set(expectedPath, coverage);

          state.capturedSources.push(prepared.source);
        }

        captureErrorStage = "artifact-create";
        const coverage = Object.fromEntries(
          expectedSources.map((prepared) => {
            const record = captured.get(canonicalPath(prepared.path));

            if (!record) throw new Error(`Creator CLI child record is missing: ${prepared.source}`);

            return [record.path, record] as const;
          }),
        );
        const artifact = createCoverageArtifact({
          repoPath,
          kind: "hits",
          runId: state.profile.runId,
          ownerId: state.profile.ownerId,
          populationFingerprint: state.profile.populationFingerprint,
          sourcePopulation: state.profile.sourcePopulation,
          coverage,
        });

        captureErrorStage = "artifact-write";
        hitArtifactPath = writeCoverageFragment({
          directory: state.profile.outputDirectory,
          contextId: `${configuration.contextId}-hits`,
          pid: process.pid,
          threadId,
          repoPath,
          artifact,
          sourcePopulation: state.profile.sourcePopulation,
        });
        hitArtifactSha256 = sha256(readFileSync(hitArtifactPath));

        if (process.platform === "win32" && configuration.expectedCommand === "admitted") {
          const cli = captured.get(canonicalPath(configuration.expectedEntryPath));

          if (cli) {
            try {
              callbackExit = classifyCreatorCallbackExit(
                cli,
                Reflect.get(globalThis, Symbol.for("hesperia.creator.callback-exit")),
                process.env.HESPERIA_CREATOR_TEST_CONPTY_NONCE,
              );
            } catch {
              // An unreadable diagnostic must leave the checked child receipt usable.
            }
          }
        }
      } catch (error) {
        recordCaptureError(error);
      }
    }

    const receipt: CreatorChildReceipt & { readonly captureErrorStage?: CreatorCaptureErrorStage } =
      {
        format: "hesperia-creator-cli-capture",
        version: 1,
        runId: configuration.runId,
        ownerId: configuration.ownerId,
        populationFingerprint: configuration.populationFingerprint,
        contextId: configuration.contextId,
        invocationId: configuration.invocationId,
        parentPid: process.ppid,
        pid: process.pid,
        execPath: process.execPath,
        cwd: process.cwd(),
        processArgv: [...process.argv],
        bunArgv: [...Bun.argv],
        naturalExitCode,
        ...(callbackExit === undefined ? {} : { callbackExit }),
        capturedSources: [...state.capturedSources].sort(),
        captureErrors: [...state.errors],
        ...(firstCaptureErrorStage ? { captureErrorStage: firstCaptureErrorStage } : {}),
        ...(sourceSetReason === undefined || sourceSetIndex === undefined
          ? {}
          : { sourceSetReason, sourceSetIndex }),
        ...(hitArtifactPath ? { hitArtifactPath } : {}),
        ...(hitArtifactSha256 ? { hitArtifactSha256 } : {}),
      };

    try {
      writeFileSync(configuration.receiptPath, JSON.stringify(receipt), { flag: "wx" });
    } catch {}
  });
}

function matchesCreatorPreparedSource(
  actual: CoverageFile,
  prepared: CreatorCaptureProfileSource,
): boolean {
  return (
    actual.hash === prepared.runtimeHash &&
    actual._coverageSchema === prepared.runtimeSchema &&
    matchesPreparedHelperMaps(actual, prepared.seed)
  );
}

if (
  process.env[installedCliChildMarker] === "1" ||
  process.env[configuredPluginBuildChildMarker] === "1"
) {
  installChildCapture();
}

if (process.env[creatorCliChildMarker] === "1") installCreatorChildCapture();
