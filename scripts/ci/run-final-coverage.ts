import { createHash, randomUUID } from "node:crypto";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import {
  bindCoverageOwnerRun,
  coverageOwnerProfile,
  projectWorkerOwnerTestPaths,
  snapshotCoverageOwnerHits,
} from "./coverage-owner-launcher.ts";
import {
  createCoverageArtifact,
  createPlatformCoverageCapture,
  coverageProvenancePath,
  inventoryCoverageSources,
  mergeCoverageRuns,
  applyInstalledEditorHitCoverage,
  overlayPreparedInstalledEditorCoverage,
  validateInstalledEditorCoverageEvidence,
  relocateCoverageArtifact,
  seedCoverageSources,
  writeCoverageFragment,
  writeLcovReport,
  type CoverageArtifact,
  type CoverageMap,
  type CoverageFamilyId,
  type CoveragePlatform,
  type CoverageRunArtifacts,
  type PlatformCoverageFamilyRun,
  type InstalledEditorCoverageEvidence,
} from "./coverage-collector.ts";
import {
  coverageExecution,
  coverageFamilies,
  readCoverageGroups,
  writeCoverageGroup,
} from "./coverage-group-artifacts.ts";
import { browserCssCoverageReceiptNames } from "./browser-css-coverage-contract.ts";
import { checkCoverage } from "./check-coverage.ts";
import { editorLanguageServerCliLoadsFile } from "./coverage-editor-process.ts";
import { captureSaxeIntegrationCoverage } from "./check-saxe-integration-coverage.ts";

const repoPath = resolve(import.meta.dir, "../..");
const launcherPath = resolve(repoPath, "scripts/ci/coverage-owner-launcher.ts");
const outputRoot = resolve(repoPath, ".hesperia/coverage/final-runs");
const ordinaryTestRoots = [
  "tests/compiler",
  "tests/runtime",
  "tests/data",
  "tests/tooling",
  "tests/routing",
  "tests/editor",
  "tests/hosting",
  "tests/ci",
] as const;
const installedCliCoverageTest = "tests/package/check-installed.test.ts" as const;
const bunTestFile = /\.(?:test|spec)\.(?:[cm]?[jt]sx?)$/u;
const runIdentity = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;
const workerSeedFilename =
  /^tooling-project-worker_([0-9a-f-]{36})-project-worker-seed-\1-\d+-\d+-[0-9a-f-]{36}\.json$/u;

type FamilyId = "bun-tests-ordinary" | "project-worker-owner" | "browser-css" | "native-editor";

interface FamilySummary {
  readonly status: "completed" | "failed";
  readonly runId?: string;
  readonly outputDirectory?: string;
  readonly lcovPath?: string;
  readonly seedArtifacts?: number;
  readonly hitArtifacts?: number;
  readonly mergedSources?: number;
  readonly sourceCount?: number;
  readonly workerInvocations?: number;
  readonly error?: string;
  readonly [key: string]: unknown;
}

interface FamilyRun {
  readonly family: FamilyId;
  readonly summary: FamilySummary;
  readonly outputDirectory: string;
  readonly lcovPath: string;
  readonly artifacts: CoverageRunArtifacts;
  readonly workerEvidence?: {
    readonly path: string;
    readonly sha256: string;
  };
  readonly nativeProof?: {
    readonly path: string;
    readonly sha256: string;
    readonly summaryPath: string;
    readonly summarySha256: string;
    readonly runSummary: Record<string, unknown>;
  };
}

interface FinalSummary {
  readonly format: "hesperia-final-coverage-run";
  readonly version: 2;
  readonly status: "completed" | "failed";
  readonly acceptance?: "deferred-combined";
  readonly runId: string;
  readonly platform: string;
  readonly outputDirectory: string;
  readonly lcovPath?: string;
  readonly populationFingerprint?: string;
  readonly sourceCount?: number;
  readonly lineFound?: number;
  readonly lineHit?: number;
  readonly linePercent?: number;
  readonly functionFound?: number;
  readonly functionHit?: number;
  readonly functionPercent?: number;
  readonly runs: readonly Record<string, unknown>[];
  readonly error?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function canonicalPath(path: string): string {
  const absolute = resolve(path);

  return process.platform === "win32" ? absolute.toLowerCase() : absolute;
}

function parseJson(path: string, decode?: (bytes: Buffer) => unknown): unknown {
  try {
    return decode ? decode(readFileSync(path)) : JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`Malformed coverage evidence ${path}`, { cause: error });
  }
}

function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function installedEditorEvidenceFile(path: string, portablePath: string) {
  const bytes = readFileSync(path);

  return {
    path: portablePath,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    bytes: bytes.length,
  };
}

function copyInstalledEditorRun(
  inputRoot: string,
  aggregateRoot: string,
  aggregateRunId: string,
  execution: { readonly revision: string; readonly runId: string; readonly attempt: string },
): InstalledEditorCoverageEvidence {
  const inputRootStat = lstatSync(inputRoot);

  if (!inputRootStat.isDirectory() || inputRootStat.isSymbolicLink()) {
    throw new Error("Installed editor input root is not a regular directory");
  }

  const entries = readdirSync(inputRoot, { withFileTypes: true });
  const runs = entries.filter((entry) => entry.isDirectory() && runIdentity.test(entry.name));

  if (runs.length !== 1 || entries.length !== 1 || runs[0]!.isSymbolicLink()) {
    throw new Error("Installed editor input must contain exactly one original run directory");
  }

  const sourceDirectory = join(inputRoot, runs[0]!.name);
  const capturePath = join(sourceDirectory, "installed-editor-capture.json");
  const captureStat = lstatSync(capturePath);

  if (
    !captureStat.isFile() ||
    captureStat.isSymbolicLink() ||
    captureStat.size > 16 * 1024 * 1024
  ) {
    throw new Error("Installed editor capture is not a bounded regular file");
  }

  const capture = parseJson(capturePath);

  if (!isRecord(capture) || !isRecord(capture.fragments) || !isRecord(capture.receipts)) {
    throw new Error("Installed editor capture is malformed");
  }

  const expectedNames = [
    "installed-editor-capture.json",
    "installed-editor-exit.json",
    ...Object.keys(capture.fragments),
    "receipts",
  ].sort();
  const actualNames = readdirSync(sourceDirectory, { withFileTypes: true }).sort((left, right) =>
    left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
  );
  const receiptNames = Object.keys(capture.receipts).sort();
  const actualReceiptNames = readdirSync(join(sourceDirectory, "receipts"), {
    withFileTypes: true,
  }).sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));

  if (
    JSON.stringify(actualNames.map((entry) => entry.name)) !== JSON.stringify(expectedNames) ||
    actualNames.some(
      (entry) =>
        entry.isSymbolicLink() ||
        (entry.name === "receipts" ? !entry.isDirectory() : !entry.isFile()),
    ) ||
    JSON.stringify(actualReceiptNames.map((entry) => entry.name)) !==
      JSON.stringify(receiptNames) ||
    actualReceiptNames.some((entry) => !entry.isFile() || entry.isSymbolicLink())
  ) {
    throw new Error("Installed editor input contains missing, linked, or foreign files");
  }

  for (const entry of actualNames.filter((item) => item.isFile())) {
    const stat = lstatSync(join(sourceDirectory, entry.name));

    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16 * 1024 * 1024) {
      throw new Error(`Installed editor input file is not bounded: ${entry.name}`);
    }
  }

  for (const entry of actualReceiptNames) {
    const stat = lstatSync(join(sourceDirectory, "receipts", entry.name));

    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16 * 1024 * 1024) {
      throw new Error(`Installed editor receipt is not bounded: ${entry.name}`);
    }
  }

  const targetDirectory = join(aggregateRoot, "installed-editor", runs[0]!.name);

  mkdirSync(join(aggregateRoot, "installed-editor"));
  cpSync(sourceDirectory, targetDirectory, { recursive: true, errorOnExist: true, force: false });
  const prefix = `.hesperia/coverage/final-runs/${aggregateRunId}/installed-editor/${runs[0]!.name}`;
  const files: Record<string, ReturnType<typeof installedEditorEvidenceFile>> = {};

  for (const name of [...Object.keys(capture.fragments), ...Object.keys(capture.receipts)]) {
    files[name] = installedEditorEvidenceFile(
      join(targetDirectory, capture.fragments[name] ? name : `receipts/${name}`),
      `${prefix}/${capture.fragments[name] ? name : `receipts/${name}`}`,
    );
  }

  const captureEvidence = installedEditorEvidenceFile(
    join(targetDirectory, "installed-editor-capture.json"),
    `${prefix}/installed-editor-capture.json`,
  );
  const exitEvidence = installedEditorEvidenceFile(
    join(targetDirectory, "installed-editor-exit.json"),
    `${prefix}/installed-editor-exit.json`,
  );

  if (
    !isRecord(capture.execution) ||
    JSON.stringify(capture.execution) !== JSON.stringify(execution) ||
    typeof capture.runId !== "string" ||
    capture.runId !== runs[0]!.name ||
    typeof capture.driver !== "string" ||
    (process.platform !== "win32" && process.platform !== "linux")
  ) {
    throw new Error("Installed editor capture does not match this aggregate execution");
  }

  return {
    runId: capture.runId,
    driver: capture.driver,
    platform: process.platform as CoveragePlatform,
    execution,
    producerRepoPath: String(capture.producerRepoPath),
    populationFingerprint: String(capture.populationFingerprint),
    capture: captureEvidence,
    exit: exitEvidence,
    files,
    appliedSources: [],
  };
}

