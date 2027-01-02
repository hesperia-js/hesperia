import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import {
  inventoryCoverageSources,
  type CoverageArtifact,
} from "../../scripts/ci/coverage-collector.ts";
import { reportCreatorCliSettlement } from "../../scripts/ci/coverage-installed-cli.ts";
import { productionProtocolModes } from "../../scripts/ci/fixtures/coverage-worker-protocol-controls.ts";

interface CoverageRunSummary {
  readonly status: "completed" | "failed";
  readonly runId?: string;
  readonly outputDirectory?: string;
  readonly lcovPath?: string;
  readonly seedArtifacts?: number;
  readonly hitArtifacts?: number;
  readonly mergedSources?: number;
  readonly creatorWrapperInvocation?: string;
  readonly workerInvocations?: number;
  readonly workerAbortedUncaptured?: number;
  readonly error?: string;
}

const repoPath = resolve(import.meta.dir, "../..");
const runsRoot = resolve(repoPath, ".hesperia/coverage/runs");
const launcherPath = resolve(repoPath, "scripts/ci/coverage-owner-launcher.ts");
const runnerPath = resolve(repoPath, "scripts/ci/run-coverage.ts");
const cssOwnerPath = resolve(repoPath, "tests/tooling/css-integrations.test.ts");
const projectWorkerOwnerPath = resolve(repoPath, "tests/tooling/project-worker.test.ts");
const analyzeProjectOwnerPath = resolve(repoPath, "tests/tooling/analyze-project.test.ts");
const creatorOwnerPath = resolve(repoPath, "tests/tooling/create-hesperia.test.ts");
const fixtureRoot = resolve(repoPath, "scripts/ci/fixtures");
const bootstrapSources = [
  "scripts/ci/coverage-preload.ts",
  "scripts/ci/coverage-collector.ts",
  "scripts/ci/coverage-inventory.ts",
] as const;
let temporaryRoots: string[] = [];
let runDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    runDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );

  await Promise.all(
    temporaryRoots.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

function parseSummary(stdout: string, stderr: string): CoverageRunSummary | undefined {
  const lines = `${stdout}\n${stderr}`.split(/\r?\n/u).reverse();

  for (const line of lines) {
    try {
      const value: unknown = JSON.parse(line);

      if (
        (value !== null &&
          typeof value === "object" &&
          (value as Record<string, unknown>).status === "completed") ||
        (value !== null &&
          typeof value === "object" &&
          (value as Record<string, unknown>).status === "failed")
      ) {
        return value as CoverageRunSummary;
      }
    } catch {}
  }

  return undefined;
}

function focusedWorkerCheckout(): string {
  const selected = process.env.HESPERIA_NATIVE_WORKER_COVERAGE_ROOT;

  if (!selected) throw new Error("Focused worker coverage requires its isolated hosted checkout");

  const root = realpathSync(selected);
  const receipt = JSON.parse(
    readFileSync(join(root, ".hesperia/native-worker-checkout.json"), "utf8"),
  ) as { readonly revision?: string; readonly ordinary?: string; readonly stage?: string };

  if (
    receipt.stage !== root ||
    receipt.ordinary !== realpathSync(repoPath) ||
    !receipt.revision ||
    receipt.revision !== process.env.HESPERIA_CI_COVERAGE_REVISION
  ) {
    throw new Error("Focused worker coverage checkout does not match the current hosted revision");
  }

  return root;
}

function runCoverageOwner(
  ownerPath: string,
  env: Record<string, string | undefined> = {},
  timeout = 120_000,
): {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly summary?: CoverageRunSummary;
} {
  const focused = ownerPath === projectWorkerOwnerPath;
  const root = focused ? focusedWorkerCheckout() : repoPath;
  const argv = [
    resolve(root, relative(repoPath, launcherPath)),
    resolve(root, relative(repoPath, runnerPath)),
    "--",
    resolve(root, relative(repoPath, ownerPath)),
  ];
  const focusedStarted = focused ? performance.now() : undefined;
  const child = spawnSync(process.execPath, argv, {
    cwd: root,
    env: { ...process.env, ...env },
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
    timeout,
  });
  const focusedMs =
    focusedStarted === undefined ? undefined : Math.round(performance.now() - focusedStarted);
  const stdout = child.stdout ?? "";
  const stderr = child.stderr ?? "";
  const summary = parseSummary(stdout, stderr);

  if (focusedMs !== undefined) {
    writeFileSync(join(root, ".hesperia/native-worker-driver.stdout.log"), stdout, { flag: "wx" });
    writeFileSync(join(root, ".hesperia/native-worker-driver.stderr.log"), stderr, { flag: "wx" });

    const errorCode = child.error && "code" in child.error ? child.error.code : undefined;

    try {
      writeSync(
        2,
        `Project worker focused driver timing ${JSON.stringify({
          parentPid: process.pid,
          wrapperPid: child.pid,
          elapsedMs: focusedMs,
          status: child.status,
          signal: child.signal,
          error:
            errorCode === "ETIMEDOUT" || errorCode === "ENOBUFS"
              ? errorCode
              : child.error
                ? "other"
                : null,
          stdoutBytes: Buffer.byteLength(stdout),
          stderrBytes: Buffer.byteLength(stderr),
        })}\n`,
      );
    } catch {
      // Diagnostics must not replace the original focused driver outcome.
    }
  }

  if (summary?.outputDirectory) {
    const outputDirectory = resolve(summary.outputDirectory);
    const coverageRuns = focused ? resolve(root, ".hesperia/coverage/runs") : runsRoot;
    const relativeOutputDirectory = relative(coverageRuns, outputDirectory);
    const valid =
      /^[a-f0-9-]{36}$/u.test(relativeOutputDirectory) &&
      resolve(coverageRuns, relativeOutputDirectory) === outputDirectory;

    if (focused) {
      if (
        !valid ||
        realpathSync(outputDirectory) !== outputDirectory ||
        (summary.lcovPath !== undefined &&
          resolve(summary.lcovPath) !== join(outputDirectory, "lcov.info"))
      ) {
        throw new Error("Focused worker coverage returned receipts outside its isolated checkout");
      }
    } else if (valid) {
      runDirectories.push(outputDirectory);
    }
  }

  if (child.error) throw child.error;

  return { status: child.status, stdout, stderr, ...(summary ? { summary } : {}) };
}

function artifactRecords(directory: string): CoverageArtifact[] {
  return readdirSync(directory, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() && entry.name.endsWith(".json") && entry.name !== "worker-invocations.json",
    )
    .map(
      (entry) => JSON.parse(readFileSync(join(directory, entry.name), "utf8")) as CoverageArtifact,
    );
}

function lcovCount(record: string, name: "LH" | "FNH"): number {
  const match = record.match(new RegExp(`^${name}:(\\d+)$`, "mu"));

  return match ? Number(match[1]) : 0;
}

async function checkCreatorReceiptRejection(stdin: "omitted" | "inherit") {
  const coverageRoot = resolve(repoPath, ".hesperia/coverage");
  const bootstrapRoot = join(coverageRoot, "bootstrap-builds");
  const physical = (path: string) =>
    process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);

  for (const path of [
    repoPath,
    join(repoPath, ".hesperia"),
    coverageRoot,
    bootstrapRoot,
    runsRoot,
  ]) {
    try {
      await mkdir(path);
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
    }

    const entry = lstatSync(path);

    if (
      !entry.isDirectory() ||
      entry.isSymbolicLink() ||
      physical(realpathSync(path)) !== physical(path)
    ) {
      throw new Error("Creator receipt fixture directory is not physical");
    }
  }

  const bootstrap = await mkdtemp(join(bootstrapRoot, "creator-receipt-control-"));

  temporaryRoots.push(bootstrap);

  const outputDirectory = await mkdtemp(join(runsRoot, "creator-receipt-control-"));

  temporaryRoots.push(outputDirectory);

  const runId = relative(bootstrapRoot, bootstrap);
  const directory = join(bootstrap, "creator-cli-child");
  const childPreloadPath = join(directory, "bootstrap-preload.ts");
  const profilePath = join(directory, "creator-cli-profile.json");
  const entryPath = resolve(repoPath, "packages/create-hesperia/src/cli.ts");
  const sources = [
    "scripts/ci/coverage-installed-cli.ts",
    "packages/create-hesperia/src/cli.ts",
    "packages/create-hesperia/src/creator.ts",
    "packages/create-hesperia/src/templates/elysia.ts",
    "packages/create-hesperia/src/templates/frontend.ts",
  ];
  const populationFingerprint = "0".repeat(64);

  await mkdir(directory);
  await writeFile(
    childPreloadPath,
    [
      'import { readFileSync, readSync, writeFileSync, writeSync } from "node:fs";',
      'const config = JSON.parse(readFileSync(process.env.HESPERIA_COVERAGE_CREATOR_CLI_CONFIG, "utf8"));',
      'if (process.argv[1] !== config.expectedEntryPath) throw new Error("wrong Creator entry");',
      "const byte = Buffer.alloc(1);",
      "try {",
      '  if (readSync(0, byte, 0, 1, null) === 1) writeSync(2, "CREATOR_STDIN=" + byte[0] + "\\n");',
      "} catch (error) {",
      '  if (error.code !== "EBADF") throw error;',
      "}",
      'writeFileSync(config.receiptPath, "{}", { flag: "wx" });',
      'writeSync(2, "CREATOR_RECEIPT_REJECTION_STDERR\\n");',
    ].join("\n"),
    { flag: "wx" },
  );
  await writeFile(
    profilePath,
    JSON.stringify({
      format: "hesperia-creator-cli-profile",
      version: 1,
      runId,
      ownerId: "bun-tests",
      outputDirectory,
      populationFingerprint,
      sourcePopulation: {
        schema: 1,
        fingerprint: populationFingerprint,
        files: sources.map((source) => ({ source })),
      },
      childPreloadPath,
      sources: sources.map((source) => {
        const path = resolve(repoPath, source);

        return {
          source,
          path,
          runtimeHash: "0".repeat(40),
          runtimeSchema: "0".repeat(40),
          seed: { path, statementMap: {}, fnMap: {}, branchMap: {} },
        };
      }),
    }),
    { flag: "wx" },
  );

  const driver = [
    'import { runCreatorCli } from "./scripts/ci/coverage-installed-cli.ts";',
    "const observed = [];",
    "try {",
    "  await runCreatorCli({",
    "    cwd: process.cwd(), execPath: process.execPath, entryPath: process.env.CREATOR_RECEIPT_CONTROL_ENTRY,",
    '    args: ["--help"], env: process.env,',
    stdin === "inherit" ? '    stdin: "inherit",' : "",
    '    onCreatorCliSettled(value) { observed.push(value); throw new Error("observer unavailable"); },',
    "  });",
    '  throw new Error("malformed receipt accepted");',
    "} catch (error) {",
    "  if (!(error instanceof Error)) throw error;",
    "  process.stdout.write(JSON.stringify({ observed, message: error.message }));",
    "}",
  ].join("\n");
  const child = spawnSync(process.execPath, ["--no-env-file", "--no-install", "-e", driver], {
    cwd: repoPath,
    env: {
      ...process.env,
      HESPERIA_COVERAGE_RUN_ID: runId,
      HESPERIA_COVERAGE_OWNER_ID: "bun-tests",
      HESPERIA_COVERAGE_OUTPUT_DIR: outputDirectory,
      HESPERIA_COVERAGE_CREATOR_CLI_PROFILE: profilePath,
      CREATOR_RECEIPT_CONTROL_ENTRY: entryPath,
    },
    input: Buffer.from([88]),
    encoding: "utf8",
    timeout: 30_000,
  });

  expect(child.status, child.stderr).toBe(0);

  const refusal = JSON.parse(child.stdout) as { observed: string[]; message: string };

  expect(refusal.observed).toEqual(["natural-other"]);
  expect(refusal.message).toStartWith(
    "Creator CLI coverage failed after natural child exit 0: " +
      "Creator CLI child capture receipt is missing, malformed, or stale (format)",
  );
  expect(refusal.message).toContain("-h, --help");
  expect(refusal.message.match(/CREATOR_STDIN=\d+/gu) ?? []).toEqual(
    stdin === "inherit" ? ["CREATOR_STDIN=88"] : [],
  );
  expect(refusal.message).toEndWith("\nCREATOR_RECEIPT_REJECTION_STDERR\n");
  expect(refusal.message).not.toContain("observer unavailable");
}

