import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { threadId } from "node:worker_threads";
import { inventoryCoverageSources, seedCoverageSources } from "./coverage-collector.ts";
import { coverageExecution } from "./coverage-group-artifacts.ts";
import {
  bindCoverageOwnerRun,
  coverageOwnerLaunchId,
  coverageOwnerProfile,
  installedEditorCoverageSource,
  snapshotCoverageOwnerHits,
} from "./coverage-owner-launcher.ts";

const repoPath = resolve(import.meta.dir, "../..");
const ownerId = "installed-editor-driver";

type ChildRole =
  | "install-editor-project"
  | "editor"
  | "install-native-eslint-project"
  | "native-eslint-editor";

interface ChildReceipt {
  readonly role: ChildRole;
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly pid: number;
  readonly exitCode: number;
}

export interface InstalledEditorCoverage {
  readonly driver: string;
  readonly runId: string;
  readonly outputDirectory: string;
  readonly execution: ReturnType<typeof coverageExecution>;
  readonly populationFingerprint: string;
  readonly childEnvironment: NodeJS.ProcessEnv;
  readonly children: ChildReceipt[];
}

async function boundedFile(path: string): Promise<Buffer> {
  const before = await lstat(path);

  assert.ok(
    before.isFile() && before.size <= 16 * 1024 * 1024,
    "Invalid installed editor evidence",
  );

  const contents = await readFile(path);
  const after = await lstat(path);

  assert.ok(
    after.isFile() &&
      before.dev === after.dev &&
      before.ino === after.ino &&
      before.mtimeMs === after.mtimeMs &&
      before.size === after.size &&
      after.size === contents.length,
    "Installed editor evidence changed while reading",
  );

  return contents;
}

function pin(contents: Buffer): { readonly sha256: string; readonly bytes: number } {
  return {
    sha256: createHash("sha256").update(contents).digest("hex"),
    bytes: contents.length,
  };
}

export async function startInstalledEditorCoverage(
  driver: string,
): Promise<InstalledEditorCoverage | undefined> {
  const profile = coverageOwnerProfile("driver");

  if (!profile) return undefined;

  assert.equal(profile.ownerId, ownerId);
  assert.deepEqual(profile.sources, [driver, installedEditorCoverageSource]);

  const runId = coverageOwnerLaunchId();

  assert.ok(runId && /^[a-f0-9-]{36}$/u.test(runId), "Missing installed editor launch identity");

  // Bun's default spawn environment can retain startup options even after process.env changes.
  const childEnvironment = { ...process.env };

  for (const name of Object.keys(childEnvironment)) {
    const key = name.toUpperCase();

    if (key === "BUN_OPTIONS" || key === "HESPERIA_COVERAGE_OWNER_LAUNCHED") {
      delete childEnvironment[name];
    }
  }

  const execution = coverageExecution();
  const revision = spawnSync("git", ["rev-parse", "HEAD"], {
    cwd: repoPath,
    encoding: "utf8",
  });

  assert.ok(revision.status === 0 && revision.stdout.trim() === execution.revision);

  const outputRoot = join(repoPath, ".hesperia", "coverage", "installed-editor-runs");
  const outputDirectory = join(outputRoot, runId);
  const { population } = await seedCoverageSources(inventoryCoverageSources(repoPath), repoPath);

  await mkdir(outputRoot, { recursive: true });
  await mkdir(outputDirectory);
  assert.ok(bindCoverageOwnerRun({ runId, outputDirectory, population }));

  return {
    driver,
    runId,
    outputDirectory,
    execution,
    populationFingerprint: population.fingerprint,
    childEnvironment,
    children: [],
  };
}

export function recordInstalledEditorChild(
  coverage: InstalledEditorCoverage | undefined,
  role: ChildRole,
  argv: readonly string[],
  cwd: string,
  pid: number,
  exitCode: number,
): void {
  coverage?.children.push({ role, argv: [...argv], cwd, pid, exitCode });
}

export async function completeInstalledEditorCoverage(
  coverage: InstalledEditorCoverage | undefined,
  evidenceDirectory: string,
): Promise<void> {
  if (!coverage) return;

  const windows = process.platform === "win32";
  const requiredRoles: readonly ChildRole[] = windows
    ? ["install-editor-project", "editor", "install-native-eslint-project", "native-eslint-editor"]
    : ["install-native-eslint-project", "native-eslint-editor"];

  assert.deepEqual(
    coverage.children.map((child) => child.role),
    requiredRoles,
  );
  assert.ok(
    coverage.children.every(
      (child) => Number.isSafeInteger(child.pid) && child.pid > 0 && child.exitCode === 0,
    ),
  );

  const receiptNames = [
    "candidate.json",
    ...(windows
      ? ["editor-result.json", "native-eslint-cold-editor-result.json"]
      : ["linux-installed-native-eslint.json"]),
    "native-eslint-consumer-dependencies.json",
    "native-eslint-consumer.bun.lock",
  ];
  const receiptDirectory = join(coverage.outputDirectory, "receipts");

  await mkdir(receiptDirectory);

  const receipts: Record<string, ReturnType<typeof pin>> = {};

  for (const name of receiptNames) {
    const bytes = await boundedFile(join(evidenceDirectory, name));

    await writeFile(join(receiptDirectory, name), bytes, { flag: "wx" });
    receipts[name] = pin(bytes);
  }

  assert.ok(snapshotCoverageOwnerHits("driver"));

  const fragments: Record<string, ReturnType<typeof pin>> = {};
  const files = await readdir(coverage.outputDirectory);

  for (const kind of ["seed", "hits"]) {
    const prefix: string =
      [coverage.runId, ownerId, ownerId, kind, process.pid, threadId].join("-") + "-";
    const matching: string[] = files.filter(
      (name) => name.startsWith(prefix) && name.endsWith(".json"),
    );

    assert.equal(matching.length, 1, `Expected one original installed editor ${kind} fragment`);

    const name = matching[0]!;

    fragments[name] = pin(await boundedFile(join(coverage.outputDirectory, name)));
  }

  assert.equal(files.length, 3, "Unexpected installed editor capture output");

  const manifest = {
    format: "hesperia-installed-editor-coverage",
    version: 1,
    status: "completed",
    driver: coverage.driver,
    runId: coverage.runId,
    platform: process.platform,
    producerRepoPath: repoPath,
    execution: coverage.execution,
    populationFingerprint: coverage.populationFingerprint,
    owner: {
      pid: process.pid,
      argv: process.argv,
      cwd: process.cwd(),
      execPath: process.execPath,
      bunVersion: Bun.version,
    },
    children: coverage.children,
    fragments,
    receipts,
  };

  await writeFile(
    join(coverage.outputDirectory, "installed-editor-capture.json"),
    JSON.stringify(manifest) + "\n",
    { flag: "wx" },
  );
}