function ordinaryTestPaths(): readonly string[] {
  const tests = new Set<string>();
  const foundWorkerOwners = new Set<string>();
  const countByRoot = new Map<string, number>();

  for (const root of ordinaryTestRoots) {
    const absoluteRoot = resolve(repoPath, root);

    if (!existsSync(absoluteRoot) || !statSync(absoluteRoot).isDirectory()) {
      throw new Error(`Required ordinary coverage test owner is missing: ${root}`);
    }

    let rootCount = 0;

    const visit = (directory: string): void => {
      const entries = readdirSync(directory, { withFileTypes: true }).sort((left, right) =>
        left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
      );

      for (const entry of entries) {
        const path = join(directory, entry.name);

        if (entry.isDirectory()) {
          visit(path);

          continue;
        }

        if (!entry.isFile() || !bunTestFile.test(entry.name)) continue;

        const relativePath = relative(repoPath, path).split("\\").join("/");

        if ((projectWorkerOwnerTestPaths as readonly string[]).includes(relativePath)) {
          foundWorkerOwners.add(relativePath);

          continue;
        }

        tests.add(relativePath);

        rootCount += 1;
      }
    };

    visit(absoluteRoot);

    if (rootCount === 0) throw new Error(`Ordinary coverage test owner is empty: ${root}`);

    countByRoot.set(root, rootCount);
  }

  const installedCliTestPath = resolve(repoPath, installedCliCoverageTest);

  if (!existsSync(installedCliTestPath) || !statSync(installedCliTestPath).isFile()) {
    throw new Error(
      `Required ordinary coverage test owner is missing: ${installedCliCoverageTest}`,
    );
  }

  if (tests.has(installedCliCoverageTest)) {
    throw new Error(
      `Installed CLI coverage owner was already selected: ${installedCliCoverageTest}`,
    );
  }

  tests.add(installedCliCoverageTest);

  if (
    projectWorkerOwnerTestPaths.some((path) => !foundWorkerOwners.has(path)) ||
    projectWorkerOwnerTestPaths.some((path) => tests.has(path))
  ) {
    throw new Error("Ordinary coverage selection did not isolate every project-worker owner");
  }

  if (countByRoot.size !== ordinaryTestRoots.length || tests.size === 0) {
    throw new Error("Ordinary coverage test selection is incomplete");
  }

  return [...tests].sort();
}

function nativeEditorArguments(args: readonly string[]): readonly string[] {
  if (process.platform === "linux") {
    return [
      args[0] ?? process.env.VSCODE_CODE_PATH ?? "code",
      ...(args[1] === undefined ? [] : [args[1]]),
      "--verify=artifacts-and-native",
    ];
  }

  if (process.platform !== "win32") {
    throw new Error("Final native editor coverage supports only Windows and Linux");
  }

  const codePath = resolve(
    args[0] ??
      process.env.VSCODE_CODE_PATH ??
      join(process.env.LOCALAPPDATA ?? "", "Programs", "Microsoft VS Code", "Code.exe"),
  );

  return [codePath, ...(args[1] === undefined ? [] : [args[1]]), "--verify=artifacts-and-native"];
}

function completedSummary(stdout: string, stderr: string, family: FamilyId): FamilySummary {
  const completed: FamilySummary[] = [];
  const failures: FamilySummary[] = [];

  for (const line of stdout.split(/\r?\n/u)) {
    let value: unknown;

    try {
      value = JSON.parse(line);
    } catch {
      continue;
    }

    if (!isRecord(value)) continue;

    if (value.status === "completed") completed.push(value as unknown as FamilySummary);

    if (value.status === "failed") failures.push(value as unknown as FamilySummary);
  }

  for (const line of stderr.split(/\r?\n/u)) {
    let value: unknown;

    try {
      value = JSON.parse(line);
    } catch {
      continue;
    }

    if (isRecord(value) && value.status === "failed") {
      failures.push(value as unknown as FamilySummary);
    }
  }

  if (failures.length > 0) {
    throw new Error(
      `${family} coverage child reported failure: ${String(failures[0]!.error ?? "unknown error")}`,
    );
  }

  if (completed.length !== 1) {
    throw new Error(
      `${family} coverage child emitted ${completed.length} completed stdout summaries`,
    );
  }

  return completed[0]!;
}

function readArtifacts(
  family: FamilyId,
  runId: string,
  outputDirectory: string,
): CoverageArtifact[] {
  const requiredNames = new Set<string>(["lcov.info"]);
  const fixedNames = new Set<string>(requiredNames);

  if (family === "project-worker-owner") {
    fixedNames.add("worker-invocations.json");

    requiredNames.add("worker-invocations.json");
  }

  if (family === "browser-css") {
    for (const name of Object.values(browserCssCoverageReceiptNames)) {
      fixedNames.add(name);

      requiredNames.add(name);
    }
  }

  if (family === "native-editor") {
    for (const name of [
      "editor-capture-summary.json",
      "editor-coverage-config.json",
      "editor-result.json",
      "native-process-observation.json",
      "extension-host-start.json",
      "extension-host-exit.json",
      "extension-host-coverage.json",
      "language-server-start.json",
      "language-server-exit.json",
      "language-server-coverage.json",
      editorLanguageServerCliLoadsFile,
      "extension-host-deactivate-start.json",
      "extension-host-deactivate.json",
      "language-server-native-exit-ack.json",
      "extension-host-support-coverage.json",
      "language-server-support-coverage.json",
      "editor-coverage-support.json",
    ]) {
      fixedNames.add(name);

      requiredNames.add(name);
    }

    if (process.platform === "win32") {
      fixedNames.add("owner-native-admission.json");

      requiredNames.add("owner-native-admission.json");
    }
  }

  const entries = readdirSync(outputDirectory, { withFileTypes: true });

  if (entries.length === 0 || entries.some((entry) => !entry.isFile())) {
    throw new Error(`${family} coverage output is empty or contains a non-file entry`);
  }

  const names = new Set(entries.map((entry) => entry.name));

  for (const name of requiredNames) {
    if (!names.has(name)) throw new Error(`${family} coverage output is missing ${name}`);
  }

  const artifacts: CoverageArtifact[] = [];
  let sharedWorkerSeed:
    | { readonly body: Buffer; readonly value: Record<string, unknown> }
    | undefined;

  const decodeWorkerSeed = (bytes: Buffer, ownerId: string): unknown => {
    const prefix = Buffer.from(
      `{"format":"hesperia-coverage","version":2,"kind":"seed","runId":${JSON.stringify(runId)},"ownerId":${JSON.stringify(ownerId)},`,
    );

    if (!bytes.subarray(0, prefix.length).equals(prefix)) return JSON.parse(bytes.toString("utf8"));

    const body = bytes.subarray(prefix.length);

    if (sharedWorkerSeed?.body.equals(body)) return { ...sharedWorkerSeed.value, ownerId };

    const value: unknown = JSON.parse(bytes.toString("utf8"));

    // The round trip excludes duplicate keys and other spellings that JSON.parse normalizes.
    if (!sharedWorkerSeed && isRecord(value) && Buffer.from(JSON.stringify(value)).equals(bytes)) {
      sharedWorkerSeed = { body, value };
    }

    return value;
  };

  for (const entry of entries) {
    if (
      family === "native-editor" &&
      process.platform === "linux" &&
      /^native-process-trace\.\d+$/u.test(entry.name)
    ) {
      fixedNames.add(entry.name);

      continue;
    }

    if (fixedNames.has(entry.name)) continue;

    if (!entry.name.startsWith(`${runId}-`) || !entry.name.endsWith(".json")) {
      throw new Error(`${family} coverage output contains foreign evidence: ${entry.name}`);
    }

    const invocationId =
      family === "project-worker-owner"
        ? workerSeedFilename.exec(entry.name.slice(runId.length + 1))?.[1]
        : undefined;
    const value = parseJson(
      join(outputDirectory, entry.name),
      invocationId && runIdentity.test(invocationId)
        ? (bytes) => decodeWorkerSeed(bytes, `tooling-project-worker:${invocationId}`)
        : undefined,
    );

    if (
      !isRecord(value) ||
      value.format !== "hesperia-coverage" ||
      value.version !== 2 ||
      value.runId !== runId ||
      value.platform !== process.platform ||
      (value.kind !== "seed" && value.kind !== "hits") ||
      typeof value.ownerId !== "string" ||
      !value.ownerId
    ) {
      throw new Error(`${family} coverage artifact is malformed or foreign: ${entry.name}`);
    }

    artifacts.push(value as unknown as CoverageArtifact);
  }

  if (artifacts.length === 0)
    throw new Error(`${family} coverage output has no admitted artifacts`);

  return artifacts;
}