test.each(["omitted", "inherit"] as const)(
  "Creator adapter rejects a malformed receipt with captured stderr and %s stdin request",
  checkCreatorReceiptRejection,
  45_000,
);

test("Creator child settlement observes the original exit without replacing its outcome", async () => {
  const observed: string[] = [];
  const child = Bun.spawn([process.execPath, "-e", "process.exit(1)"], {
    stdout: "ignore",
    stderr: "ignore",
  });
  const status = await child.exited;

  reportCreatorCliSettlement(
    (settlement) => {
      observed.push(settlement);
      throw new Error("observer unavailable");
    },
    { status: "fulfilled", code: status, signalCode: child.signalCode },
  );

  expect(status).toBe(1);
  expect(observed).toEqual(["natural-1"]);

  for (const [code, signalCode, expected] of [
    [130, null, "natural-130"],
    [0, null, "natural-other"],
    [130, "SIGINT", "signal-int"],
    [1, "SIGTERM", "signal-other"],
  ] as const) {
    reportCreatorCliSettlement((settlement) => observed.push(settlement), {
      status: "fulfilled",
      code,
      signalCode,
    });
    expect(observed.at(-1)).toBe(expected);
  }

  reportCreatorCliSettlement(
    (settlement) => {
      observed.push(settlement);
      throw new Error("observer unavailable");
    },
    { status: "rejected" },
  );
  expect(observed.at(-1)).toBe("rejected");
});