function readAggregateArtifacts(
  runId: string,
  outputDirectory: string,
  installedEditorRunId?: string,
): CoverageArtifact[] {
  let entries = readdirSync(outputDirectory, { withFileTypes: true });

  if (installedEditorRunId !== undefined) {
    const installedEditor = entries.find((entry) => entry.name === "installed-editor");

    if (!installedEditor?.isDirectory() || installedEditor.isSymbolicLink()) {
      throw new Error("Final coverage output is missing its installed editor evidence directory");
    }

    const installedRuns = readdirSync(join(outputDirectory, installedEditor.name), {
      withFileTypes: true,
    });
    const [installedRun] = installedRuns;

    if (
      installedRuns.length !== 1 ||
      installedRun?.name !== installedEditorRunId ||
      !installedRun.isDirectory() ||
      installedRun.isSymbolicLink()
    ) {
      throw new Error("Final coverage output contains foreign installed editor evidence");
    }

    entries = entries.filter((entry) => entry !== installedEditor);
  }

  if (entries.length === 0 || entries.some((entry) => !entry.isFile())) {
    throw new Error("Final coverage output is empty or contains a non-file entry");
  }

  const artifacts = entries.map((entry) => {
    if (!entry.name.startsWith(`${runId}-`) || !entry.name.endsWith(".json")) {
      throw new Error(`Final coverage output contains foreign evidence: ${entry.name}`);
    }

    const value = parseJson(join(outputDirectory, entry.name));

    if (
      !isRecord(value) ||
      value.format !== "hesperia-coverage" ||
      value.version !== 2 ||
      value.runId !== runId ||
      value.platform !== process.platform ||
      (value.kind !== "seed" && value.kind !== "hits") ||
      typeof value.ownerId !== "string" ||
      !value.ownerId
    ) {
      throw new Error(`Final coverage artifact is malformed or foreign: ${entry.name}`);
    }

    return value as unknown as CoverageArtifact;
  });

  if (
    artifacts.filter((artifact) => artifact.kind === "seed").length === 0 ||
    artifacts.filter((artifact) => artifact.kind === "hits").length === 0
  ) {
    throw new Error("Final coverage driver omitted its original seed or hit evidence");
  }

  return artifacts;
}

function workerReceiptProvenance(run: FamilyRun): {
  readonly path: string;
  readonly sha256: string;
} {
  const path = join(run.outputDirectory, "worker-invocations.json");

  return { path, sha256: sha256File(path) };
}

function validateNativeEditorEvidence(
  run: FamilyRun,
  expectedSources: readonly string[],
): FamilyRun["nativeProof"] {
  const summaryPath = join(run.outputDirectory, "editor-capture-summary.json");
  const proofPath = join(run.outputDirectory, "native-process-observation.json");
  const summary = parseJson(summaryPath);
  const proof = parseJson(proofPath);

  if (
    !isRecord(summary) ||
    summary.format !== "hesperia-editor-capture-summary" ||
    summary.version !== 1 ||
    summary.runId !== run.summary.runId ||
    summary.lcovPath !== run.lcovPath ||
    summary.sourceCount !== expectedSources.length ||
    !Number.isSafeInteger(summary.hostPid) ||
    Number(summary.hostPid) <= 0 ||
    !Number.isSafeInteger(summary.hostParentPid) ||
    Number(summary.hostParentPid) <= 0 ||
    !Number.isSafeInteger(summary.languageServerPid) ||
    Number(summary.languageServerPid) <= 0 ||
    !Number.isSafeInteger(summary.languageServerParentPid) ||
    Number(summary.languageServerParentPid) <= 0 ||
    summary.shutdownMethod !== "loaded-staged-extension-deactivate" ||
    summary.processGraph !== "extension-host -> Bun language-server"
  ) {
    throw new Error("The native editor coverage run is missing its original native-process proof");
  }

  const cliSummary = summary.languageServerCli;
  const cliBytes = readFileSync(join(run.outputDirectory, editorLanguageServerCliLoadsFile));
  const cliReceipt: unknown = JSON.parse(cliBytes.toString("utf8"));

  if (
    !isRecord(cliSummary) ||
    (cliSummary.profile !== "default" && cliSummary.profile !== "development") ||
    !Number.isSafeInteger(cliSummary.invocations) ||
    Number(cliSummary.invocations) <= 0 ||
    !isRecord(cliReceipt) ||
    cliReceipt.format !== "hesperia-editor-language-server-cli-loads" ||
    cliReceipt.version !== 1 ||
    cliReceipt.runId !== run.summary.runId ||
    cliReceipt.populationFingerprint !==
      run.artifacts.seeds.find((artifact) => artifact.population !== undefined)?.population
        ?.fingerprint ||
    cliReceipt.pid !== summary.languageServerPid ||
    cliReceipt.ppid !== summary.languageServerParentPid ||
    cliSummary.loadsSha256 !== createHash("sha256").update(cliBytes).digest("hex")
  ) {
    throw new Error("The native editor coverage run is missing its admitted CLI load proof");
  }

  if (process.platform === "linux") {
    const host = summary.extensionHostNativeGeneration;
    const server = summary.languageServerNativeGeneration;
    const gui = summary.codeGuiNativeGeneration;
    const populationFingerprint = run.artifacts.seeds.find(
      (artifact) => artifact.population !== undefined,
    )?.population?.fingerprint;

    if (
      !isRecord(proof) ||
      proof.format !== "hesperia-editor-linux-native-process-observation" ||
      proof.version !== 1 ||
      proof.platform !== "linux" ||
      proof.runId !== run.summary.runId ||
      proof.populationFingerprint !== populationFingerprint ||
      !isRecord(host) ||
      !isRecord(host.outcome) ||
      !isRecord(server) ||
      !isRecord(server.outcome) ||
      !isRecord(gui) ||
      !isRecord(gui.outcome) ||
      host.pid !== summary.hostPid ||
      server.pid !== summary.languageServerPid ||
      !isRecord(proof.codeGui) ||
      proof.codeGui.pid !== gui.pid ||
      proof.codeGui.procStarttimeTicks !== gui.procStarttimeTicks
    ) {
      throw new Error(
        "The native editor coverage run is missing its original Linux process observation",
      );
    }
  } else if (
    !isRecord(proof) ||
    proof.format !== "hesperia-editor-native-process-observation" ||
    proof.version !== 1 ||
    proof.runId !== run.summary.runId ||
    !Array.isArray(proof.events) ||
    typeof summary.hostNativeCreationTime !== "string" ||
    typeof summary.languageServerNativeCreationTime !== "string" ||
    summary.hostExitCode !== 0 ||
    summary.languageServerExitCode !== 0 ||
    !proof.events.some(
      (event) =>
        isRecord(event) &&
        event.pid === summary.hostPid &&
        event.exitObserved === true &&
        event.exitCode === 0,
    ) ||
    !proof.events.some(
      (event) =>
        isRecord(event) &&
        event.pid === summary.languageServerPid &&
        event.exitObserved === true &&
        event.exitCode === 0,
    )
  ) {
    throw new Error("The native editor coverage run is missing its original native-process proof");
  }

  return {
    path: proofPath,
    sha256: sha256File(proofPath),
    summaryPath,
    summarySha256: sha256File(summaryPath),
    runSummary: summary,
  };
}

function expectedRunDirectory(root: string, runId: string, outputDirectory: unknown): string {
  if (typeof outputDirectory !== "string" || !runIdentity.test(runId)) {
    throw new Error(
      "Coverage child summary has no valid original run identity or output directory",
    );
  }

  const expected = resolve(root, runId);
  const actual = resolve(outputDirectory);

  if (canonicalPath(expected) !== canonicalPath(actual) || basename(actual) !== runId) {
    throw new Error("Coverage child summary points outside its original run directory");
  }

  return actual;
}