test("Creator cancellation requires its settled wrapper and checked child", async () => {
  const { assertCreatorCallOwners } = await import("../../scripts/ci/run-coverage.ts");
  const runId = randomUUID();
  const pid = 71;
  const wrapperPid = 83;
  const wrapperNonce = randomUUID();
  const calls = Array.from({ length: 19 }, (_, index) => {
    const inherited = index === 18;
    const admitted = index >= 12;
    const invocationId = `creator-cli-${inherited ? 1 : index + 1}-${randomUUID()}`;
    const childPid = 99;
    const fragment = `${runId}-bun-tests-${invocationId}-hits-${childPid}-0-${randomUUID()}.json`;

    return {
      runId,
      invocationId,
      parentPid: inherited ? wrapperPid : pid,
      childPid,
      inherited,
      ...(inherited ? { wrapperNonce } : {}),
      command: admitted ? "admitted" : "metadata",
      exitCode: inherited ? 130 : 0,
      fragment,
      sha256: createHash("sha256").update(fragment).digest("hex"),
    };
  });
  const receipts = new Map<string, unknown>(
    calls.map((call) => [call.invocationId + ".json", call]),
  );
  const fragments = calls.map((call) => ({
    name: call.fragment,
    sha256: call.sha256,
    admitted: call.command === "admitted",
  }));
  const wrapper = calls[18]!;
  const direct = calls[0]!;
  const settled = {
    runId,
    ownerPid: pid,
    wrapperPid,
    wrapperNonce,
    invocationId: wrapper.invocationId,
    settlement: "natural-130",
    exitCode: 130,
  };
  const check = (records: ReadonlyMap<string, unknown>, hits = fragments) =>
    assertCreatorCallOwners(runId, { pid, records }, hits, true);

  // An adapter receipt alone cannot certify its wrapper's transport or original result.
  expect(() => check(receipts)).toThrow();

  const complete = new Map(receipts).set("conpty.json", settled);

  expect(check(complete)).toBe(wrapper.invocationId);

  for (const changed of [
    { invocationId: direct.invocationId },
    { wrapperNonce: randomUUID() },
    { invocationId: `creator-cli-1-${randomUUID()}` },
    { runId: randomUUID() },
    { ownerPid: wrapperPid },
    { wrapperPid: pid },
    { settlement: "unavailable" },
    { settlement: "signal-int" },
    { exitCode: 1 },
  ]) {
    expect(() => check(new Map(receipts).set("conpty.json", { ...settled, ...changed }))).toThrow();
  }

  const wrapperKey = wrapper.invocationId + ".json";
  const directKey = direct.invocationId + ".json";

  for (const changed of [
    { inherited: false, parentPid: pid },
    { wrapperNonce: randomUUID() },
    { command: "metadata" },
    { exitCode: 1 },
    { parentPid: pid },
    { runId: randomUUID() },
    { childPid: 98 },
    { fragment: direct.fragment },
    { sha256: direct.sha256 },
  ]) {
    expect(() => check(new Map(complete).set(wrapperKey, { ...wrapper, ...changed }))).toThrow();
  }

  expect(() => check(new Map(complete).set(directKey, wrapper).set(wrapperKey, direct))).toThrow();
  expect(() => check(new Map(complete).set("extra.json", direct))).toThrow();

  const reused = calls[1]!;
  const ordinalOne = reused.invocationId.replace("creator-cli-2-", "creator-cli-1-");
  const alternate = reused.fragment.replace(reused.invocationId, ordinalOne);
  const alias = {
    ...reused,
    invocationId: ordinalOne,
    fragment: alternate,
    sha256: createHash("sha256").update(alternate).digest("hex"),
  };
  const duplicate = new Map(complete);

  duplicate.delete(reused.invocationId + ".json");
  duplicate.set(ordinalOne + ".json", alias);

  const aliases = [...fragments];

  aliases[1] = { ...fragments[1]!, name: alternate, sha256: alias.sha256 };
  expect(() => check(duplicate, aliases)).toThrow("direct owner");

  const missing = new Map(complete);

  missing.delete(directKey);
  expect(() => check(missing)).toThrow();
  expect(() => check(complete, [...fragments.slice(1), fragments[1]!])).toThrow();
  expect(() => check(complete, [...fragments, fragments[0]!])).toThrow();

  const covered = calls[12]!;
  const other = calls[13]!;
  const misplaced = new Map(complete);

  misplaced.set(covered.invocationId + ".json", {
    ...covered,
    fragment: other.fragment,
    sha256: other.sha256,
  });
  misplaced.set(other.invocationId + ".json", {
    ...other,
    fragment: covered.fragment,
    sha256: covered.sha256,
  });
  expect(() => check(misplaced)).toThrow();

  const ordinaryId = wrapper.invocationId.replace("creator-cli-1-", "creator-cli-19-");
  const ordinaryFragment = wrapper.fragment.replace(wrapper.invocationId, ordinaryId);
  const hash = createHash("sha256").update(ordinaryFragment).digest("hex");
  const ordinary = new Map(receipts);
  const { wrapperNonce: issued, ...call } = wrapper;

  expect(issued).toBe(wrapperNonce);
  ordinary.delete(wrapperKey);
  ordinary.set(ordinaryId + ".json", {
    ...call,
    inherited: false,
    parentPid: pid,
    invocationId: ordinaryId,
    fragment: ordinaryFragment,
    sha256: hash,
  });

  const unixHits = [
    ...fragments.slice(0, 18),
    { name: ordinaryFragment, sha256: hash, admitted: true },
  ];

  const ordinaryParent = { pid, records: ordinary };

  expect(assertCreatorCallOwners(runId, ordinaryParent, unixHits, false)).toBeUndefined();
  expect(() => check(ordinary, unixHits)).toThrow();
  expect(() =>
    assertCreatorCallOwners(runId, { pid, records: complete }, fragments, false),
  ).toThrow();
});

test("coverage runner captures Creator engine hits separately in CLI children and the ordinary parent", () => {
  const result = runCoverageOwner(creatorOwnerPath);

  expect(result.status, result.stdout + result.stderr).toBe(0);

  const summary = result.summary;

  if (!summary?.runId || !summary.outputDirectory || !summary.lcovPath) {
    throw new Error(`Creator coverage did not complete: ${result.stdout}\n${result.stderr}`);
  }

  expect(summary.status).toBe("completed");

  expect(summary.mergedSources).toBe(inventoryCoverageSources(repoPath).length);

  const namedArtifacts = readdirSync(summary.outputDirectory)
    .filter((name) => name.endsWith(".json"))
    .map((name) => ({
      name,
      artifact: JSON.parse(
        readFileSync(join(summary.outputDirectory!, name), "utf8"),
      ) as CoverageArtifact,
    }));
  const creatorFragments = namedArtifacts.filter(({ name }) =>
    name.startsWith(`${summary.runId}-bun-tests-creator-cli-`),
  );

  const expectedCreatorFragments = 19;

  expect(creatorFragments).toHaveLength(expectedCreatorFragments);

  const normalizeCreatorSource = (path: string) => {
    const absolute = resolve(repoPath, path);

    return process.platform === "win32" ? absolute.toLowerCase() : absolute;
  };
  const preflightSources = [
    "scripts/ci/coverage-installed-cli.ts",
    "packages/create-hesperia/src/cli.ts",
  ].map(normalizeCreatorSource);
  const admittedSources = [
    ...preflightSources,
    "packages/create-hesperia/src/creator.ts",
    "packages/create-hesperia/src/templates/elysia.ts",
    "packages/create-hesperia/src/templates/frontend.ts",
  ].map(normalizeCreatorSource);
  const ordinarySeeds = namedArtifacts.filter(
    ({ artifact }) => artifact.ownerId === "bun-tests" && artifact.kind === "seed",
  );

  expect(ordinarySeeds).toHaveLength(1);

  const ordinarySources = ordinarySeeds[0]!.artifact.coverage;

  let preflightFragments = 0;
  let admittedFragments = 0;

  for (const { artifact } of creatorFragments) {
    const entries = Object.entries(artifact.coverage);
    const paths = entries.map(([path]) => normalizeCreatorSource(path));
    const expected = paths.length === preflightSources.length ? preflightSources : admittedSources;

    expect(new Set(paths).size).toBe(expected.length);
    expect([...paths].sort()).toStrictEqual([...expected].sort());

    for (const [path, coverage] of entries) {
      expect(normalizeCreatorSource(coverage.path)).toBe(normalizeCreatorSource(path));

      const seed = Object.values(ordinarySources).find(
        (source) => normalizeCreatorSource(source.path) === normalizeCreatorSource(path),
      );

      expect(seed).toBeDefined();

      if (!seed) throw new Error("Creator source omitted its ordinary seed");

      expect(coverage.statementMap).toEqual(seed.statementMap);
      expect(coverage.fnMap).toEqual(seed.fnMap);
      expect(coverage.branchMap).toEqual(seed.branchMap);
      expect(coverage.inputSourceMap).toEqual(seed.inputSourceMap);

      expect(
        Object.values(coverage.s).some((count) => count > 0) ||
          Object.values(coverage.f).some((count) => count > 0) ||
          Object.values(coverage.b).some((counts) => counts.some((count) => count > 0)),
      ).toBe(true);
    }

    if (paths.length === preflightSources.length) preflightFragments++;
    else admittedFragments++;
  }

  expect(preflightFragments).toBe(12);
  expect(admittedFragments).toBe(expectedCreatorFragments - 12);

  const creatorImplementationPath = resolve(repoPath, "packages/create-hesperia/src/creator.ts");

  expect(
    creatorFragments.some(({ artifact }) =>
      Object.values(artifact.coverage).some(
        (file) =>
          resolve(file.path) === creatorImplementationPath &&
          Object.values(file.s).some((count) => count > 0),
      ),
    ),
  ).toBe(true);

  const childIdentities = creatorFragments.map(({ name }) =>
    name.match(/-creator-cli-(\d+)-([a-f0-9-]{36})-hits-(\d+)-(\d+)-[a-f0-9-]{36}\.json$/u),
  );

  expect(childIdentities.every((identity) => identity !== null)).toBe(true);

  const wrapper = childIdentities.filter(
    (id) => `creator-cli-${id![1]}-${id![2]}` === summary.creatorWrapperInvocation,
  );
  const direct = childIdentities.filter((identity) => !wrapper.includes(identity));
  const expectedDirect = process.platform === "win32" ? 18 : 19;

  expect(wrapper).toHaveLength(process.platform === "win32" ? 1 : 0);

  if (process.platform === "win32") expect(wrapper[0]![1]).toBe("1");
  else expect(summary.creatorWrapperInvocation).toBeUndefined();

  expect(
    direct.map((identity) => Number(identity![1])).sort((left, right) => left - right),
  ).toStrictEqual(Array.from({ length: expectedDirect }, (_, index) => index + 1));

  expect(new Set(childIdentities.map((identity) => identity![2])).size).toBe(
    expectedCreatorFragments,
  );

  const parentFragments = namedArtifacts.filter(({ name }) =>
    name.startsWith(`${summary.runId}-bun-tests-coverage-runner-hits-`),
  );

  expect(parentFragments).toHaveLength(1);

  const parentCoverage = parentFragments[0]!.artifact.coverage;

  for (const source of [
    "packages/create-hesperia/src/templates/elysia.ts",
    "packages/create-hesperia/src/templates/frontend.ts",
    "packages/create-hesperia/src/creator.ts",
  ]) {
    const file = Object.values(parentCoverage).find(
      (entry) => resolve(entry.path) === resolve(repoPath, source),
    );

    expect(file, `ordinary parent omitted ${source}`).toBeDefined();

    expect(Object.values(file!.s).some((count) => count > 0)).toBe(true);
  }

  const lcov = readFileSync(summary.lcovPath, "utf8");
  const creatorRecord = lcov
    .replaceAll("\\", "/")
    .split("end_of_record")
    .find((record) =>
      record.split(/\r?\n/u).includes("SF:packages/create-hesperia/src/creator.ts"),
    );

  expect(creatorRecord).toBeDefined();

  expect(lcovCount(creatorRecord!, "LH")).toBeGreaterThan(0);
}, 150_000);