/** @internal Observe completed reporter lines without changing the child streams. */
export function ordinaryCoverageProgress(
  selectedPaths: readonly string[],
  writeRecord: (record: Uint8Array) => number = (record) => writeSync(2, record),
): (
  stream: ReadableStream<Uint8Array<ArrayBuffer>>,
  channel?: "stdout" | "stderr",
) => ReadableStream<Uint8Array<ArrayBuffer>> {
  const selected = new Set(selectedPaths);
  const ansiSgr = new RegExp(String.raw`\x1b\[[0-9;]*m`, "gu");
  const cancellationRecord =
    /^HESPERIA_CREATOR_CANCEL_V1 (readyAttempt=[01] etx=(?:throw|one|absent|short) watchError=[01] deadline=[01] receipt=(?:absent|foreign|match) signal=(?:missing|seen|none) result=[01] failure=[01] cli=(?:absent|130|1|other) cliSettlement=(?:natural-130|natural-1|natural-other|signal-int|signal-other|rejected|direct-unobserved|unavailable) out=[01] err=[01] wrapper=(?:rejected|ok|other) terminal=(?:rejected|ok|other) closed=[01] handle=[01] closeError=[01] finish=[01] errors=(?:[0-9]|1[0-9]))$/u;
  const cancellationDetail =
    /^HESPERIA_CREATOR_CANCEL_V([234]) (.+) (signals=(?:unknown|[0-9]|many) outcome=(?:unknown|cancelled|failed|install-9|install-1|install-other) retirement=(?:unknown|complete|incomplete) fallback=(?:unknown|fired|saw-etx))(?: (consoleInput=(?:unknown|absent|processed|unprocessed)))?(?: (cliInterrupt=(?:unknown|observed-order-unknown|before-fallback-exit)))?$/u;
  const cancellationTitle =
    "cancels an explicit Elysia JSON install after the local postinstall starts";
  const cancellationFile = "tests/tooling/create-hesperia.test.ts";
  const cancellationMarker = /^\s*HESPERIA_CREATOR_CANCEL/u;
  const creatorArmMarker = /^\s*HESPERIA_CREATOR_ARM_PROBE/u;
  const creatorArmRecord =
    /^HESPERIA_CREATOR_ARM_PROBE (unknown|arm-unconfirmed|armed-missing|armed-rejected|armed-matched)(?: exit=(hook-unobserved|predicate-refused|write-succeeded|write-threw|unknown|exit-unavailable))?$/u;
  const creatorReceiptRefusal =
    /^error: Creator CLI coverage failed after natural child exit -?\d{1,10}: Creator CLI child capture receipt is missing, malformed, or stale \(([A-Za-z0-9]+)\)(?: \[stage=([a-z-]{1,24})\])?(?: \[source-set invocation=([1-9]|1[0-9]) command=(metadata|refused|admitted) sourceIndex=([0-4]) reason=(unexpected|missing|duplicate|identity)\])?$/u;
  const creatorCaptureStages = new Set([
    "profile",
    "owner",
    "counter-store",
    "source-set",
    "source-maps",
    "source-hits",
    "artifact-create",
    "artifact-write",
  ]);
  const creatorReceiptFields = new Set([
    "receiptRecord",
    "format",
    "version",
    "runId",
    "ownerId",
    "populationFingerprint",
    "contextId",
    "invocationId",
    "parentPid",
    "pid",
    "execPath",
    "cwd",
    "naturalExitCode",
    "processArgv",
    "bunArgv",
    "capturedSources",
    "captureErrorsShape",
    "captureErrors",
    "hitArtifactPath",
    "hitArtifactSha256",
  ]);
  const graphQLTestPath = "tests/data/graphql.integration.test.ts";
  const graphQLFilename = resolve(repoPath, graphQLTestPath).replaceAll("\\", "/");

  function graphQLFrame(line: string): string | undefined {
    const match = /^\s*at [^()]+ \((.+):([1-9]\d{0,8}):[1-9]\d{0,8}\)\s*$/u.exec(line);

    if (!match || match[1] !== graphQLFilename) return undefined;

    // A stored Error can point to its construction site, even when thrown later.
    return `graphql.integration.test.ts:${match[2]}`;
  }

  const supportMarker = "HESPERIA_SUPPORT_RESUME_V1 ";
  const routingMarker = "HESPERIA_ROUTING_PUBLIC_FLOWS_V1 ";
  const routingTestPath = "tests/tooling/routing-public-flows.test.ts";
  const routingPhases: readonly string[] = [
    "setup-start",
    "build-start",
    "build-verified",
    "build-written",
    "preview-start",
    "preview-ready",
    "driver-spawned",
    "driver-settled",
    "driver-verified",
    "coverage-written",
    "cleanup-start",
    "cleanup-done",
  ];
  const supportFields = [
    "serverBase",
    "stage",
    "initial",
    "readerSamples",
    "readerTruncated",
    "readerUnavailable",
    "subscriptionSamples",
    "subscriptionTruncated",
    "receiverAvailable",
    "receiverValue",
    "dom",
    "sameOutput",
  ];
  const sample = (value: unknown) =>
    value === "empty" ||
    value === "7" ||
    value === "8" ||
    value === "other" ||
    value === "unavailable";
  const samples = (value: unknown): value is string[] =>
    Array.isArray(value) && value.length <= 4 && value.every(sample);

  function supportObservation(raw: string): Record<string, unknown> | undefined {
    try {
      const value: unknown = JSON.parse(raw);

      if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
      const row = value as Record<string, unknown>;
      const keys = Object.keys(row);

      if (
        keys.length !== supportFields.length ||
        !supportFields.every((key, index) => key === keys[index]) ||
        (row.serverBase !== "committed" && row.serverBase !== "absent") ||
        (row.stage !== "adopting" && row.stage !== "settling" && row.stage !== "checking") ||
        !sample(row.initial) ||
        !samples(row.readerSamples) ||
        typeof row.readerTruncated !== "boolean" ||
        typeof row.readerUnavailable !== "boolean" ||
        (row.readerUnavailable && row.readerSamples.length !== 0) ||
        !samples(row.subscriptionSamples) ||
        typeof row.subscriptionTruncated !== "boolean" ||
        (row.receiverAvailable !== "yes" &&
          row.receiverAvailable !== "no" &&
          row.receiverAvailable !== "unavailable") ||
        !sample(row.receiverValue) ||
        !sample(row.dom) ||
        (row.sameOutput !== "yes" && row.sameOutput !== "no") ||
        JSON.stringify(row) !== raw
      )
        return undefined;

      return row;
    } catch {
      return undefined;
    }
  }

  let remaining = 512;
  let creatorRefusalReported = false;

  return (stream, channel) => {
    const buffer = Buffer.alloc(1024);
    let size = 0;
    let tooLong = false;
    let file: string | undefined;
    let groupEnd: string | undefined;
    let last: string | undefined;
    let observed = 0;
    let frameGroup = false;
    let routingPhaseIndex: number | undefined;
    let support: Record<string, unknown> | undefined;
    let supportSeen = false;
    let creatorCancellation: string | undefined;
    let creatorArmProbe: string | undefined;
    let creatorCallbackExit: string | undefined;
    let previousCancellationV4 = false;
    let cancellationRefused = false;
    let cancellationScopeLost = false;
    const frames: string[] = [];
    let clipped = false;

    function resetEvidence(): void {
      creatorCancellation = undefined;
      creatorArmProbe = undefined;
      creatorCallbackExit = undefined;
      previousCancellationV4 = false;
      cancellationRefused = false;
      support = undefined;
      supportSeen = false;
      frames.length = 0;
      clipped = false;
    }

    function report(
      phase: "file" | "progress" | "failure" | "file-end" | "creator-refusal" | "routing-phase",
      detail?: string,
      creatorCaptureStage?: string,
      creatorSourceSet?: {
        invocation: number;
        command: string;
        sourceIndex: number;
        reason: string;
      },
    ): void {
      if (remaining === 0 || file === undefined) return;

      remaining--;

      const record = Buffer.from(
        JSON.stringify({
          ordinaryCoverageProgress: phase,
          file,
          observed,
          last: detail === undefined ? last : undefined,
          creatorCancellation: phase === "failure" ? creatorCancellation : undefined,
          creatorArmProbe: phase === "failure" && creatorCancellation ? creatorArmProbe : undefined,
          creatorCallbackExit:
            phase === "failure" && creatorCancellation ? creatorCallbackExit : undefined,
          creatorReceiptField: phase === "creator-refusal" ? detail : undefined,
          creatorCaptureStage: phase === "creator-refusal" ? creatorCaptureStage : undefined,
          creatorSourceSet: phase === "creator-refusal" ? creatorSourceSet : undefined,
          routingPhase: phase === "routing-phase" ? detail : undefined,
          ...(phase === "failure" && frameGroup && support ? { support } : {}),
          ...(phase === "failure" &&
          frameGroup &&
          (file === graphQLTestPath ||
            (last?.includes("ordinary generated ") &&
              (last.includes("Query") || last.includes("Feed"))))
            ? { frames, clipped }
            : {}),
        })
          .replaceAll("##[", "\\u0023\\u0023[")
          .replaceAll("::", "\\u003a\\u003a") + "\n",
      );

      try {
        if (writeRecord(record) !== record.length) remaining = 0;
      } catch {
        // A closed log sink must not affect the original child or its result.
        remaining = 0;
      }
    }

    function handleLine(line: string): void {
      const followsV4 = previousCancellationV4;

      previousCancellationV4 = false;

      const group = /^(::group::|##\[group\])(.+):$/u.exec(line);
      const path = group?.[2]?.replaceAll("\\", "/");

      if (group && path !== undefined) {
        cancellationScopeLost = false;
        file = selected.has(path) ? path : undefined;
        groupEnd = group[1] === "::group::" ? "::endgroup::" : "##[endgroup]";
        last = undefined;
        observed = 0;
        frameGroup =
          file === "tests/compiler/conditional-capture.test.ts" || file === graphQLTestPath;
        routingPhaseIndex = file === routingTestPath ? -1 : undefined;
        resetEvidence();
        report("file");

        return;
      }

      if (line === groupEnd) {
        report("file-end");
        frameGroup = false;
        routingPhaseIndex = undefined;
        resetEvidence();
        file = undefined;
        groupEnd = undefined;

        return;
      }

      if (file === undefined) return;

      if (routingPhaseIndex !== undefined && observed === 0 && line.startsWith(routingMarker)) {
        const next = routingPhases.indexOf(line.slice(routingMarker.length));

        if (next > routingPhaseIndex && (next === 0 || routingPhaseIndex >= 0)) {
          routingPhaseIndex = next;

          report("routing-phase", routingPhases[next]!);
        }

        return;
      }

      const displayed = line.replaceAll(ansiSgr, "");

      if (/^\s*(?:::(?:end)?group::|##\[(?:end)?group\])/iu.test(displayed)) {
        cancellationScopeLost = true;
        creatorCancellation = undefined;
      }

      if (file === cancellationFile && creatorArmMarker.test(displayed)) {
        creatorArmProbe = undefined;
        creatorCallbackExit = undefined;

        const match = creatorArmRecord.exec(line);
        const probe = match?.[1];
        const exitProbe = match?.[2];
        const interruptUnknown = creatorCancellation?.endsWith("cliInterrupt=unknown");

        if (
          channel === "stderr" &&
          observed === 8 &&
          !cancellationScopeLost &&
          followsV4 &&
          creatorCancellation !== undefined &&
          line === displayed &&
          size + 1 <= 512 &&
          probe !== undefined &&
          (probe === "unknown" ||
            (creatorCancellation.includes("receipt=match ") &&
              creatorCancellation.includes("result=1 failure=0 ") &&
              creatorCancellation.includes("cliSettlement=natural-") &&
              (probe !== "armed-matched" || !interruptUnknown) &&
              (probe !== "armed-missing" || interruptUnknown)))
        ) {
          creatorArmProbe = probe;

          if (
            exitProbe === "exit-unavailable" ||
            exitProbe === "unknown" ||
            (creatorCancellation.includes("receipt=match ") &&
              creatorCancellation.includes("result=1 failure=0 ") &&
              creatorCancellation.includes("cliSettlement=natural-") &&
              (exitProbe === "write-succeeded" || interruptUnknown))
          ) {
            creatorCallbackExit = exitProbe;
          }
        }

        return;
      }

      if (file === cancellationFile && cancellationMarker.test(displayed)) {
        if (
          channel === "stderr" &&
          observed === 8 &&
          !cancellationScopeLost &&
          !cancellationRefused &&
          creatorCancellation === undefined &&
          line === displayed &&
          size + 1 <= 512
        ) {
          const detail = cancellationDetail.exec(line);
          const consoleInput = detail?.[4];
          const cliInterrupt = detail?.[5];
          const versionMatches =
            detail === null ||
            (detail[1] === "2"
              ? consoleInput === undefined && cliInterrupt === undefined
              : consoleInput !== undefined && (detail[1] === "4") === (cliInterrupt !== undefined));
          const candidate = cancellationRecord.exec(
            detail ? "HESPERIA_CREATOR_CANCEL_V1 " + detail[2] : line,
          )?.[1];

          if (
            candidate !== undefined &&
            versionMatches &&
            (candidate.includes("receipt=match ") ||
              /receipt=(?:foreign|absent) signal=missing result=0 failure=0 cli=absent cliSettlement=unavailable out=0 err=0 /u.test(
                candidate,
              ))
          ) {
            if (!detail) {
              creatorCancellation = candidate;
            } else {
              const evidence = detail[3]!;
              const signalsMatch =
                (candidate.includes("signal=missing ") &&
                  evidence.startsWith("signals=unknown ")) ||
                (candidate.includes("signal=none ") && evidence.startsWith("signals=0 ")) ||
                (candidate.includes("signal=seen ") && /^signals=(?:[1-9]|many) /u.test(evidence));
              const resultMatches =
                candidate.includes("result=1 failure=0 ") &&
                (candidate.includes("cli=130 cliSettlement=natural-130 ") ||
                  candidate.includes("cli=1 cliSettlement=natural-1 ") ||
                  candidate.includes("cli=other cliSettlement=natural-other ") ||
                  /cli=(?:130|1|other) cliSettlement=direct-unobserved /u.test(candidate));
              // Stream and receipt checks can refuse a result after natural settlement.
              const refusalMatches =
                candidate.includes("result=0 failure=1 cli=absent ") &&
                candidate.includes("out=0 err=0 ");
              const receiptMatches =
                !candidate.includes("receipt=match ") ||
                (!candidate.includes("signal=missing ") && (resultMatches || refusalMatches));
              const outcomeMatches =
                evidence.includes("outcome=unknown retirement=unknown ") ||
                (candidate.includes("receipt=match ") &&
                  candidate.includes("result=1 failure=0 ") &&
                  !evidence.includes("retirement=unknown ") &&
                  (evidence.includes("outcome=cancelled ")
                    ? candidate.includes("cli=130 cliSettlement=natural-130 ")
                    : candidate.includes("cli=1 cliSettlement=natural-1 ") &&
                      !evidence.includes("outcome=unknown ")));
              const fallbackMatches =
                !evidence.endsWith("fallback=saw-etx") ||
                candidate.startsWith("readyAttempt=1 etx=one ");

              const consoleMatches =
                consoleInput === undefined ||
                consoleInput === "consoleInput=unknown" ||
                candidate.includes("receipt=match ");
              const interruptMatches =
                cliInterrupt === undefined ||
                cliInterrupt === "cliInterrupt=unknown" ||
                (candidate.includes("receipt=match ") &&
                  candidate.includes("cliSettlement=natural-") &&
                  resultMatches &&
                  (cliInterrupt !== "cliInterrupt=before-fallback-exit" ||
                    evidence.endsWith("fallback=saw-etx")));

              if (
                signalsMatch &&
                receiptMatches &&
                outcomeMatches &&
                fallbackMatches &&
                consoleMatches &&
                interruptMatches
              ) {
                creatorCancellation =
                  candidate +
                  " " +
                  evidence +
                  (consoleInput === undefined ? "" : " " + consoleInput) +
                  (cliInterrupt === undefined ? "" : " " + cliInterrupt);
              }
            }
          }

          cancellationRefused = creatorCancellation === undefined;
          previousCancellationV4 = !cancellationRefused && detail?.[1] === "4";
        } else {
          creatorCancellation = undefined;
          cancellationRefused = true;
        }

        return;
      }

      if (frameGroup && file !== graphQLTestPath && displayed.startsWith(supportMarker)) {
        support =
          !supportSeen && size + 1 <= 512 && line === displayed
            ? supportObservation(line.slice(supportMarker.length))
            : undefined;
        supportSeen = true;
        return;
      }

      if (file === "tests/tooling/create-hesperia.test.ts" && !creatorRefusalReported) {
        const receipt = creatorReceiptRefusal.exec(displayed);
        const field = receipt?.[1];
        const stage = receipt?.[2];

        if (
          field !== undefined &&
          creatorReceiptFields.has(field) &&
          (stage === undefined || (field === "captureErrors" && creatorCaptureStages.has(stage))) &&
          (receipt?.[3] === undefined || (field === "captureErrors" && stage === "source-set"))
        ) {
          const sourceSet = receipt?.[3]
            ? {
                invocation: Number(receipt[3]),
                command: receipt[4]!,
                sourceIndex: Number(receipt[5]),
                reason: receipt[6]!,
              }
            : undefined;

          creatorRefusalReported = true;
          report("creator-refusal", field, stage, sourceSet);
          return;
        }
      }

      const result = /^(\((?:pass|fail|skip|todo)\)|[✓✗»✎]) (.+)$/u.exec(displayed);

      if (!result) {
        if (/^\s*(?:\((?:pass|fail|skip|todo)\)|[✓✗»✎])/u.test(displayed)) {
          cancellationScopeLost = true;
          creatorCancellation = undefined;
        }

        if (frameGroup && /^\s*at /u.test(displayed)) {
          const normalized = displayed.replaceAll("\\", "/");
          const frame =
            file === graphQLTestPath
              ? graphQLFrame(normalized)
              : /(?:^|\/)((?:runtime\/(?:host|resume|async|components|structure|progressive-server)\.js|data\/(?:query|query-result|feed)\.js|server-render\.ts|conditional-capture\.test\.ts|app\.tsx\.mjs):\d{1,9}:\d{1,9})\)?\s*$/u.exec(
                  normalized,
                )?.[1];

          if (frame && !frames.includes(frame)) {
            if (frames.length < 6) frames.push(frame);
            else clipped = true;
          }
        }

        return;
      }

      const title = result[2]!.replace(/ \[\d+(?:\.\d+)?(?:ms|s)\]$/u, "");

      if (title !== cancellationTitle || cancellationScopeLost) creatorCancellation = undefined;

      if (support) {
        const expected =
          support.serverBase === "absent"
            ? "a page adopts the existing Support Channel and leaves it live after unmount"
            : "an already active empty Support call keeps its absence over a committed server value";

        if (title !== expected) support = undefined;
      }

      observed++;
      last = displayed.slice(0, 256);

      if (result[1] === "(fail)" || result[1] === "✗") report("failure");
      else if (observed % 16 === 0) report("progress");

      resetEvidence();
    }

    return stream.pipeThrough(
      new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
        transform(chunk, controller) {
          controller.enqueue(chunk);

          if (remaining === 0) return;

          const bytes = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);

          let from = 0;

          while (from < bytes.length && remaining > 0) {
            const newline = bytes.indexOf(10, from);
            const end = newline === -1 ? bytes.length : newline;

            if (!tooLong && size + end - from <= buffer.length) {
              bytes.copy(buffer, size, from, end);
              size += end - from;
            } else if (!tooLong) {
              tooLong = true;
              routingPhaseIndex = undefined;
              cancellationScopeLost = true;
              creatorCancellation = undefined;

              if (frameGroup) {
                // A discarded line may end a test. Clear pending observations before continuing.
                resetEvidence();
                clipped = true;

                // A discarded group header also invalidates the file until a fresh header.
                const prefixLength = 9;

                if (size < prefixLength) bytes.copy(buffer, size, from, from + prefixLength - size);

                const prefix = buffer.toString("utf8", 0, prefixLength);

                if (prefix === "::group::" || prefix === "##[group]") frameGroup = false;
              }
            }

            if (newline === -1) break;
            if (!tooLong) handleLine(buffer.toString("utf8", 0, size).replace(/\r$/u, ""));

            size = 0;
            tooLong = false;
            from = newline + 1;
          }
        },
      }),
    );
  };
}