test("Creator coverage compiles the strict instrumented graph for both runtime profiles", async () => {
  const { buildCreatorCoverageGraph } = await import("../../scripts/ci/coverage-worker-build.ts");
  const fixtureParent = resolve(repoPath, ".hesperia/coverage");
  const physicalPath = (path: string) =>
    process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);

  for (const directory of [repoPath, resolve(repoPath, ".hesperia"), fixtureParent]) {
    if (!existsSync(directory)) {
      try {
        await mkdir(directory);
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) {
          throw error;
        }
      }
    }

    const entry = lstatSync(directory);

    if (
      !entry.isDirectory() ||
      entry.isSymbolicLink() ||
      physicalPath(realpathSync(directory)) !== physicalPath(directory)
    ) {
      throw new Error("Creator coverage fixture directory is not physical");
    }
  }

  const root = await mkdtemp(join(fixtureParent, "creator-strict-graph-"));

  temporaryRoots.push(root);

  const { outputs, preparedSources } = await buildCreatorCoverageGraph({
    repoPath,
    directory: root,
  });
  const sources = ["creator.ts", "templates/elysia.ts", "templates/frontend.ts"];
  const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

  expect(preparedSources.map(({ path }) => physicalPath(path)).sort()).toEqual(
    sources
      .map((source) => physicalPath(resolve(repoPath, "packages/create-hesperia/src", source)))
      .sort(),
  );
  expect(outputs).toHaveLength(6);

  for (const source of sources) {
    const sourcePath = resolve(repoPath, "packages/create-hesperia/src", source);
    const prepared = preparedSources.find(
      ({ path }) => physicalPath(path) === physicalPath(sourcePath),
    );

    expect(prepared?.bootstrapHash).toMatch(/^[a-f0-9]{40}$/u);
    expect(prepared?.instrumentedCode).toContain("__hesperiaCoverage__");

    for (const profile of ["", "development"]) {
      const stockPath = resolve(
        repoPath,
        "packages/create-hesperia/dist",
        profile,
        source.replace(/\.ts$/u, ".js"),
      );
      const output = outputs.find(
        ({ originalPath }) => physicalPath(originalPath) === physicalPath(stockPath),
      );

      expect(output).toBeDefined();

      const compiled = readFileSync(output!.compiledPath);
      const mapBytes = readFileSync(output!.compiledPath + ".map");
      const map = JSON.parse(mapBytes.toString("utf8")) as { sourcesContent?: string[] };

      expect(compiled.equals(readFileSync(stockPath))).toBe(false);
      expect(compiled.toString("utf8")).toContain("__hesperiaCoverage__");
      expect(map.sourcesContent).toContain(readFileSync(sourcePath, "utf8"));
      expect(digest(compiled)).toBe(output!.compiledSha256);
      expect(digest(mapBytes)).toBe(output!.compiledMapSha256);
    }
  }
}, 150_000);

test("Creator executable verification rejects a changed private copy of each stock profile", async () => {
  const { assertCreatorExecutableBytes } =
    await import("../../scripts/ci/coverage-worker-build.ts");
  const physicalPath = (path: string) => {
    const value = resolve(path);

    return process.platform === "win32" ? value.toLowerCase() : value;
  };
  const fixtureParent = resolve(repoPath, ".hesperia/coverage");

  for (const directory of [repoPath, resolve(repoPath, ".hesperia"), fixtureParent]) {
    if (!existsSync(directory)) await mkdir(directory);
    const entry = lstatSync(directory);

    if (
      !entry.isDirectory() ||
      entry.isSymbolicLink() ||
      physicalPath(realpathSync(directory)) !== physicalPath(directory)
    ) {
      throw new Error("Creator coverage fixture directory is not physical");
    }
  }

  const root = await mkdtemp(join(fixtureParent, "creator-byte-check-"));

  temporaryRoots.push(root);

  for (const [index, profile] of ["", "development"].entries()) {
    const stockPath = resolve(repoPath, "packages/create-hesperia/dist", profile, "creator.js");
    const stock = readFileSync(stockPath);
    const copyPath = join(root, `creator-${index}.js`);

    expect(stock.length).toBeGreaterThan(0);
    writeFileSync(copyPath, stock, { flag: "wx" });
    expect(assertCreatorExecutableBytes(copyPath, stock)).toEqual(stock);

    const changed = Buffer.from(stock);

    changed[0] = changed[0]! ^ 1;
    writeFileSync(copyPath, changed);
    expect(() => assertCreatorExecutableBytes(copyPath, stock)).toThrow(
      "Creator executable differs from its expected bytes",
    );
    expect(readFileSync(stockPath)).toEqual(stock);
  }

  const { bindCreatorModules } = await import("../../scripts/ci/run-coverage.ts");
  const graphDirectory = join(root, "graph");
  const graphDist = join(graphDirectory, "creator-cli-graph", "dist");
  const outputs: import("../../scripts/ci/coverage-worker-build.ts").CreatorCoverageOutput[] = [];
  const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

  for (const profile of ["", "development"]) {
    for (const module of ["creator.js", "templates/elysia.js", "templates/frontend.js"]) {
      const originalPath = resolve(repoPath, "packages/create-hesperia/dist", profile, module);
      const compiledPath = join(graphDist, profile, module);
      const original = readFileSync(originalPath);
      const originalMap = readFileSync(`${originalPath}.map`);

      await mkdir(dirname(compiledPath), { recursive: true });
      writeFileSync(compiledPath, original, { flag: "wx" });
      writeFileSync(`${compiledPath}.map`, originalMap, { flag: "wx" });
      outputs.push({
        originalPath,
        compiledPath,
        originalRealPath: realpathSync(originalPath),
        originalSha256: digest(original),
        originalMapRealPath: realpathSync(`${originalPath}.map`),
        originalMapSha256: digest(originalMap),
        compiledRealPath: realpathSync(compiledPath),
        compiledSha256: digest(original),
        compiledMapRealPath: realpathSync(`${compiledPath}.map`),
        compiledMapSha256: digest(originalMap),
      });
    }
  }

  expect(bindCreatorModules(graphDirectory, outputs)).toHaveLength(6);
  expect(() => bindCreatorModules(graphDirectory, outputs.slice(1))).toThrow();
  expect(() => bindCreatorModules(graphDirectory, [...outputs.slice(0, 5), outputs[0]!])).toThrow();
  expect(() =>
    bindCreatorModules(graphDirectory, [
      { ...outputs[0]!, originalMapSha256: "0".repeat(64) },
      ...outputs.slice(1),
    ]),
  ).toThrow();

  const changedMapPath = `${outputs[0]!.compiledPath}.map`;
  const changedMap = readFileSync(changedMapPath);

  expect(changedMap.length).toBeGreaterThan(0);
  changedMap[0] = changedMap[0]! ^ 1;
  writeFileSync(changedMapPath, changedMap);
  expect(() => bindCreatorModules(graphDirectory, outputs)).toThrow();
});

test("coverage runner captures each compiled project worker process under its own source identity", () => {
  const result = runCoverageOwner(projectWorkerOwnerPath);

  expect(result.status, result.stdout + result.stderr).toBe(0);

  const summary = result.summary;

  if (
    !summary ||
    summary.status !== "completed" ||
    !summary.outputDirectory ||
    !summary.lcovPath ||
    summary.workerInvocations === undefined ||
    summary.workerAbortedUncaptured === undefined
  ) {
    throw new Error(`Project worker coverage did not complete: ${result.stdout}\n${result.stderr}`);
  }

  const receipt = JSON.parse(
    readFileSync(join(summary.outputDirectory, "worker-invocations.json"), "utf8"),
  ) as {
    untrackedSpawnCount: number;
    productionProtocolFixtures: {
      mode: string;
      parentPid: number;
      childPid: number;
      terminationObserved: boolean;
    }[];
    invocations: {
      invocationId: string;
      ownerId: string;
      parentPid: number;
      childPid: number;
      seedArtifact: string;
      exitCode: number;
      terminationObserved: boolean;
      preTerminationKillCount: number;
      postTerminationKillCount: number;
      abortErrorObserved: boolean;
      expectedProductionExit?: 23;
    }[];
  };

  expect(receipt.untrackedSpawnCount).toBe(0);

  expect(receipt.invocations).toHaveLength(16);

  expect(receipt.invocations.filter((item) => item.exitCode === 0)).toHaveLength(9);

  expect(
    receipt.invocations.filter(
      (item) =>
        item.exitCode === 1 && !item.abortErrorObserved && item.preTerminationKillCount === 0,
    ),
  ).toHaveLength(5);

  const earlyExit = receipt.invocations.filter((item) => item.expectedProductionExit === 23);

  expect(earlyExit).toHaveLength(1);
  expect(earlyExit[0]).toMatchObject({
    exitCode: 23,
    terminationObserved: true,
    preTerminationKillCount: 0,
    postTerminationKillCount: 0,
    abortErrorObserved: false,
  });

  expect(receipt.productionProtocolFixtures.map(({ mode }) => mode).sort()).toEqual(
    [...productionProtocolModes].sort(),
  );
  expect(
    receipt.productionProtocolFixtures.every(
      (fixture) =>
        fixture.terminationObserved &&
        fixture.parentPid === earlyExit[0]!.parentPid &&
        fixture.childPid > 0,
    ),
  ).toBe(true);

  const abortedInvocations = receipt.invocations.filter((item) => item.abortErrorObserved);

  expect(abortedInvocations).toHaveLength(1);

  expect(abortedInvocations[0]!.exitCode).toBe(143);

  expect(abortedInvocations[0]!.preTerminationKillCount).toBe(1);

  expect(abortedInvocations[0]!.postTerminationKillCount).toBe(0);

  expect(abortedInvocations[0]!.terminationObserved).toBe(true);

  expect(receipt.invocations.length).toBe(summary.workerInvocations);

  expect(new Set(receipt.invocations.map((item) => item.ownerId)).size).toBe(
    receipt.invocations.length,
  );

  expect(receipt.invocations.every((item) => item.childPid > 0)).toBe(true);

  expect(receipt.invocations.some((item) => item.preTerminationKillCount > 0)).toBe(true);

  const artifacts = artifactRecords(summary.outputDirectory);
  const population = artifacts.find((artifact) => artifact.kind === "seed" && artifact.population);

  if (!population)
    throw new Error("Project worker run omitted the canonical Bun source population");

  const driverSupportHits = artifacts.filter(
    (artifact) => artifact.ownerId === "bun-tests-driver" && artifact.kind === "hits",
  );

  expect(driverSupportHits).toHaveLength(1);

  const workerBuildSupport = Object.values(driverSupportHits[0]!.coverage).find((file) =>
    file.path.replaceAll("\\", "/").endsWith("/scripts/ci/coverage-worker-build.ts"),
  );

  expect(workerBuildSupport).toBeDefined();

  expect(Object.values(workerBuildSupport!.f).some((count) => count > 0)).toBe(true);

  const workerInvocations = receipt.invocations;
  let uncapturedAborts = 0;
  const completedCoverage: CoverageArtifact["coverage"][] = [];

  for (const invocation of workerInvocations) {
    const seed = artifacts.find(
      (artifact) => artifact.ownerId === invocation.ownerId && artifact.kind === "seed",
    );

    expect(seed).toBeDefined();

    expect(seed!.populationFingerprint).toBe(population.populationFingerprint);

    expect(readFileSync(join(summary.outputDirectory, invocation.seedArtifact), "utf8")).toContain(
      invocation.ownerId,
    );

    const hits = artifacts.filter(
      (artifact) => artifact.ownerId === invocation.ownerId && artifact.kind === "hits",
    );
    const aborted =
      invocation.preTerminationKillCount > 0 &&
      invocation.abortErrorObserved &&
      invocation.exitCode !== 0 &&
      invocation.exitCode !== 1;

    if (!aborted) expect(hits).toHaveLength(1);
    else expect(hits.length).toBeLessThanOrEqual(1);

    if (hits.length === 0) {
      uncapturedAborts++;
      continue;
    }

    expect(hits[0]!.populationFingerprint).toBe(population.populationFingerprint);

    if (!aborted) {
      const workerEntry = Object.entries(hits[0]!.coverage).find(([path]) =>
        path.replaceAll("\\", "/").endsWith("/packages/tooling/src/project-worker.ts"),
      )?.[1];

      expect(workerEntry).toBeDefined();

      expect(Object.values(workerEntry!.s).some((count) => count > 0)).toBe(true);

      expect(Object.values(workerEntry!.f).some((count) => count > 0)).toBe(true);

      completedCoverage.push(hits[0]!.coverage);
    }
  }

  expect(summary.workerAbortedUncaptured).toBe(uncapturedAborts);

  for (const packageName of ["tooling", "compiler", "hosting"] as const) {
    expect(
      completedCoverage.some((coverage) =>
        Object.entries(coverage).some(([path, file]) => {
          if (!path.replaceAll("\\", "/").includes(`/packages/${packageName}/src/`)) return false;

          return (
            Object.values(file.s).some((count) => count > 0) ||
            Object.values(file.f).some((count) => count > 0) ||
            Object.values(file.b).some((counts) => counts.some((count) => count > 0))
          );
        }),
      ),
    ).toBe(true);
  }

  const workerLcov = readFileSync(summary.lcovPath, "utf8")
    .replaceAll("\\", "/")
    .split("end_of_record")
    .find((record) =>
      record.split(/\r?\n/u).some((line) => line === "SF:packages/tooling/src/project-worker.ts"),
    );

  expect(workerLcov).toBeDefined();

  expect(lcovCount(workerLcov ?? "", "LH")).toBeGreaterThan(0);

  expect(lcovCount(workerLcov ?? "", "FNH")).toBeGreaterThan(0);
}, 150_000);