async function runFamily(options: {
  readonly family: FamilyId;
  readonly driver: string;
  readonly outputRoot: string;
  readonly arguments: readonly string[];
  readonly expectedSources: readonly string[];
}): Promise<FamilyRun> {
  const childEnvironment: Record<string, string | undefined> = { ...process.env };

  for (const key of Object.keys(childEnvironment)) {
    if (
      key.startsWith("HESPERIA_COVERAGE_") ||
      key.startsWith("HESPERIA_BROWSER_COVERAGE_") ||
      key.startsWith("HESPERIA_EDITOR_COVERAGE_")
    ) {
      delete childEnvironment[key];
    }
  }

  delete childEnvironment.BUN_OPTIONS;
  delete childEnvironment.NODE_OPTIONS;

  const child = Bun.spawn(
    [process.execPath, launcherPath, options.driver, "--", ...options.arguments],
    {
      cwd: repoPath,
      env: childEnvironment,
      stdin: "inherit",
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const progress =
    options.family === "bun-tests-ordinary" && process.env.GITHUB_ACTIONS === "true"
      ? ordinaryCoverageProgress(options.arguments)
      : undefined;
  const [status, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(progress ? progress(child.stdout) : child.stdout).text(),
    new Response(progress ? progress(child.stderr, "stderr") : child.stderr).text(),
  ]);

  if (stdout) process.stderr.write(stdout);

  if (stderr) process.stderr.write(stderr);

  if (status !== 0 && Bun.argv[2] === "--group") {
    const bundlePath = resolve(repoPath, ".hesperia/coverage/group-artifact");

    mkdirSync(bundlePath);

    writeFileSync(
      join(bundlePath, "coverage-group-failure.json"),
      JSON.stringify({
        status: "failed",
        family: options.family,
        platform: process.platform,
        execution: coverageExecution(),
        exitCode: status,
      }),
      { flag: "wx" },
    );

    writeFileSync(join(bundlePath, "stdout.log"), stdout, { flag: "wx" });

    writeFileSync(join(bundlePath, "stderr.log"), stderr, { flag: "wx" });

    for (const line of `${stdout}\n${stderr}`.split(/\r?\n/u)) {
      let value: unknown;

      try {
        value = JSON.parse(line);
      } catch {
        continue;
      }

      if (!isRecord(value) || value.status !== "failed" || typeof value.runId !== "string")
        continue;

      const directory = expectedRunDirectory(
        options.outputRoot,
        value.runId,
        value.outputDirectory,
      );

      if (existsSync(directory) && statSync(directory).isDirectory()) {
        cpSync(directory, join(bundlePath, "failed-run", value.runId), {
          recursive: true,
          errorOnExist: true,
          force: false,
        });
      }
    }
  }

  if (status !== 0) throw new Error(`${options.family} coverage child exited with code ${status}`);

  return admitFamily({
    family: options.family,
    summary: completedSummary(stdout, stderr, options.family),
    outputRoot: options.outputRoot,
    expectedSources: options.expectedSources,
  });
}

function admitFamily(options: {
  readonly family: FamilyId;
  readonly summary: FamilySummary;
  readonly outputRoot: string;
  readonly expectedSources: readonly string[];
  readonly imported?: { readonly producerRepoPath: string; readonly outputDirectory: string };
}): FamilyRun {
  const summary = options.summary;

  if (summary.status !== "completed" || !summary.runId) {
    throw new Error(`${options.family} coverage child did not complete its original run`);
  }

  const originalDirectory = expectedRunDirectory(
    options.outputRoot,
    summary.runId,
    summary.outputDirectory,
  );
  const outputDirectory = options.imported?.outputDirectory ?? originalDirectory;
  const lcovPath = resolve(originalDirectory, "lcov.info");
  const localLcovPath = resolve(outputDirectory, "lcov.info");

  if (
    typeof summary.lcovPath !== "string" ||
    canonicalPath(summary.lcovPath) !== canonicalPath(lcovPath) ||
    !existsSync(localLcovPath) ||
    !statSync(localLcovPath).isFile()
  ) {
    throw new Error(`${options.family} coverage child omitted its original family report`);
  }

  const originals = readArtifacts(options.family, summary.runId, outputDirectory);
  const artifacts = options.imported
    ? originals.map((artifact) =>
        relocateCoverageArtifact(artifact, options.imported!.producerRepoPath, repoPath),
      )
    : originals;
  const seeds = artifacts.filter((artifact) => artifact.kind === "seed");
  const fragments = artifacts.filter((artifact) => artifact.kind === "hits");

  if (seeds.length === 0 || fragments.length === 0) {
    throw new Error(`${options.family} coverage child omitted seed or hit artifacts`);
  }

  if (
    (options.family === "bun-tests-ordinary" || options.family === "project-worker-owner") &&
    (summary.seedArtifacts !== seeds.length ||
      summary.hitArtifacts !== fragments.length ||
      summary.mergedSources !== options.expectedSources.length)
  ) {
    throw new Error("Bun coverage child summary does not match its admitted original artifacts");
  }

  if (options.family === "bun-tests-ordinary" && summary.workerInvocations !== undefined) {
    throw new Error("Ordinary Bun coverage unexpectedly includes the isolated worker owner");
  }

  if (
    options.family === "project-worker-owner" &&
    (!Number.isSafeInteger(summary.workerInvocations) || Number(summary.workerInvocations) <= 0)
  ) {
    throw new Error("Project worker coverage omitted its original invocation count");
  }

  if (options.family === "browser-css" && summary.sourceCount !== options.expectedSources.length) {
    throw new Error("Browser CSS coverage child omitted the complete original source population");
  }

  return {
    family: options.family,
    summary,
    outputDirectory,
    lcovPath,
    artifacts: {
      family: options.family,
      runId: summary.runId,
      platform: process.platform,
      seeds,
      fragments,
    },
  };
}

function runProvenance(run: FamilyRun): Record<string, unknown> {
  return {
    family: run.family,
    runId: run.artifacts.runId,
    platform: run.artifacts.platform,
    outputDirectory: run.outputDirectory,
    lcovPath: run.lcovPath,
    ...(run.family === "project-worker-owner" && run.workerEvidence
      ? {
          workerInvocations: run.summary.workerInvocations,
          workerReceiptPath: run.workerEvidence.path,
          workerReceiptSha256: run.workerEvidence.sha256,
        }
      : {}),
    ...(run.nativeProof
      ? {
          nativeProofPath: run.nativeProof.path,
          nativeProofSha256: run.nativeProof.sha256,
          nativeRunSummary: run.nativeProof.runSummary,
        }
      : {}),
  };
}

function platformRunProvenance(run: FamilyRun, repoPath: string): PlatformCoverageFamilyRun {
  const base = {
    family: run.family as CoverageFamilyId,
    runId: run.artifacts.runId,
    platform: run.artifacts.platform as CoveragePlatform,
  };

  if (run.family === "project-worker-owner") {
    if (!run.workerEvidence || !Number.isSafeInteger(run.summary.workerInvocations)) {
      throw new Error("Platform capture omitted its admitted project-worker provenance");
    }

    return {
      ...base,
      workerEvidence: {
        invocations: Number(run.summary.workerInvocations),
        path: coverageProvenancePath(run.workerEvidence.path, repoPath),
        sha256: run.workerEvidence.sha256,
      },
    };
  }

  if (run.family === "native-editor") {
    if (!run.nativeProof) {
      throw new Error("Platform capture omitted its admitted native-editor provenance");
    }

    return {
      ...base,
      nativeEvidence: {
        summaryPath: coverageProvenancePath(run.nativeProof.summaryPath, repoPath),
        summarySha256: run.nativeProof.summarySha256,
        observationPath: coverageProvenancePath(run.nativeProof.path, repoPath),
        observationSha256: run.nativeProof.sha256,
        summary: Object.fromEntries(
          Object.entries(run.nativeProof.runSummary).filter(
            ([key]) => key !== "codePath" && key !== "lcovPath",
          ),
        ),
      },
    };
  }

  return base;
}

async function main(): Promise<void> {
  let runId: string | undefined;
  let outputDirectory: string | undefined;
  let outputDirectoryCreated = false;
  let familyRuns: FamilyRun[] = [];
  let installedEditorEvidence: InstalledEditorCoverageEvidence | undefined;
  let preparedInstalledEditor:
    | { readonly coverage: CoverageMap; readonly evidence: InstalledEditorCoverageEvidence }
    | undefined;

  try {
    if (!coverageOwnerProfile("driver")) {
      throw new Error("Final coverage must run through the coverage owner launcher");
    }

    const args = Bun.argv.slice(2);
    const group = args[0] === "--group" ? args[1] : undefined;
    const aggregateRoot = args[0] === "--aggregate" ? args[1] : undefined;
    const installedEditorIndex = args.indexOf("--installed-editor");
    const installedEditorRoot =
      installedEditorIndex >= 0 ? args[installedEditorIndex + 1] : undefined;

    if (
      (args[0] === "--group" && !coverageFamilies.includes(group as FamilyId)) ||
      (args[0] === "--aggregate" &&
        (!aggregateRoot ||
          (args.length !== 2 && args.length !== 4) ||
          (args.length === 4 && (args[2] !== "--installed-editor" || !installedEditorRoot)))) ||
      (installedEditorIndex >= 0 && (args[0] !== "--aggregate" || installedEditorIndex !== 2))
    ) {
      throw new Error(
        "Usage: run-final-coverage.ts --group <coverage-family> [Code launcher] [version] | --aggregate <group-bundle-root>",
      );
    }

    const editorArguments = group ? args.slice(2) : aggregateRoot ? [] : args;

    if (editorArguments.length > 2) {
      throw new Error(
        "Usage: bun run scripts/ci/run-final-coverage.ts [Code launcher] [expected-version-prefix]",
      );
    }

    const editorDriverArguments =
      !aggregateRoot && (!group || group === "native-editor")
        ? nativeEditorArguments(editorArguments)
        : [];
    const ordinaryTests = ordinaryTestPaths();
    const expectedSources = inventoryCoverageSources(repoPath);
    const execution = group || aggregateRoot ? coverageExecution() : undefined;

    if (!group) {
      runId = randomUUID();
      outputDirectory = resolve(outputRoot, runId);

      mkdirSync(outputRoot, { recursive: true });

      mkdirSync(outputDirectory);

      outputDirectoryCreated = true;

      if (readdirSync(outputDirectory).length !== 0) {
        throw new Error("New final coverage run directory was not empty");
      }

      if (installedEditorRoot) {
        if (!execution)
          throw new Error("Installed editor evidence requires a hosted aggregate execution");

        installedEditorEvidence = copyInstalledEditorRun(
          resolve(repoPath, installedEditorRoot),
          outputDirectory,
          runId,
          execution,
        );
      }
    }

    const familyDefinitions = [
      {
        family: "bun-tests-ordinary" as const,
        driver: "scripts/ci/run-coverage.ts",
        outputRoot: resolve(repoPath, ".hesperia/coverage/runs"),
        arguments: ordinaryTests,
        expectedSources,
      },
      {
        family: "project-worker-owner" as const,
        driver: "scripts/ci/run-coverage.ts",
        outputRoot: resolve(repoPath, ".hesperia/coverage/runs"),
        arguments: [...projectWorkerOwnerTestPaths],
        expectedSources,
      },
      {
        family: "browser-css" as const,
        driver: "scripts/ci/run-browser-css-coverage.ts",
        outputRoot: resolve(repoPath, ".hesperia/coverage/browser-css-runs"),
        arguments: [],
        expectedSources,
      },
      {
        family: "native-editor" as const,
        driver: "scripts/ci/run-editor-coverage.ts",
        outputRoot: resolve(repoPath, ".hesperia/ec"),
        arguments: editorDriverArguments,
        expectedSources,
      },
    ];

    const importedGroups = aggregateRoot
      ? readCoverageGroups({
          repoPath,
          bundleRoot: resolve(repoPath, aggregateRoot),
          execution: execution!,
        })
      : undefined;

    for (const definition of familyDefinitions.filter(
      (definition) => !group || definition.family === group,
    )) {
      const imported = importedGroups?.find((candidate) => candidate.family === definition.family);
      let run = imported
        ? admitFamily({
            family: definition.family,
            summary: imported.summary as FamilySummary,
            outputRoot: resolve(
              imported.producerRepoPath,
              relative(repoPath, definition.outputRoot),
            ),
            expectedSources,
            imported,
          })
        : await runFamily(definition);

      if (familyRuns.some((previous) => previous.artifacts.runId === run.artifacts.runId)) {
        throw new Error(
          `Coverage families reused an original run identity: ${run.artifacts.runId}`,
        );
      }

      if (imported) {
        const originalSupport = readAggregateArtifacts(
          run.artifacts.runId,
          imported.supportDirectory,
        );
        const profile = coverageOwnerProfile("driver")!;
        const expectedSupportSources = profile.sources
          .map((source) => (process.platform === "win32" ? source.toLowerCase() : source))
          .sort();
        const population = run.artifacts.seeds.find((artifact) => artifact.population)?.population;

        if (
          !population ||
          originalSupport.length !== 2 ||
          originalSupport.some(
            (artifact) =>
              artifact.ownerId !== profile.ownerId ||
              artifact.populationFingerprint !== population.fingerprint ||
              JSON.stringify(artifact.ownerFiles.map((file) => file.sources[0]).sort()) !==
                JSON.stringify(expectedSupportSources),
          )
        ) {
          throw new Error("Imported coverage group omitted its original wrapper support ownership");
        }

        const support = originalSupport.map((artifact) =>
          relocateCoverageArtifact(artifact, imported.producerRepoPath, repoPath),
        );

        run = {
          ...run,
          artifacts: {
            ...run.artifacts,
            seeds: [
              ...run.artifacts.seeds,
              ...support.filter((artifact) => artifact.kind === "seed"),
            ],
            fragments: [
              ...run.artifacts.fragments,
              ...support.filter((artifact) => artifact.kind === "hits"),
            ],
          },
        };
      }

      if (run.family === "project-worker-owner") {
        run = { ...run, workerEvidence: workerReceiptProvenance(run) };
      }

      if (run.family === "native-editor") {
        run = { ...run, nativeProof: validateNativeEditorEvidence(run, expectedSources) };
      }

      familyRuns.push(run);

      process.stderr.write(
        `${run.family} coverage completed with original run ${run.artifacts.runId}\n`,
      );
    }

    if (!aggregateRoot && (!group || group === "bun-tests-ordinary")) {
      const report = await captureSaxeIntegrationCoverage(repoPath);

      if (!report.supportedFive.floorPassed) {
        throw new Error("Saxe integration coverage is below its supported-mode floor");
      }
    }

    if (group) {
      const run = familyRuns[0]!;
      const bundlePath = resolve(repoPath, ".hesperia/coverage/group-artifact");

      writeCoverageGroup({
        repoPath,
        bundlePath,
        family: run.family,
        runId: run.artifacts.runId,
        outputDirectory: run.outputDirectory,
        summary: run.summary,
        execution: execution!,
        captureSupport: (directory) => {
          const population = run.artifacts.seeds.find(
            (artifact) => artifact.population,
          )?.population;

          if (!population)
            throw new Error("Coverage group omitted its original full population seed");

          mkdirSync(outputRoot, { recursive: true });

          mkdirSync(directory);

          bindCoverageOwnerRun({
            runId: run.artifacts.runId,
            outputDirectory: directory,
            population,
          });

          snapshotCoverageOwnerHits("driver");
        },
      });

      console.log(
        JSON.stringify({
          status: "completed",
          family: group,
          runId: run.artifacts.runId,
          bundlePath,
        }),
      );

      return;
    }

    if (familyRuns.length !== 4) {
      throw new Error("Final coverage did not complete all four source owners");
    }

    const finalRun = await mergeCoverageRuns({
      repoPath,
      expectedSources,
      runs: familyRuns.map((run) => run.artifacts),
      capture: async ({ population: admittedPopulation, coverage: preSupportCoverage }) => {
        if (preSupportCoverage.files().length !== admittedPopulation.files.length) {
          throw new Error("Pre-support coverage does not match the complete admitted population");
        }

        const preSupportLcovPath = join(outputDirectory!, `.coverage-pre-support-${runId}.lcov`);

        try {
          writeLcovReport(preSupportCoverage, preSupportLcovPath);

          const preSupportReport = checkCoverage({ lcovPath: preSupportLcovPath, repoPath });

          if (preSupportReport.unmeasuredSources.length > 0) {
            throw new Error("Pre-support coverage report omitted executable population sources");
          }
        } finally {
          if (existsSync(preSupportLcovPath) && statSync(preSupportLcovPath).isFile()) {
            rmSync(preSupportLcovPath);
          }
        }

        const canonical = await seedCoverageSources(expectedSources, repoPath);

        if (JSON.stringify(canonical.population) !== JSON.stringify(admittedPopulation)) {
          throw new Error(
            "Final coverage capture population differs from the admitted family runs",
          );
        }

        const canonicalSeed = createCoverageArtifact({
          repoPath,
          kind: "seed",
          runId: runId!,
          ownerId: "final-coverage-canonical",
          populationFingerprint: admittedPopulation.fingerprint,
          population: admittedPopulation,
          coverage: canonical.coverage,
        });

        writeCoverageFragment({
          directory: outputDirectory!,
          contextId: "final-coverage-canonical-seed",
          pid: process.pid,
          threadId: 0,
          repoPath,
          artifact: canonicalSeed,
          sourcePopulation: admittedPopulation,
        });

        bindCoverageOwnerRun({
          runId: runId!,
          outputDirectory: outputDirectory!,
          population: admittedPopulation,
        });

        if (installedEditorEvidence) {
          validateInstalledEditorCoverageEvidence(installedEditorEvidence, {
            repoPath,
            artifactRoot: resolve(repoPath, ".hesperia"),
            platform: process.platform as CoveragePlatform,
            aggregateRunId: runId!,
            population: admittedPopulation,
            expectedExecution: execution,
          });
          preparedInstalledEditor = applyInstalledEditorHitCoverage({
            repoPath,
            coverage: preSupportCoverage,
            evidence: installedEditorEvidence,
          });
        }

        snapshotCoverageOwnerHits("driver");

        const artifacts = readAggregateArtifacts(
          runId!,
          outputDirectory!,
          preparedInstalledEditor?.evidence.runId,
        );

        return {
          family: "final-aggregate",
          runId: runId!,
          platform: process.platform,
          seeds: artifacts.filter((artifact) => artifact.kind === "seed"),
          fragments: artifacts.filter((artifact) => artifact.kind === "hits"),
        };
      },
    });

    let finalCoverage = finalRun.coverage;

    if (installedEditorEvidence && preparedInstalledEditor) {
      finalCoverage = overlayPreparedInstalledEditorCoverage({
        repoPath,
        finalCoverage,
        preparedCoverage: preparedInstalledEditor.coverage,
        evidence: preparedInstalledEditor.evidence,
      });
      installedEditorEvidence = preparedInstalledEditor.evidence;
    }

    const finalLcovPath = join(outputDirectory!, "lcov.info");
    const candidateLcovPath = join(outputDirectory!, `.coverage-candidate-${runId}.lcov`);

    writeLcovReport(finalCoverage, candidateLcovPath);

    const coverage = checkCoverage({ lcovPath: candidateLcovPath, repoPath, threshold: 0 });

    if (coverage.unmeasuredSources.length > 0) {
      throw new Error("Final coverage report omitted executable population sources");
    }

    renameSync(candidateLcovPath, finalLcovPath);

    if (process.platform !== "win32" && process.platform !== "linux") {
      throw new Error(`Final platform coverage capture is unsupported on ${process.platform}`);
    }

    const platform = process.platform as CoveragePlatform;
    const platformCapture = createPlatformCoverageCapture({
      repoPath,
      platform,
      runId: runId!,
      population: finalRun.population,
      runs: familyRuns.map((run) => platformRunProvenance(run, repoPath)),
      coverage: finalCoverage,
      ...(installedEditorEvidence ? { installedEditor: installedEditorEvidence } : {}),
    });
    const summary: FinalSummary = {
      format: "hesperia-final-coverage-run",
      version: 2,
      status: "completed",
      acceptance: "deferred-combined",
      runId: runId!,
      platform,
      outputDirectory: outputDirectory!,
      lcovPath: finalLcovPath,
      populationFingerprint: finalRun.population.fingerprint,
      sourceCount: finalCoverage.files().length,
      lineFound: coverage.lineFound,
      lineHit: coverage.lineHit,
      linePercent: coverage.linePercent,
      functionFound: coverage.functionFound,
      functionHit: coverage.functionHit,
      functionPercent: coverage.functionPercent,
      runs: [
        ...familyRuns.map(runProvenance),
        {
          family: "final-aggregate",
          runId,
          platform: finalRun.platform,
          outputDirectory,
          lcovPath: finalLcovPath,
        },
      ],
    };

    writeFileSync(
      join(outputDirectory!, "platform-coverage-capture.json"),
      JSON.stringify(platformCapture),
      { flag: "wx" },
    );

    writeFileSync(join(outputDirectory!, "final-coverage-summary.json"), JSON.stringify(summary), {
      flag: "wx",
    });

    console.log(JSON.stringify(summary));
  } catch (error) {
    if (outputDirectoryCreated && outputDirectory) {
      for (const name of [
        "lcov.info",
        ...(runId ? [`.coverage-candidate-${runId}.lcov`] : []),
        ...(runId ? [`.coverage-pre-support-${runId}.lcov`] : []),
        "final-coverage-summary.json",
        "platform-coverage-capture.json",
      ]) {
        const path = join(outputDirectory, name);

        if (existsSync(path) && statSync(path).isFile()) rmSync(path);
      }

      const failure: FinalSummary = {
        format: "hesperia-final-coverage-run",
        version: 2,
        status: "failed",
        runId: runId!,
        platform: process.platform,
        outputDirectory,
        runs: familyRuns.map(runProvenance),
        error: error instanceof Error ? error.message : String(error),
      };

      try {
        writeFileSync(
          join(outputDirectory!, "final-coverage-summary.json"),
          JSON.stringify(failure),
          {
            flag: "wx",
          },
        );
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
  }
}

if (import.meta.main) await main();