test("coverage runner records the typing-evidence TypeScript process", () => {
  const result = runCoverageOwner(analyzeProjectOwnerPath, {}, 240_000);

  expect(result.status, result.stdout + result.stderr).toBe(0);
  const summary = result.summary;

  if (!summary?.outputDirectory || summary.status !== "completed")
    throw new Error(
      `Project analysis coverage did not complete: ${result.stdout}\n${result.stderr}`,
    );

  const receipt = JSON.parse(
    readFileSync(join(summary.outputDirectory, "worker-invocations.json"), "utf8"),
  ) as {
    untrackedSpawnCount: number;
    invocations: { parentPid: number }[];
    supportInvocations: {
      parentPid: number;
      childPid: number;
      argv: string[];
      spawnSucceeded: boolean;
      terminationObserved: boolean;
      exitCode: number;
    }[];
  };
  const support = receipt.supportInvocations.filter(
    (item) =>
      item.argv[4] ===
      "--callbacks=readFile,fileExists,directoryExists,getAccessibleEntries,realpath",
  );

  expect(receipt.untrackedSpawnCount).toBe(0);
  expect(support.length).toBeGreaterThan(0);
  expect(support.every((item) => item.parentPid === receipt.invocations[0]?.parentPid)).toBe(true);
  expect(support.every((item) => item.childPid > 0 && item.spawnSucceeded)).toBe(true);
  expect(support.every((item) => item.terminationObserved && item.exitCode === 0)).toBe(true);
}, 300_000);

test("a fresh launcher Bun run captures CSS and driver sources into the full current inventory", async () => {
  const inheritedOutput = await mkdtemp(join(tmpdir(), "hesperia-coverage-stale-output-"));

  temporaryRoots.push(inheritedOutput);

  const staleMarker = join(inheritedOutput, "previous-run.json");

  await writeFile(staleMarker, JSON.stringify({ runId: "previous-run" }));

  const inheritedRunId = "inherited-stale-run";
  const result = runCoverageOwner(cssOwnerPath, {
    HESPERIA_COVERAGE_RUN_ID: inheritedRunId,
    HESPERIA_COVERAGE_OUTPUT_DIR: inheritedOutput,
  });

  expect(result.status, result.stdout + result.stderr).toBe(0);

  expect(result.summary?.status).toBe("completed");

  const summary = result.summary;

  if (
    !summary ||
    summary.status !== "completed" ||
    !summary.runId ||
    !summary.outputDirectory ||
    !summary.lcovPath ||
    summary.seedArtifacts === undefined ||
    summary.hitArtifacts === undefined ||
    summary.mergedSources === undefined
  ) {
    throw new Error("Coverage runner did not return a complete success summary");
  }

  expect(summary.runId).toMatch(/^[a-f0-9-]{36}$/u);

  expect(summary.runId).not.toBe(inheritedRunId);

  expect(resolve(summary.outputDirectory!)).not.toBe(resolve(inheritedOutput));

  expect(resolve(summary.outputDirectory!).startsWith(runsRoot)).toBe(true);

  expect(await readFile(staleMarker, "utf8")).toBe(JSON.stringify({ runId: "previous-run" }));

  const expectedSources = inventoryCoverageSources(repoPath);

  expect(summary.mergedSources).toBe(expectedSources.length);

  expect(summary.seedArtifacts).toBeGreaterThan(0);

  expect(summary.hitArtifacts).toBeGreaterThan(0);

  const artifacts = artifactRecords(summary.outputDirectory!);
  const seeds = artifacts.filter((artifact) => artifact.kind === "seed");
  const hits = artifacts.filter((artifact) => artifact.kind === "hits");

  expect(seeds.length).toBe(summary.seedArtifacts);

  expect(hits.length).toBe(summary.hitArtifacts);

  const canonicalSeed = seeds.find((artifact) => artifact.population !== undefined);

  if (!canonicalSeed) throw new Error("Bun owner omitted its full-inventory seed");

  expect(canonicalSeed.population!.files.map((file) => file.source)).toStrictEqual([
    ...expectedSources,
  ]);

  expect(Object.keys(canonicalSeed.coverage)).toHaveLength(expectedSources.length);

  for (const source of Object.values(canonicalSeed.coverage)) {
    expect(Object.values(source.s).every((count) => count === 0)).toBe(true);

    expect(Object.values(source.f).every((count) => count === 0)).toBe(true);

    expect(
      Object.values(source.b)
        .flat()
        .every((count) => count === 0),
    ).toBe(true);
  }

  for (const artifact of artifacts) {
    expect(artifact.runId).toBe(summary.runId);

    expect(["bun-tests", "bun-tests-driver"]).toContain(artifact.ownerId);
  }

  const driverSupport = hits.filter((artifact) => artifact.ownerId === "bun-tests-driver");

  expect(driverSupport).toHaveLength(1);

  const requiredDriverSources = [
    "scripts/ci/run-coverage.ts",
    "scripts/ci/coverage-owner-launcher.ts",
    "scripts/ci/coverage-collector.ts",
    "scripts/ci/coverage-inventory.ts",
  ];
  const preparedDriverSources = [...requiredDriverSources, "scripts/ci/coverage-worker-build.ts"];

  for (const source of preparedDriverSources) {
    const authoredPath = resolve(repoPath, source.replaceAll("/", sep));
    const file = Object.values(driverSupport[0]!.coverage).find(
      (entry) => resolve(entry.path) === authoredPath,
    );

    expect(file, `driver support omitted ${source}`).toBeDefined();

    const map = file!.inputSourceMap;

    expect(map?.sources).toHaveLength(1);

    expect(resolve(dirname(file!.path), map!.sourceRoot ?? "", map!.sources[0]!)).toBe(
      authoredPath,
    );

    if (requiredDriverSources.includes(source)) {
      expect(
        Object.values(file!.s).some((count) => count > 0) ||
          Object.values(file!.f).some((count) => count > 0) ||
          Object.values(file!.b).some((counts) => counts.some((count) => count > 0)),
      ).toBe(true);
    }
  }

  const bootstrapHitArtifact = hits.find(
    (artifact) =>
      artifact.ownerId === "bun-tests" &&
      bootstrapSources.every((source) => {
        const authoredPath = resolve(repoPath, source.replaceAll("/", sep));

        return Object.values(artifact.coverage).some((file) => {
          if (resolve(file.path) !== authoredPath || !file.inputSourceMap) return false;

          const mappedSource = file.inputSourceMap.sources[0];

          if (typeof mappedSource !== "string") return false;

          return (
            resolve(dirname(file.path), file.inputSourceMap.sourceRoot ?? "", mappedSource) ===
              authoredPath &&
            (Object.values(file.s).some((count) => count > 0) ||
              Object.values(file.f).some((count) => count > 0) ||
              Object.values(file.b).some((counts) => counts.some((count) => count > 0)))
          );
        });
      }),
  );

  expect(bootstrapHitArtifact).toBeDefined();

  if (!bootstrapHitArtifact) throw new Error("Bun owner omitted bootstrap source hits");

  for (const source of bootstrapSources) {
    const authoredPath = resolve(repoPath, source.replaceAll("/", sep));
    const file = Object.values(bootstrapHitArtifact.coverage).find(
      (entry) => resolve(entry.path) === authoredPath,
    );

    expect(file).toBeDefined();

    const map = file!.inputSourceMap;

    expect(map?.sources).toHaveLength(1);

    expect(resolve(dirname(file!.path), map!.sourceRoot ?? "", map!.sources[0]!)).toBe(
      authoredPath,
    );

    expect(
      Object.values(file!.s).some((count) => count > 0) ||
        Object.values(file!.f).some((count) => count > 0) ||
        Object.values(file!.b).some((counts) => counts.some((count) => count > 0)),
    ).toBe(true);
  }

  const outputNames = readdirSync(summary.outputDirectory!);

  expect(outputNames).toContain("lcov.info");

  expect(
    outputNames.every(
      (name) =>
        name === "lcov.info" || (name.startsWith(`${summary.runId}-`) && name.endsWith(".json")),
    ),
  ).toBe(true);

  const bootstrapReceipt = outputNames.find((name) =>
    new RegExp(
      `^${summary.runId}-bun-tests-coverage-runner-hits-(\\d+)-(\\d+)-[a-f0-9-]{36}\\.json$`,
      "u",
    ).test(name),
  );

  expect(bootstrapReceipt).toBeDefined();

  const receiptIdentity = bootstrapReceipt?.match(/-(\d+)-(\d+)-[a-f0-9-]{36}\.json$/u);

  expect(receiptIdentity).toBeDefined();

  expect(Number(receiptIdentity?.[1])).toBeGreaterThan(0);

  expect(Number(receiptIdentity?.[1])).not.toBe(process.pid);

  expect(Number(receiptIdentity?.[2])).toBeGreaterThanOrEqual(0);

  const lcov = await readFile(summary.lcovPath!, "utf8");

  for (const source of bootstrapSources) {
    const record = lcov
      .replaceAll("\\", "/")
      .split("end_of_record")
      .find((entry) => entry.split(/\r?\n/u).some((line) => line === `SF:${source}`));

    expect(record).toBeDefined();

    expect(lcovCount(record ?? "", "LH")).toBeGreaterThan(0);

    expect(lcovCount(record ?? "", "FNH")).toBeGreaterThan(0);
  }

  const cssRecord = lcov.split("end_of_record").find((record) =>
    record.split(/\r?\n/u).some((line) => {
      if (!line.startsWith("SF:")) return false;

      const source = line.slice(3).replaceAll("\\", "/");

      return (
        source === "packages/tooling/src/css-bundling.ts" ||
        source.endsWith("/packages/tooling/src/css-bundling.ts")
      );
    }),
  );

  expect(cssRecord).toBeDefined();

  expect(lcovCount(cssRecord!, "LH")).toBeGreaterThan(0);

  expect(lcovCount(cssRecord!, "FNH")).toBeGreaterThan(0);
}, 150_000);

test("a launched Bun run refuses LCOV when bootstrap source hits are missing", () => {
  const result = runCoverageOwner(join(fixtureRoot, "coverage-owner-bootstrap-missing.test.ts"));

  expect(result.status).not.toBe(0);

  expect(result.summary?.status).toBe("failed");

  expect(result.summary?.error).toBe(
    "Coverage bootstrap authored-source hit is missing: scripts/ci/coverage-preload.ts",
  );

  expect(existsSync(join(result.summary!.outputDirectory!, "lcov.info"))).toBe(false);
}, 150_000);

test("a failing Bun owner does not produce a merged coverage report", () => {
  const result = runCoverageOwner(join(fixtureRoot, "coverage-owner-failure.test.ts"));

  expect(result.status).not.toBe(0);

  expect(result.summary?.status).toBe("failed");

  expect(result.summary?.error).toContain("Bun test owner failed");

  expect(existsSync(join(result.summary!.outputDirectory!, "lcov.info"))).toBe(false);

  const runId = result.summary?.runId;

  expect(runId).toBeDefined();

  expect(existsSync(resolve(repoPath, ".hesperia/coverage/bootstrap-builds", runId!))).toBe(false);
}, 150_000);

test("a passing Bun process that skips finalization is rejected for missing artifacts", () => {
  const result = runCoverageOwner(join(fixtureRoot, "coverage-owner-no-artifacts.test.ts"));

  expect(result.status).not.toBe(0);

  expect(result.summary?.status).toBe("failed");

  expect(result.summary?.error).toContain("no coverage artifacts");

  expect(existsSync(join(result.summary!.outputDirectory!, "lcov.info"))).toBe(false);
}, 150_000);

test("malformed artifacts from the current Bun owner are rejected", () => {
  const result = runCoverageOwner(join(fixtureRoot, "coverage-owner-malformed-artifact.test.ts"));

  expect(result.status).not.toBe(0);

  expect(result.summary?.status).toBe("failed");

  expect(result.summary?.error).toContain("Malformed coverage artifact");

  expect(existsSync(join(result.summary!.outputDirectory!, "lcov.info"))).toBe(false);
}, 150_000);

test("artifacts from another run cannot enter the current Bun owner merge", () => {
  const result = runCoverageOwner(join(fixtureRoot, "coverage-owner-stale-artifact.test.ts"));

  expect(result.status).not.toBe(0);

  expect(result.summary?.status).toBe("failed");

  expect(result.summary?.error).toContain("Stale coverage artifact");

  expect(existsSync(join(result.summary!.outputDirectory!, "lcov.info"))).toBe(false);
}, 150_000);
