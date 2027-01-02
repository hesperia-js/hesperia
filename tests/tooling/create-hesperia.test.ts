import { expect, spyOn, test } from "bun:test";
import { mkdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  runCreatorWithConpty,
  type CreatorConptyTransport,
} from "./create-hesperia-conpty-helper.ts";
import { preflightCreatorArguments } from "../../packages/create-hesperia/src/cli-arguments.ts";
import type { CreatorOutputChunk } from "../../packages/create-hesperia/src/installer.ts";
import {
  executeCreator,
  resolveCreator,
  type CreatorPlan,
  type CreatorResult,
  type CreatorRequest,
  type CreatorStopReport,
} from "../../packages/create-hesperia/src/creator.ts";

const creator = resolve(import.meta.dir, "../../packages/create-hesperia/src/cli.ts");

function quoteShellExecutable(executable: string): string {
  if (!isAbsolute(executable)) {
    throw new Error("Expected process.execPath to identify the actual Bun executable absolutely");
  }

  if (process.platform === "win32") {
    if (/["%!]/u.test(executable)) {
      throw new Error("The Bun executable path contains an unsafe cmd.exe metacharacter");
    }

    return '"' + executable + '"';
  }

  return "'" + executable.replaceAll("'", "'" + '"' + "'" + '"' + "'") + "'";
}

function prepareLocalPostinstall(destination: string, source: string): void {
  const manifestPath = join(destination, "package.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
    scripts?: Record<string, string>;
  };

  manifest.dependencies = {};
  manifest.devDependencies = {};
  manifest.scripts = {
    ...manifest.scripts,
    postinstall: quoteShellExecutable(process.execPath) + " postinstall.mjs",
  };
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  writeFileSync(join(destination, "postinstall.mjs"), source);
}

function capturedText(chunks: readonly CreatorOutputChunk[], channel: "stdout" | "stderr"): string {
  const selected = chunks.filter((chunk) => chunk.channel === channel);
  const output = new Uint8Array(
    selected.reduce((total, chunk) => total + chunk.bytes.byteLength, 0),
  );
  let offset = 0;

  for (const chunk of selected) {
    output.set(chunk.bytes, offset);
    offset += chunk.bytes.byteLength;
  }

  return new TextDecoder().decode(output);
}

const creatorFixtureDeadlineMs = 20_000;

function createCreatorFixtureDeadline(message: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), creatorFixtureDeadlineMs);
  });

  return {
    wait<T>(pending: Promise<T>): Promise<T> {
      return Promise.race([pending, deadline]);
    },
    clear() {
      if (timer !== undefined) clearTimeout(timer);
    },
  };
}

function describeCleanupFailure(error: unknown): string {
  try {
    return error instanceof Error ? error.message : String(error);
  } catch {
    return "An unprintable cleanup error occurred.";
  }
}

async function cleanupCreatorFixture(
  root: string,
  operation: ReturnType<typeof executeCreator> | undefined,
): Promise<void> {
  if (operation === undefined) {
    await rm(root, { recursive: true, force: true });

    return;
  }

  let result: CreatorResult | undefined;
  let stopReport: CreatorStopReport | undefined;
  let resultFailure: unknown;
  let stopFailure: unknown;
  let retirementFailure: unknown;
  let retirementConfirmed = false;
  const resultObserved = operation.result.then(
    (value) => {
      result = value;
    },
    (error: unknown) => {
      resultFailure = error;
    },
  );
  let stopObserved: Promise<void>;

  try {
    stopObserved = operation
      .requestStop(new Error("The test is closing the creator fixture."))
      .then(
        (value) => {
          stopReport = value;
        },
        (error: unknown) => {
          stopFailure = error;
        },
      );
  } catch (error) {
    stopFailure = error;
    stopObserved = Promise.resolve();
  }

  const retirementObserved = operation.retired.then(
    () => {
      retirementConfirmed = true;
    },
    (error: unknown) => {
      retirementFailure = error;
    },
  );
  const deadline = createCreatorFixtureDeadline(
    "Creator fixture retirement exceeded its bounded cleanup deadline.",
  );

  try {
    await deadline.wait(Promise.all([resultObserved, stopObserved, retirementObserved]));

    if (!retirementConfirmed) {
      throw new Error("Creator operation retirement was not positively confirmed.");
    }
  } catch (error) {
    const resources =
      result?.status === "cancelled" || result?.status === "failed"
        ? result.resources
        : stopReport?.resources;
    const evidence = [
      "result=" + (result?.status ?? (resultFailure === undefined ? "pending" : "rejected")),
      "stop=" + (stopReport?.status ?? (stopFailure === undefined ? "pending" : "rejected")),
      "retirement=" +
        (retirementConfirmed
          ? "confirmed"
          : retirementFailure === undefined
            ? "pending"
            : "rejected: " + describeCleanupFailure(retirementFailure)),
      "resources=" + (resources === undefined ? "unavailable" : JSON.stringify(resources)),
      ...(resultFailure === undefined
        ? []
        : ["resultFailure=" + describeCleanupFailure(resultFailure)]),
      ...(stopFailure === undefined ? [] : ["stopFailure=" + describeCleanupFailure(stopFailure)]),
    ].join("; ");

    throw new Error(
      "Preserved creator fixture at " +
        root +
        " because retirement could not be confirmed before cleanup. " +
        evidence,
      { cause: error },
    );
  } finally {
    deadline.clear();
  }

  await rm(root, { recursive: true, force: true });
}

async function finishCreatorFixtureTest(
  root: string,
  operation: ReturnType<typeof executeCreator> | undefined,
  testFailed: boolean,
  testFailure: unknown,
): Promise<void> {
  try {
    await cleanupCreatorFixture(root, operation);
  } catch (cleanupFailure) {
    if (testFailed) {
      throw new AggregateError(
        [testFailure, cleanupFailure],
        "The original test failure and bounded fixture-cleanup failure are both retained.",
      );
    }

    throw cleanupFailure;
  }

  if (testFailed) throw testFailure;
}

interface CommandResult {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly transport?: CreatorConptyTransport;
}

async function runCreator(
  cwd: string,
  args: readonly string[],
  preload?: string,
  env: Record<string, string | undefined> = process.env,
  useWindowsConpty = false,
): Promise<CommandResult> {
  if (useWindowsConpty) {
    if (process.platform !== "win32") {
      throw new Error("Creator ConPTY command mode is reserved for the Windows cancellation case.");
    }

    const readyPath = env.HESPERIA_CREATOR_TEST_READY_PATH;

    if (typeof readyPath !== "string") {
      throw new Error("Creator ConPTY cancellation marker path is missing.");
    }

    return runCreatorWithConpty({
      cwd,
      entryPath: creator,
      args,
      ...(preload === undefined ? {} : { preload }),
      env,
      readyPath,
    });
  }

  const adapterPath = process.env.HESPERIA_CREATOR_CLI_CAPTURE_ADAPTER;

  if (adapterPath) {
    const adapter = (await import(pathToFileURL(resolve(adapterPath)).href)) as {
      runCreatorCli(input: {
        readonly cwd: string;
        readonly execPath: string;
        readonly entryPath: string;
        readonly args: readonly string[];
        readonly preload?: string;
        readonly env: Record<string, string | undefined>;
      }): Promise<CommandResult>;
    };

    return adapter.runCreatorCli({
      cwd,
      execPath: process.execPath,
      entryPath: creator,
      args,
      ...(preload === undefined ? {} : { preload }),
      env,
    });
  }

  const command = [process.execPath];

  if (preload) command.push("--preload", preload);

  command.push(creator, ...args);

  const child = Bun.spawn(command, { cwd, env, stdout: "pipe", stderr: "pipe" });
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);

  return { exitCode, stdout, stderr };
}

async function withBoundedCreatorCommandFixture(
  prefix: string,
  runCase: (
    root: string,
    runCommand: (
      args: readonly string[],
      preload: string | undefined,
      env: Record<string, string | undefined>,
      inspect: (result: CommandResult) => void | boolean | Promise<void | boolean>,
      useWindowsConpty?: boolean,
    ) => Promise<void>,
  ) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  let commandOutcome: Promise<CommandResult> | undefined;
  let commandSettled = false;
  let fixtureCleanupAllowed = false;
  let caseFailed = false;
  let caseFailure: unknown;

  const runCommand = async (
    args: readonly string[],
    preload: string | undefined,
    env: Record<string, string | undefined>,
    inspect: (result: CommandResult) => void | boolean | Promise<void | boolean>,
    useWindowsConpty = false,
  ): Promise<void> => {
    if (commandOutcome !== undefined) {
      throw new Error("A creator command fixture can own only one CLI child.");
    }

    const pendingCommand = runCreator(root, args, preload, env, useWindowsConpty).then((result) => {
      commandSettled = true;
      fixtureCleanupAllowed = hasPublicCreatorRetirement(result.stdout);

      return result;
    });

    commandOutcome = pendingCommand;
    const bodyDeadline = createCreatorFixtureDeadline(
      "Creator CLI child and output streams exceeded the 20-second body bound.",
    );

    try {
      const result = await bodyDeadline.wait(pendingCommand);

      const cleanupAllowed = await inspect(result);

      if (cleanupAllowed === false) {
        fixtureCleanupAllowed = false;
        throw new Error("Creator operation retirement was not positively confirmed.");
      }
    } finally {
      bodyDeadline.clear();
    }
  };

  try {
    await runCase(root, runCommand);
  } catch (error) {
    caseFailed = true;
    caseFailure = error;
  }

  let cleanupFailure: unknown;

  const pendingCommand = commandOutcome;

  if (pendingCommand !== undefined && !commandSettled) {
    const cleanupDeadline = createCreatorFixtureDeadline(
      "Creator CLI child and both output streams remained unconfirmed at the cleanup bound.",
    );

    try {
      await cleanupDeadline.wait(pendingCommand);
      commandSettled = true;
    } catch (error) {
      if (!commandSettled) {
        cleanupFailure = new Error(
          `Preserved creator CLI fixture at ${root} because child exit and both output streams were not positively confirmed.`,
          { cause: error },
        );
      }
    } finally {
      cleanupDeadline.clear();
    }
  }

  if (commandOutcome === undefined || (commandSettled && fixtureCleanupAllowed)) {
    try {
      await rm(root, { recursive: true, force: true });
    } catch (error) {
      cleanupFailure = error;
    }
  } else if (commandSettled && !fixtureCleanupAllowed) {
    cleanupFailure = new Error(
      `Preserved creator CLI fixture at ${root} because operation retirement was not positively confirmed.`,
    );
  }

  if (caseFailed && cleanupFailure !== undefined) {
    throw new AggregateError(
      [caseFailure, cleanupFailure],
      "The original Creator CLI case failure and bounded fixture-cleanup failure are both retained.",
    );
  }

  if (cleanupFailure !== undefined) throw cleanupFailure;

  if (caseFailed) throw caseFailure;
}

function parseSingleCreatorJsonResult(stdout: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(stdout);

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Creator JSON stdout did not contain one result object.");
  }

  const result = parsed as Record<string, unknown>;
  const allowedResultKeys = new Set([
    "schemaVersion",
    "status",
    "projectRoot",
    "packageName",
    "installation",
    "message",
    "cleanup",
    "retirement",
  ]);

  expect(Object.keys(result).every((key) => allowedResultKeys.has(key))).toBe(true);
  expect(result.schemaVersion).toBe(1);

  if (result.cleanup !== undefined) {
    if (
      typeof result.cleanup !== "object" ||
      result.cleanup === null ||
      Array.isArray(result.cleanup)
    ) {
      throw new Error("Creator JSON cleanup was not an object.");
    }

    const cleanup = result.cleanup as Record<string, unknown>;

    expect(
      Object.keys(cleanup).every(
        (key) => key === "status" || key === "retainedPaths" || key === "reason",
      ),
    ).toBe(true);

    if (typeof cleanup.status !== "string") {
      throw new Error("Creator JSON cleanup status was not a string.");
    }

    expect(["not-needed", "complete", "retained"]).toContain(cleanup.status);
    expect(Array.isArray(cleanup.retainedPaths)).toBe(true);
    expect((cleanup.retainedPaths as unknown[]).every((path) => typeof path === "string")).toBe(
      true,
    );

    if (cleanup.reason !== undefined) expect(typeof cleanup.reason).toBe("string");
  }

  return result;
}

function hasPublicCreatorRetirement(stdout: string): boolean {
  try {
    const parsed: unknown = JSON.parse(stdout);

    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return false;

    const result = parsed as Record<string, unknown>;

    return (
      result.schemaVersion === 1 &&
      (result.retirement === "complete" || result.retirement === "not-started")
    );
  } catch {
    return false;
  }
}

function creatorLocalInstallerPreloadSource(observeConptyInterrupt = false): string {
  return [
    'import { readFileSync, writeFileSync } from "node:fs";',
    observeConptyInterrupt
      ? 'import { dirname, isAbsolute, join, resolve } from "node:path";'
      : 'import { join } from "node:path";',
    ...(observeConptyInterrupt ? creatorConptyInterruptPreload() : []),
    "const originalSpawn = Bun.spawn;",
    "Bun.spawn = (command, options = {}) => {",
    '  if (Array.isArray(command) && command[0] === process.execPath && command[1] === "install") {',
    '    if (typeof options.cwd !== "string") throw new Error("Installer cwd was not provided.");',
    "    const markerPath = process.env.HESPERIA_CREATOR_TEST_INSTALL_MARKER;",
    "    const postinstallSource = process.env.HESPERIA_CREATOR_TEST_POSTINSTALL_SOURCE;",
    "    const installExecutable = process.env.HESPERIA_CREATOR_TEST_INSTALL_EXECUTABLE;",
    '    if (typeof markerPath !== "string" ||',
    '        typeof postinstallSource !== "string" || typeof installExecutable !== "string") {',
    '      throw new Error("The local installer fixture is incomplete.");',
    "    }",
    '    const manifestPath = join(options.cwd, "package.json");',
    '    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));',
    "    writeFileSync(markerPath, JSON.stringify({ command, cwd: options.cwd, manifest }));",
    "    manifest.dependencies = {};",
    "    manifest.devDependencies = {};",
    '    manifest.scripts = { ...manifest.scripts, postinstall: installExecutable + " postinstall.mjs" };',
    '    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\\n");',
    '    writeFileSync(join(options.cwd, "postinstall.mjs"), postinstallSource);',
    ...(observeConptyInterrupt
      ? [
          "    const child = originalSpawn(command, options);",
          "    if (observeInterrupt && command.length === 2 && options.cwd === destination) {",
          "      installerPid = child.pid;",
          "      installerSpawns += 1;",
          "      callbackExit.installerSpawns = installerSpawns;",
          "      callbackExit.installerPid = installerPid;",
          "      if (installerSpawns > 1) invalidateInterrupt();",
          "      else {",
          '        try { writeFileSync(ready + ".cli-interrupt-armed", JSON.stringify({',
          "          nonce, pid: process.pid, parentPid: process.ppid, installerPid,",
          '        }), { flag: "wx" }); } catch {}',
          "      }",
          "    }",
          "    return child;",
        ]
      : []),
    "  }",
    "  return originalSpawn(command, options);",
    "};",
  ].join("\n");
}

function creatorConptyInterruptPreload(): string[] {
  return [
    "const nonce = process.env.HESPERIA_CREATOR_TEST_CONPTY_NONCE;",
    "const ready = process.env.HESPERIA_CREATOR_TEST_READY_PATH;",
    "const [,, destination, hostFlag, host, jsonFlag] = process.argv;",
    'const observeInterrupt = process.platform === "win32" &&',
    '  typeof nonce === "string" && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(nonce) &&',
    '  typeof destination === "string" && isAbsolute(destination) &&',
    '  ready === join(dirname(destination), "postinstall-ready") &&',
    "  process.argv.length === 6 &&",
    '  hostFlag === "--host" && host === "elysia" && jsonFlag === "--json" &&',
    '  resolve(process.argv[1] || "") === ' + JSON.stringify(creator) + ";",
    "let installerPid;",
    "let installerSpawns = 0;",
    "let matchedAborts = 0;",
    'const callbackExit = { nonce, installerSpawns: 0, installerPid: 0, write: "unobserved" };',
    "function invalidateInterrupt() {",
    '  try { writeFileSync(ready + ".cli-interrupt-invalid", "", { flag: "wx" }); } catch {}',
    "}",
    "if (observeInterrupt) {",
    "  try {",
    '    Object.defineProperty(globalThis, Symbol.for("hesperia.creator.callback-exit"), {',
    "      value: callbackExit,",
    "    });",
    "  } catch {}",
    "  const originalAbort = AbortController.prototype.abort;",
    "  AbortController.prototype.abort = function (...args) {",
    "    const result = Reflect.apply(originalAbort, this, args);",
    "    try {",
    "      const reason = args[0];",
    '      if (installerSpawns === 1 && reason instanceof Error && reason.name === "SIGINT" &&',
    '          reason.message === "Creation cancelled." && this.signal.reason === reason) {',
    "        matchedAborts += 1;",
    "        if (matchedAborts > 1) {",
    '          callbackExit.write = "unknown";',
    "          invalidateInterrupt();",
    "        } else {",
    "          const payload = JSON.stringify({",
    '            nonce, pid: process.pid, parentPid: process.ppid, installerPid, signal: "SIGINT",',
    "          });",
    '          callbackExit.write = "write-threw";',
    '          writeFileSync(ready + ".cli-interrupt", payload, { flag: "wx" });',
    '          callbackExit.write = "write-succeeded";',
    "        }",
    "      } else {",
    "        try {",
    '          if (installerSpawns === 1 && callbackExit.write === "unobserved" &&',
    '              reason instanceof Error && reason.name === "SIGINT" &&',
    '              reason.message === "Creation cancelled.") callbackExit.write = "predicate-refused";',
    "        } catch {}",
    "      }",
    "    } catch {",
    "      // The actual abort has already run. Refuse incomplete or duplicate evidence.",
    "      invalidateInterrupt();",
    "    }",
    "    return result;",
    "  };",
    "}",
  ];
}

function creatorReadySignalPreloadSource(): string {
  return [
    'import { watch } from "node:fs";',
    'import { basename, dirname } from "node:path";',
    "const readyPath = process.env.HESPERIA_CREATOR_TEST_READY_PATH;",
    'if (typeof readyPath !== "string") throw new Error("The Creator cancellation marker path is missing.");',
    "const directory = dirname(readyPath);",
    "const markerName = basename(readyPath);",
    "let signalled = false;",
    "const watcher = watch(directory, (_eventType, filename) => {",
    "  if (signalled || (filename !== null && filename.toString() !== markerName)) return;",
    '  try { if (readFileSync(readyPath, "utf8") !== "ready") return; } catch { return; }',
    "  signalled = true;",
    "  watcher.close();",
    "  clearTimeout(watcherDeadline);",
    '  writeFileSync(join(directory, "signal-sent"), "SIGINT");',
    '  process.kill(process.pid, "SIGINT");',
    "});",
    "const watcherDeadline = setTimeout(() => watcher.close(), 12_000);",
    "watcherDeadline.unref();",
  ].join("\n");
}

test("requires an explicit destination and creates nothing when it is missing", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-create-no-destination-"));

  try {
    const result = await runCreator(root, []);

    expect(result.exitCode).not.toBe(0);

    expect(result.stderr).toContain("Usage: bun create hesperia <destination> [--no-install]");

    expect(await readdir(root)).toStrictEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("prints creator help with the existing usage and available options", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-create-help-"));

  try {
    for (const flag of ["--help", "-h"]) {
      const result = await runCreator(root, [flag]);

      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain(
        "Usage: bun create hesperia <destination> [--no-install] [--host <elysia|none>]",
      );
      expect(result.stdout).toContain("--no-install");
      expect(result.stdout).toContain("--host <elysia|none>");
      expect(result.stdout).toContain("--development-runtime <bun|deployment>");
      expect(result.stdout).toContain("-h, --help");
      expect(result.stdout).toContain("--version");
      expect(result.stderr).toBe("");
    }

    expect(await readdir(root)).toStrictEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("prints the raw create-hesperia package version", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-create-version-"));
  const manifest = JSON.parse(
    await readFile(resolve(import.meta.dir, "../../packages/create-hesperia/package.json"), "utf8"),
  ) as { version: string };

  try {
    const result = await runCreator(root, ["--version"]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe(`${manifest.version}\n`);
    expect(result.stderr).toBe("");
    expect(await readdir(root)).toStrictEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("keeps malformed creator errors ahead of mixed help or version tokens", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-create-mixed-metadata-"));

  try {
    const invalidHost = await runCreator(root, ["--host", "unknown", "--help"]);

    expect(invalidHost.exitCode).toBe(1);
    expect(invalidHost.stdout).toBe("");
    expect(invalidHost.stderr).toContain(
      'Unknown host integration "unknown". Choose "elysia" or "none".',
    );

    const mixedVersion = await runCreator(root, ["example", "--version"]);

    expect(mixedVersion.exitCode).toBe(1);
    expect(mixedVersion.stdout).toBe("");
    expect(mixedVersion.stderr).toContain("Unknown option: --version");
    expect(await readdir(root)).toStrictEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("resolves a creator plan without creating its destination", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-create-resolve-"));
  const destination = join(root, "deferred-app");

  try {
    const plan = resolveCreator({
      destination,
      hostIntegration: "none",
      install: false,
    });

    expect(plan.projectRoot).toBe(destination);
    expect(plan.packageName).toBe("deferred-app");
    expect(plan.developmentRuntime).toBe("bun");

    const explicitPlan = resolveCreator({
      destination,
      hostIntegration: "none",
      developmentRuntime: "bun",
      install: false,
    });

    expect(explicitPlan.developmentRuntime).toBe("bun");
    expect(await readdir(root)).toStrictEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects malformed runtime requests and plans before writing", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-create-invalid-request-"));
  const destination = join(root, "valid-app");
  const invalidRequests: readonly unknown[] = [
    { destination: "", hostIntegration: "none", install: false },
    { destination, hostIntegration: "express", install: false },
    { destination, hostIntegration: "none", install: "false" },
    {
      destination,
      hostIntegration: "none",
      developmentRuntime: "node",
      install: false,
    },
    {
      destination,
      hostIntegration: "none",
      developmentRuntime: null,
      install: false,
    },
    {
      destination,
      hostIntegration: "none",
      developmentRuntime: 1,
      install: false,
    },
    {
      destination,
      hostIntegration: "none",
      developmentRuntime: {},
      install: false,
    },
  ];

  try {
    for (const request of invalidRequests) {
      expect(() => resolveCreator(request as CreatorRequest)).toThrow(TypeError);
    }

    const validPlan = resolveCreator({
      destination,
      hostIntegration: "none",
      install: false,
    });

    expect(validPlan.developmentRuntime).toBe("bun");
    const invalidPlan = { ...validPlan, packageName: "different-app" } as CreatorPlan;

    expect(() => executeCreator(invalidPlan, { signal: new AbortController().signal })).toThrow(
      "Creator plan package name does not match its destination.",
    );

    const installPlan = resolveCreator({
      destination: join(root, "missing-installer-output"),
      hostIntegration: "none",
      install: true,
    });

    expect(() => executeCreator(installPlan, { signal: new AbortController().signal })).toThrow(
      "Dependency installation requires an output mode.",
    );

    const unavailableRuntimeMessage =
      'The deployment runtime is unavailable for this starter. Choose "bun".';

    for (const hostIntegration of ["none", "elysia"] as const) {
      expect(() =>
        resolveCreator({
          destination,
          hostIntegration,
          developmentRuntime: "deployment",
          install: false,
        }),
      ).toThrow(unavailableRuntimeMessage);

      const unavailablePlan = {
        ...validPlan,
        hostIntegration,
        developmentRuntime: "deployment",
      } as CreatorPlan;

      expect(() =>
        executeCreator(unavailablePlan, { signal: new AbortController().signal }),
      ).toThrow(unavailableRuntimeMessage);
    }

    const missingRuntimePlan = {
      packageName: validPlan.packageName,
      projectRoot: validPlan.projectRoot,
      hostIntegration: validPlan.hostIntegration,
      install: validPlan.install,
    } as unknown as CreatorPlan;

    expect(() =>
      executeCreator(missingRuntimePlan, { signal: new AbortController().signal }),
    ).toThrow(TypeError);

    expect(await readdir(root)).toStrictEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

async function checkElysiaStarter(hostArgs: readonly string[]): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "hesperia-create-no-install-"));
  const destination = join(root, "My App");

  try {
    const result = await runCreator(root, [destination, ...hostArgs, "--no-install"]);

    expect(result.exitCode).toBe(0);

    expect(result.stdout).toContain("Dependencies were not installed");

    expect(await readdir(destination)).not.toContain("node_modules");

    const manifest = JSON.parse(await readFile(join(destination, "package.json"), "utf8")) as {
      name: string;
      scripts: Record<string, string>;
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };

    expect(manifest.name).toBe("my-app");

    expect(manifest.scripts).toStrictEqual({
      dev: "hesperia dev",
      build: "hesperia build",
      preview: "bun run build && bun src/server-entry.ts",
      start: "bun src/server-entry.ts",
      check: "hesperia check",
    });

    expect(manifest.dependencies).toStrictEqual({
      "@elysia/eden": "2.0.0-rc.1",
      "@hesperia/elysia": "1.0.0-alpha.3",
      "@hesperia/hosting": "1.0.0-alpha.3",
      aeolia: "1.0.0-alpha.2",
      elysia: "2.0.0-rc.1",
      hesperia: "1.0.0-alpha.3",
    });

    const languageServerManifest = JSON.parse(
      await readFile(
        resolve(import.meta.dir, "../../packages/language-server/package.json"),
        "utf8",
      ),
    ) as { version: string };

    expect(manifest.devDependencies).toStrictEqual({
      "@hesperia/language-server": languageServerManifest.version,
      "@hesperia/tooling": "1.0.0-alpha.3",
      "@types/bun": "1.4.2",
      typescript: "7.0.2",
    });

    expect(await readdir(join(destination, "src"))).toContain("server.ts");

    expect(await readdir(join(destination, "src"))).toContain("server-entry.ts");

    expect(await readdir(join(destination, "src"))).toContain("server-internals.ts");

    expect(await readdir(join(destination, "src"))).toContain("client.ts");

    const shell = await readFile(join(destination, "app.tsx"), "utf8");

    expect(shell).toContain('import "./src/styles.css"');

    expect(shell).toContain('<html lang="en">');

    expect(shell).toContain("{props.children()}");

    expect(shell).toContain("<title>my-app</title>");

    expect(await readFile(join(destination, "src/styles.css"), "utf8")).toContain("body {");

    expect(await readFile(join(destination, "src/styles.d.ts"), "utf8")).toContain(
      'declare module "*.css"',
    );

    const page = await readFile(join(destination, "src/routes/+page.tsx"), "utf8");

    expect(page).toContain('import * as client from "hesperia/client"');

    expect(page).toContain("client.state(0)");

    expect(page).toContain("count.update((value) => value + 1)");

    expect(await readFile(join(destination, "src/routes/+loading.tsx"), "utf8")).toContain(
      "Loading…",
    );

    expect(await readFile(join(destination, "app.config.ts"), "utf8")).toContain(
      "pageCacheSize: 5",
    );

    expect(await readFile(join(destination, "hesperia.config.ts"), "utf8")).toContain(
      'mountURL: "/"',
    );

    expect(await readFile(join(destination, "hesperia.config.ts"), "utf8")).toContain(
      'developmentRuntime: "bun"',
    );

    expect(await readFile(join(destination, "hesperia.config.ts"), "utf8")).toContain(
      'elysia({ serverModule: "./src/server.ts", appExport: "app" })',
    );

    expect(await readFile(join(destination, "hesperia.d.ts"), "utf8")).toContain(
      "HESPERIA GENERATED PAGE ROUTES",
    );

    expect(
      JSON.parse(await readFile(join(destination, ".vscode/extensions.json"), "utf8")),
    ).toStrictEqual({ recommendations: ["hesperia.hesperia-vscode"] });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("creates the default Elysia frontend without installing when requested", async () => {
  await checkElysiaStarter([]);
});

test("--host elysia creates the Elysia starter without installing", async () => {
  await checkElysiaStarter(["--host", "elysia"]);
});

test("cancels an explicit Elysia JSON install after the local postinstall starts", async () => {
  await withBoundedCreatorCommandFixture(
    "hesperia-create-host-elysia-json-cancel-",
    async (root, runCommand) => {
      const destination = join(root, "elysia-app");
      const marker = join(root, "install.json");
      const readyPath = join(root, "postinstall-ready");
      const preload = join(root, "creator-json-cancel-preload.mjs");
      const useWindowsConpty = process.platform === "win32";
      const postinstallSource = [
        useWindowsConpty
          ? 'import { readFileSync, writeFileSync, writeSync } from "node:fs";'
          : 'import { writeFileSync, writeSync } from "node:fs";',
        'writeSync(1, "HESPERIA_JSON_CANCEL_STDOUT\\n");',
        'writeSync(2, "HESPERIA_JSON_CANCEL_STDERR\\n");',
        'writeFileSync(process.env.HESPERIA_CREATOR_TEST_READY_PATH, "ready");',
        "setTimeout(() => {",
        ...(useWindowsConpty
          ? [
              "  const ready = process.env.HESPERIA_CREATOR_TEST_READY_PATH;",
              '  let fallback = "fired";',
              "  try {",
              '    if (readFileSync(ready + ".etx", "utf8") === "one") fallback = "saw-etx";',
              "  } catch {",
              "    // The timer fired, but the order is unknown.",
              "  }",
              "  try {",
              '    writeFileSync(ready + ".fallback", fallback, { flag: "wx" });',
              "  } catch {",
              "    // Keep the original exit even if the observation cannot be recorded.",
              "  }",
              '  if (fallback === "saw-etx" && process.env.HESPERIA_CREATOR_TEST_CONPTY_NONCE) {',
              "    try {",
              '      const marker = readFileSync(ready + ".cli-interrupt", "utf8");',
              "      if (marker.length <= 512) {",
              "        const sample = JSON.parse(marker);",
              '        if (sample?.signal === "SIGINT" &&',
              "            sample.nonce === process.env.HESPERIA_CREATOR_TEST_CONPTY_NONCE) {",
              '          writeFileSync(ready + ".fallback-interrupt", marker, { flag: "wx" });',
              "        }",
              "      }",
              "    } catch {",
              "      // A read or write failure supplies no ordering evidence.",
              "    }",
              "  }",
            ]
          : []),
        "  process.exit(9);",
        "}, 8_000);",
      ].join("\n");

      await writeFile(
        preload,
        creatorLocalInstallerPreloadSource(useWindowsConpty) +
          (useWindowsConpty ? "" : "\n" + creatorReadySignalPreloadSource()),
      );

      await runCommand(
        [destination, "--host", "elysia", "--json"],
        preload,
        {
          ...process.env,
          HESPERIA_CREATOR_TEST_INSTALL_MARKER: marker,
          HESPERIA_CREATOR_TEST_POSTINSTALL_SOURCE: postinstallSource,
          HESPERIA_CREATOR_TEST_INSTALL_EXECUTABLE: quoteShellExecutable(process.execPath),
          HESPERIA_CREATOR_TEST_READY_PATH: readyPath,
        },
        async (result) => {
          const readyMarker = await readFile(readyPath, "utf8").then(
            (value) => ({ status: "read" as const, value }),
            (error: unknown) => ({ status: "unreadable" as const, error: String(error) }),
          );
          const signalMarker = useWindowsConpty
            ? undefined
            : await readFile(join(root, "signal-sent"), "utf8").then(
                (value) => ({ status: "read" as const, value }),
                (error: unknown) => ({ status: "unreadable" as const, error: String(error) }),
              );

          expect(
            result.exitCode,
            JSON.stringify({
              stdout: result.stdout,
              stderr: result.stderr,
              readyMarker,
              signalMarker,
            }),
          ).toBe(130);
          const json = parseSingleCreatorJsonResult(result.stdout);

          if (json.retirement !== "complete") return false;

          expect(json.status).toBe("cancelled");
          expect(json.projectRoot).toBe(resolve(destination));
          expect(json.packageName).toBe("elysia-app");
          expect("installation" in json).toBe(false);
          expect("message" in json).toBe(false);
          expect(json.cleanup).toMatchObject({ status: "retained" });
          const cleanup = json.cleanup as { retainedPaths: string[] };

          expect(cleanup.retainedPaths).toContain(resolve(destination));
          expect(result.stderr).toContain("Creation cancelled.");
          expect(result.stderr).toContain("HESPERIA_JSON_CANCEL_STDOUT");
          expect(result.stderr).toContain("HESPERIA_JSON_CANCEL_STDERR");
          expect(readyMarker).toStrictEqual({ status: "read", value: "ready" });

          if (useWindowsConpty) {
            const transport = result.transport;

            expect(transport).toBeDefined();

            if (!transport) throw new Error("Expected Windows Creator ConPTY transport evidence.");

            expect(transport.etxAttempted).toBe(true);
            expect(transport.etxWriteBytes).toBe(1);
            expect(transport.etxWriteError).toBeUndefined();
            expect(transport.readyWatchError).toBeUndefined();
            expect(transport.readyWatchTimedOut).toBe(false);
            expect(transport.wrapperSignals).toBeGreaterThan(0);
            expect(transport.wrapperExitCode).toBe(0);
            expect(transport.terminalExitCode).toBe(0);
            expect(transport.terminalExitSignal).toBeNull();
            expect(transport.terminalClosed).toBe(true);
            expect(transport.terminalHandleClosed).toBe(true);
            expect(transport.terminalCloseError).toBeUndefined();
            expect(transport.terminalOutput).toContain("CREATOR_CONPTY_WRAPPER_FINISHED");
          } else {
            expect(signalMarker).toStrictEqual({ status: "read", value: "SIGINT" });
          }

          const installRecord = JSON.parse(await readFile(marker, "utf8")) as {
            command: string[];
            cwd: string;
            manifest: {
              dependencies: Record<string, string>;
              scripts: Record<string, string>;
            };
          };

          expect(installRecord.command).toStrictEqual([process.execPath, "install"]);
          expect(installRecord.cwd).toBe(destination);
          expect(installRecord.manifest.dependencies["@hesperia/elysia"]).toBe("1.0.0-alpha.3");
          expect(installRecord.manifest.dependencies["@elysia/eden"]).toBe("2.0.0-rc.1");
          expect(installRecord.manifest.scripts.preview).toBe(
            "bun run build && bun src/server-entry.ts",
          );
          expect(installRecord.manifest.scripts.start).toBe("bun src/server-entry.ts");

          expect(await readdir(join(destination, "src"))).toContain("server.ts");
          expect(await readdir(join(destination, "src"))).toContain("client.ts");
          expect(await readdir(join(destination, "src"))).toContain("server-internals.ts");
          expect(await readFile(join(destination, "hesperia.config.ts"), "utf8")).toContain(
            'elysia({ serverModule: "./src/server.ts", appExport: "app" })',
          );

          return true;
        },
        useWindowsConpty,
      );
    },
  );
}, 45_000);

test("--host none creates the frontend-only starter without installing", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-create-host-none-"));
  const destination = join(root, "frontend-app");

  try {
    const result = await runCreator(root, [destination, "--host", "none", "--no-install"]);

    expect(result.exitCode).toBe(0);

    expect(result.stdout).toContain("Dependencies were not installed");

    expect(await readdir(destination)).not.toContain("node_modules");

    const manifest = JSON.parse(await readFile(join(destination, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
      dependencies: Record<string, string>;
    };

    expect(manifest.dependencies).toStrictEqual({
      aeolia: "1.0.0-alpha.2",
      hesperia: "1.0.0-alpha.3",
    });

    expect(manifest.scripts).toStrictEqual({
      dev: "hesperia dev",
      build: "hesperia build",
      preview: "hesperia preview",
      check: "hesperia check",
    });

    expect(await readdir(join(destination, "src"))).not.toContain("server.ts");

    expect(await readdir(join(destination, "src"))).not.toContain("client.ts");

    expect(await readdir(join(destination, "src"))).not.toContain("server-internals.ts");

    const configuration = await readFile(join(destination, "hesperia.config.ts"), "utf8");

    expect(configuration).not.toContain("plugins");
    expect(configuration).toContain('developmentRuntime: "bun"');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("preserves creator flag ordering and emits one skipped JSON result", async () => {
  await withBoundedCreatorCommandFixture(
    "hesperia-create-flag-order-json-",
    async (root, runCommand) => {
      const destination = join(root, "ordered-app");

      await runCommand(
        [
          "--host",
          "none",
          "--development-runtime",
          "bun",
          "--no-install",
          destination,
          "--host",
          "elysia",
          "--no-install",
          "--json",
        ],
        undefined,
        process.env,
        async (result) => {
          expect(result.exitCode).toBe(0);
          const json = parseSingleCreatorJsonResult(result.stdout);

          if (json.retirement !== "complete") return false;

          expect(json.status).toBe("created");
          expect(json.projectRoot).toBe(resolve(destination));
          expect(json.packageName).toBe("ordered-app");
          expect(json.installation).toBe("skipped");
          expect(json.cleanup).toMatchObject({ status: "not-needed" });
          expect("message" in json).toBe(false);
          expect(result.stderr).toContain("Created ordered-app");
          expect(result.stderr).toContain("Dependencies were not installed");
          expect(await readdir(join(destination, "src"))).toContain("server.ts");
          expect(await readdir(destination)).not.toContain("node_modules");
        },
      );
    },
  );
}, 45_000);

test("reports unknown-host preflight failure as one safe JSON result", async () => {
  await withBoundedCreatorCommandFixture(
    "hesperia-create-host-invalid-json-",
    async (root, runCommand) => {
      const destination = join(root, "invalid-app");

      await runCommand(
        [destination, "--host", "express", "--no-install", "--json"],
        undefined,
        process.env,
        async (result) => {
          expect(result.exitCode).toBe(1);
          const json = parseSingleCreatorJsonResult(result.stdout);

          expect(Object.keys(json).sort()).toStrictEqual([
            "message",
            "retirement",
            "schemaVersion",
            "status",
          ]);
          expect(json.status).toBe("failed");
          expect(json.retirement).toBe("not-started");
          expect(json.message).toBe(
            'Unknown host integration "express". Choose "elysia" or "none".\n' +
              "Usage: bun create hesperia <destination> [--no-install] [--host <elysia|none>] " +
              "[--development-runtime <bun|deployment>] [--interactive | --no-interactive] [--json]",
          );
          expect("projectRoot" in json).toBe(false);
          expect("packageName" in json).toBe(false);
          expect("cleanup" in json).toBe(false);
          expect("installation" in json).toBe(false);
          expect(result.stderr).toContain('Unknown host integration "express"');
          expect(await readdir(root)).toStrictEqual([]);
        },
      );
    },
  );
}, 45_000);

test("rejects a missing host value before creating the destination", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-create-host-missing-"));
  const destination = join(root, "missing-app");

  try {
    const result = await runCreator(root, [destination, "--host"]);

    expect(result.exitCode).not.toBe(0);

    expect(result.stderr).toContain("Option --host requires a value");

    expect(await readdir(root)).toStrictEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects Citty-only creator spellings and extra destinations", async () => {
  const runtimeValueCases = [
    {
      args: ["app", "--development-runtime"],
      error: "Option --development-runtime requires a value",
      json: false,
    },
    {
      args: ["app", "--development-runtime", "node"],
      error: "Unknown development runtime",
      json: false,
    },
    {
      args: ["app", "--development-runtime", "deployment", "--json"],
      error: 'The deployment runtime is unavailable for this starter. Choose "bun".',
      json: true,
    },
  ] as const;

  for (const testCase of runtimeValueCases) {
    const parsed = preflightCreatorArguments(testCase.args, false);

    if (parsed.kind !== "invalid") {
      throw new Error("Invalid development runtime input was admitted.");
    }

    expect(parsed.message).toContain(testCase.error);
    expect(parsed.json).toBe(testCase.json);
  }

  const cases = [
    { args: ["--host=none", "--no-install"], error: "Unknown option: --host=none" },
    { args: ["--install", "--no-install"], error: "Unknown option: --install" },
    { args: ["--no-install=false"], error: "Unknown option: --no-install=false" },
    { args: ["second-app", "--no-install"], error: "Expected one destination." },
  ] as const;

  for (const [index, testCase] of cases.entries()) {
    const root = await mkdtemp(join(tmpdir(), `hesperia-create-citty-compat-${index}-`));
    const destination = join(root, "first-app");

    try {
      const result = await runCreator(root, [destination, ...testCase.args]);

      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toContain(testCase.error);
      expect(await readdir(root)).toStrictEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
});

test("runs the default local installer and emits one installed JSON result", async () => {
  await withBoundedCreatorCommandFixture(
    "hesperia-create-install-json-",
    async (root, runCommand) => {
      const destination = join(root, "installed-app");
      const marker = join(root, "install.json");
      const preload = join(root, "local-installer-preload.mjs");
      const postinstallSource = [
        'process.stdout.write("HESPERIA_JSON_INSTALL_STDOUT\\n");',
        'process.stderr.write("HESPERIA_JSON_INSTALL_STDERR\\n");',
      ].join("\n");

      await writeFile(preload, creatorLocalInstallerPreloadSource());

      await runCommand(
        [destination, "--json"],
        preload,
        {
          ...process.env,
          HESPERIA_CREATOR_TEST_INSTALL_MARKER: marker,
          HESPERIA_CREATOR_TEST_POSTINSTALL_SOURCE: postinstallSource,
          HESPERIA_CREATOR_TEST_INSTALL_EXECUTABLE: quoteShellExecutable(process.execPath),
        },
        async (result) => {
          expect(result.exitCode).toBe(0);
          const json = parseSingleCreatorJsonResult(result.stdout);

          if (json.retirement !== "complete") return false;

          expect(json.status).toBe("created");
          expect(json.projectRoot).toBe(resolve(destination));
          expect(json.packageName).toBe("installed-app");
          expect(json.installation).toBe("installed");
          expect(json.cleanup).toMatchObject({ status: "not-needed" });
          expect("message" in json).toBe(false);
          expect(result.stderr).toContain("Dependencies installed");
          expect(result.stderr).toContain("HESPERIA_JSON_INSTALL_STDOUT");
          expect(result.stderr).toContain("HESPERIA_JSON_INSTALL_STDERR");

          const installRecord = JSON.parse(await readFile(marker, "utf8")) as {
            command: string[];
            cwd: string;
            manifest: { name: string; dependencies: Record<string, string> };
          };

          expect(installRecord.command).toStrictEqual([process.execPath, "install"]);
          expect(installRecord.cwd).toBe(destination);
          expect(installRecord.manifest.name).toBe("installed-app");
          expect(installRecord.manifest.dependencies).toMatchObject({
            "@elysia/eden": "2.0.0-rc.1",
            "@hesperia/elysia": "1.0.0-alpha.3",
            elysia: "2.0.0-rc.1",
          });

          const sourceFiles = await readdir(join(destination, "src"));

          expect(sourceFiles).toContain("server.ts");
          expect(sourceFiles).toContain("server-entry.ts");
          expect(sourceFiles).toContain("server-internals.ts");
          expect(sourceFiles).toContain("client.ts");
        },
      );
    },
  );
}, 45_000);

test("does not start an installer cancelled by its progress callback", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-create-installer-cancel-"));
  const destination = join(root, "application");
  const controller = new AbortController();
  const progress: string[] = [];
  const chunks: CreatorOutputChunk[] = [];
  const spawnSpy = spyOn(Bun, "spawn");
  const deadline = createCreatorFixtureDeadline(
    "Creator cancellation before install did not retire.",
  );
  let operation: ReturnType<typeof executeCreator> | undefined;
  let testFailed = false;
  let testFailure: unknown;

  try {
    operation = executeCreator(
      resolveCreator({ destination, hostIntegration: "none", install: true }),
      {
        signal: controller.signal,
        installerOutput: {
          kind: "capture",
          onChunk(chunk) {
            chunks.push(chunk);
          },
        },
        onProgress(event) {
          if (event.kind === "created") progress.push("created");

          if (event.kind === "install") {
            progress.push(event.status);

            if (event.status === "started") controller.abort();
          }
        },
      },
    );
    const result = await deadline.wait(operation.result);

    expect(progress).toStrictEqual(["created", "started"]);
    expect(chunks).toStrictEqual([]);
    expect(result).toMatchObject({
      status: "cancelled",
      projectRoot: destination,
      cleanup: { status: "retained", retainedPaths: [destination] },
      resources: { installer: null, openFileHandles: 0, execution: "finished" },
    });
    expect(result).not.toHaveProperty("installer");
    expect(await deadline.wait(operation.retired)).toStrictEqual({
      acquisitionClosed: true,
      executionFinished: true,
      installer: null,
    });
    expect(
      spawnSpy.mock.calls.some(
        ([command]) =>
          Array.isArray(command) && command[0] === process.execPath && command[1] === "install",
      ),
    ).toBe(false);
    expect(await readFile(join(destination, "app.tsx"), "utf8")).toContain("application");
  } catch (error) {
    testFailed = true;
    testFailure = error;
  } finally {
    deadline.clear();
    spawnSpy.mockRestore();
  }

  await finishCreatorFixtureTest(root, operation, testFailed, testFailure);
}, 45_000);

test("retains the completed scaffold when a real installer fails", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-create-installer-failure-"));
  const destination = join(root, "application");
  const progress: string[] = [];
  const deadline = createCreatorFixtureDeadline("The failing local installer did not retire.");
  let operation: ReturnType<typeof executeCreator> | undefined;
  let testFailed = false;
  let testFailure: unknown;

  try {
    operation = executeCreator(
      resolveCreator({ destination, hostIntegration: "none", install: true }),
      {
        signal: new AbortController().signal,
        installerOutput: { kind: "capture", onChunk: () => undefined },
        onProgress(event) {
          if (event.kind === "created") {
            prepareLocalPostinstall(
              destination,
              'await Bun.write("postinstall-ran", "ran"); process.exit(23);',
            );
          }

          if (event.kind === "install") progress.push(event.status);
        },
      },
    );

    const retired = operation.retired;

    void retired.catch(() => undefined);
    const result = await deadline.wait(operation.result);

    expect(result.status).toBe("failed");
    if (result.status !== "failed") throw new Error("The local installer should fail");
    expect(result.projectRoot).toBe(destination);
    expect(result.cleanup.status).toBe("retained");
    expect(result.cleanup.retainedPaths).toContain(destination);
    expect(progress).toStrictEqual(["started"]);

    const retirement = await deadline.wait(retired);

    if (retirement.installer === null) throw new Error("Expected a real installer");
    expect(retirement.installer.exitCode).toBeGreaterThan(0);
    expect(result.message).toBe(
      "Dependency installation failed with exit code " + retirement.installer.exitCode + ".",
    );
    expect(retirement.installer.stdoutEof).toBe(true);
    expect(retirement.installer.stderrEof).toBe(true);
    expect(retirement.installer.stdoutReaderReleased).toBe(true);
    expect(retirement.installer.stderrReaderReleased).toBe(true);
    expect(await readFile(join(destination, "postinstall-ran"), "utf8")).toBe("ran");
    expect(await readFile(join(destination, "app.tsx"), "utf8")).toContain(
      "<title>application</title>",
    );
  } catch (error) {
    testFailed = true;
    testFailure = error;
  } finally {
    deadline.clear();
  }

  await finishCreatorFixtureTest(root, operation, testFailed, testFailure);
}, 45_000);

test("retires the Creator when starting the installer throws", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-create-installer-start-failure-"));
  const destination = join(root, "application");
  const launchError = new Error("Installer launch refused");
  const originalSpawn = Bun.spawn;
  let launchAttempts = 0;
  const chunks: CreatorOutputChunk[] = [];
  const spawnSpy = spyOn(Bun, "spawn").mockImplementation(((...args: unknown[]) => {
    const [command, options] = args;

    if (
      Array.isArray(command) &&
      command[0] === process.execPath &&
      command[1] === "install" &&
      typeof options === "object" &&
      options !== null &&
      "cwd" in options &&
      options.cwd === destination
    ) {
      launchAttempts++;
      throw launchError;
    }

    return Reflect.apply(originalSpawn, Bun, args);
  }) as typeof Bun.spawn);
  const deadline = createCreatorFixtureDeadline("Creator launch refusal did not retire.");
  let operation: ReturnType<typeof executeCreator> | undefined;
  let testFailed = false;
  let testFailure: unknown;

  try {
    operation = executeCreator(
      resolveCreator({ destination, hostIntegration: "none", install: true }),
      {
        signal: new AbortController().signal,
        installerOutput: {
          kind: "capture",
          onChunk(chunk) {
            chunks.push(chunk);
          },
        },
      },
    );
    const result = await deadline.wait(operation.result);

    expect(launchAttempts).toBe(1);
    expect(chunks).toStrictEqual([]);
    expect(result).toMatchObject({
      status: "failed",
      message: launchError.message,
      projectRoot: destination,
      cleanup: { status: "retained", retainedPaths: [destination] },
      resources: { installer: null, openFileHandles: 0, execution: "finished" },
    });
    expect(await deadline.wait(operation.retired)).toStrictEqual({
      acquisitionClosed: true,
      executionFinished: true,
      installer: null,
    });
    expect(await readFile(join(destination, "app.tsx"), "utf8")).toContain("application");
  } catch (error) {
    testFailed = true;
    testFailure = error;
  } finally {
    deadline.clear();
    spawnSpy.mockRestore();
  }

  await finishCreatorFixtureTest(root, operation, testFailed, testFailure);
}, 45_000);

test("captures both real installer streams before reporting retirement", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-create-captured-install-"));
  const destination = join(root, "captured-app");
  const chunks: CreatorOutputChunk[] = [];
  const stdoutPayload = "HESPERIA_CAPTURE_STDOUT:" + "o".repeat(256 * 1024);
  const stderrPayload = "HESPERIA_CAPTURE_STDERR:" + "e".repeat(256 * 1024);
  const postinstall = [
    "const watchdog = setTimeout(() => process.exit(9), 10000);",
    "const write = async (stream, value) => {",
    "  if (!stream.write(value)) await new Promise((resolve) => stream.once('drain', resolve));",
    "};",
    "const stdout = " + JSON.stringify(stdoutPayload) + " + '\\n';",
    "const stderr = " + JSON.stringify(stderrPayload) + " + '\\n';",
    "await Promise.all([write(process.stdout, stdout), write(process.stderr, stderr)]);",
    "clearTimeout(watchdog);",
  ].join("\n");

  let operation: ReturnType<typeof executeCreator> | undefined;
  let testFailed = false;
  let testFailure: unknown;
  let observationDeadline: ReturnType<typeof createCreatorFixtureDeadline> | undefined;

  try {
    const activeOperation = executeCreator(
      resolveCreator({ destination, hostIntegration: "none", install: true }),
      {
        signal: new AbortController().signal,
        installerOutput: {
          kind: "capture",
          onChunk(chunk) {
            chunks.push({ channel: chunk.channel, bytes: chunk.bytes.slice() });
          },
        },
        onProgress(progress) {
          if (progress.kind === "created") prepareLocalPostinstall(destination, postinstall);
        },
      },
    );

    operation = activeOperation;
    const retirementPromise = activeOperation.retired;

    void retirementPromise.catch(() => undefined);
    observationDeadline = createCreatorFixtureDeadline(
      "Creator installer result and retirement exceeded their shared observation deadline.",
    );
    const result = await observationDeadline.wait(activeOperation.result);

    expect(result.status).toBe("created");
    if (result.status !== "created") throw new Error("Expected the real installer to succeed");
    expect(result.installation).toBe("installed");

    const retirement = await observationDeadline.wait(retirementPromise);

    expect(retirement.installer).not.toBeNull();
    if (retirement.installer === null) throw new Error("Expected installer retirement evidence");
    expect(retirement.installer.exitCode).toBe(0);
    expect(retirement.installer.stdoutEof).toBe(true);
    expect(retirement.installer.stderrEof).toBe(true);
    expect(retirement.installer.stdoutReaderReleased).toBe(true);
    expect(retirement.installer.stderrReaderReleased).toBe(true);
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks.every((chunk) => chunk.bytes.byteLength <= 16 * 1024)).toBe(true);
    expect(capturedText(chunks, "stdout")).toContain(stdoutPayload);
    expect(capturedText(chunks, "stderr")).toContain(stderrPayload);
  } catch (error) {
    testFailed = true;
    testFailure = error;
  } finally {
    observationDeadline?.clear();
  }

  await finishCreatorFixtureTest(root, operation, testFailed, testFailure);
}, 45_000);

test("preserves an output-observer failure while draining the actual installer", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-create-output-failure-"));
  const destination = join(root, "output-failure-app");
  const controller = new AbortController();
  const observerError = new Error("Installer output observer failed.");
  const postinstall = [
    "process.stdout.write('HESPERIA_OBSERVER_FAILURE\\n');",
    "await new Promise((resolve) => setTimeout(resolve, 200));",
  ].join("\n");
  let threw = false;
  let observerOutput = "";
  const decoder = new TextDecoder();
  let operation: ReturnType<typeof executeCreator> | undefined;
  let testFailed = false;
  let testFailure: unknown;
  let observationDeadline: ReturnType<typeof createCreatorFixtureDeadline> | undefined;

  try {
    const activeOperation = executeCreator(
      resolveCreator({ destination, hostIntegration: "none", install: true }),
      {
        signal: controller.signal,
        installerOutput: {
          kind: "capture",
          onChunk(chunk) {
            if (threw || chunk.channel !== "stdout") return;
            observerOutput += decoder.decode(chunk.bytes);
            if (!observerOutput.includes("HESPERIA_OBSERVER_FAILURE")) return;

            threw = true;
            throw observerError;
          },
        },
        onProgress(progress) {
          if (progress.kind === "created") prepareLocalPostinstall(destination, postinstall);
        },
      },
    );

    operation = activeOperation;
    const retirementPromise = activeOperation.retired;

    void retirementPromise.catch(() => undefined);
    observationDeadline = createCreatorFixtureDeadline(
      "Creator installer result and retirement exceeded their shared observation deadline.",
    );
    const result = await observationDeadline.wait(activeOperation.result);

    expect(threw).toBe(true);
    expect(result.status).toBe("failed");
    if (result.status !== "failed") throw new Error("Expected output delivery to fail");
    expect(result.message).toBe(observerError.message);
    expect(result.cause).toBe(observerError);

    const retirement = await observationDeadline.wait(retirementPromise);

    expect(retirement.installer).not.toBeNull();
    if (retirement.installer === null) throw new Error("Expected installer retirement evidence");
    expect(retirement.installer.stdoutEof).toBe(true);
    expect(retirement.installer.stderrEof).toBe(true);
    expect(retirement.installer.stdoutReaderReleased).toBe(true);
    expect(retirement.installer.stderrReaderReleased).toBe(true);
    expect(retirement.installer.delivery).toBe("failed");
  } catch (error) {
    testFailed = true;
    testFailure = error;
  } finally {
    observationDeadline?.clear();
  }

  await finishCreatorFixtureTest(root, operation, testFailed, testFailure);
}, 45_000);

test("cancels the real installer from captured output and awaits true retirement", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-create-captured-cancel-"));
  const destination = join(root, "captured-cancel-app");
  const controller = new AbortController();
  const postinstall = [
    "process.stdout.write('HESPERIA_CANCEL_READY\\n');",
    "await new Promise((resolve) => setTimeout(resolve, 500));",
  ].join("\n");
  let cancelled = false;
  let observedOutput = "";
  const decoder = new TextDecoder();
  let operation: ReturnType<typeof executeCreator> | undefined;
  let testFailed = false;
  let testFailure: unknown;
  let observationDeadline: ReturnType<typeof createCreatorFixtureDeadline> | undefined;

  const originalSpawn = Bun.spawn;
  let observedInstaller: Bun.Subprocess | undefined;
  const spawnSpy = spyOn(Bun, "spawn").mockImplementation(((...args: unknown[]) => {
    const child = Reflect.apply(originalSpawn, Bun, args) as Bun.Subprocess;
    const [command, options] = args;

    if (
      Array.isArray(command) &&
      command[0] === process.execPath &&
      command[1] === "install" &&
      typeof options === "object" &&
      options !== null &&
      "cwd" in options &&
      options.cwd === destination
    ) {
      observedInstaller = child;
    }

    return child;
  }) as typeof Bun.spawn);

  try {
    const activeOperation = executeCreator(
      resolveCreator({ destination, hostIntegration: "none", install: true }),
      {
        signal: controller.signal,
        installerOutput: {
          kind: "capture",
          onChunk(chunk) {
            if (cancelled || chunk.channel !== "stdout") return;
            observedOutput += decoder.decode(chunk.bytes);
            if (!observedOutput.includes("HESPERIA_CANCEL_READY")) return;

            cancelled = true;
            controller.abort(new Error("Stop the fixture installer."));
          },
        },
        onProgress(progress) {
          if (progress.kind === "created") prepareLocalPostinstall(destination, postinstall);
        },
      },
    );

    operation = activeOperation;
    const retirementPromise = activeOperation.retired;

    void retirementPromise.catch(() => undefined);
    observationDeadline = createCreatorFixtureDeadline(
      "Creator installer result and retirement exceeded their shared observation deadline.",
    );
    const result = await observationDeadline.wait(activeOperation.result);

    expect(cancelled).toBe(true);
    expect(result.status).toBe("cancelled");
    if (result.status !== "cancelled") throw new Error("Expected cancellation");
    expect(result.projectRoot).toBe(destination);
    expect(result.cleanup.status).toBe("retained");
    expect(result.cleanup.retainedPaths).toContain(destination);
    if (!observedInstaller) throw new Error("Did not observe the installer process");
    expect(result.installer?.pid).toBeGreaterThan(0);
    expect(result.installer?.pid).toBe(observedInstaller.pid);
    expect(result.installer?.signalRequested).toBe("SIGINT");

    const retirement = await observationDeadline.wait(retirementPromise);

    expect(retirement.installer).not.toBeNull();
    if (retirement.installer === null) throw new Error("Expected installer retirement evidence");
    expect(retirement.installer.pid).toBe(observedInstaller.pid);
    expect(retirement.installer.exitCode).toBe(
      await observationDeadline.wait(observedInstaller.exited),
    );
    expect(await readFile(join(destination, "app.tsx"), "utf8")).toContain(
      "<title>captured-cancel-app</title>",
    );
    expect(retirement.installer.stdoutEof).toBe(true);
    expect(retirement.installer.stderrEof).toBe(true);
    expect(retirement.installer.stdoutReaderReleased).toBe(true);
    expect(retirement.installer.stderrReaderReleased).toBe(true);
  } catch (error) {
    testFailed = true;
    testFailure = error;
  } finally {
    observationDeadline?.clear();
    spawnSpy.mockRestore();
  }

  await finishCreatorFixtureTest(root, operation, testFailed, testFailure);
}, 45_000);

test("keeps a bounded cancellation report pending until the real inherited writer closes", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-create-pending-output-retirement-"));
  const destination = join(root, "pending-output-app");
  const releaseFile = join(destination, "writer-release");
  const controller = new AbortController();
  const writer = [
    "import { existsSync, writeFileSync } from 'node:fs';",
    "const watchdog = setTimeout(() => process.exit(0), 30000);",
    "const [readyFile, releaseFile] = process.argv.slice(2);",
    "writeFileSync(readyFile, 'ready');",
    "const interval = setInterval(() => {",
    "  if (!existsSync(releaseFile)) return;",
    "  clearInterval(interval);",
    "  clearTimeout(watchdog);",
    "  process.exit(0);",
    "}, 20);",
  ].join("\n");
  const postinstall = [
    "import { existsSync } from 'node:fs';",
    "import { spawn } from 'node:child_process';",
    "const child = spawn(process.execPath, ['held-writer.mjs', 'writer-ready', 'writer-release'], {",
    "  cwd: process.cwd(),",
    "  detached: true,",
    "  stdio: ['ignore', 1, 2],",
    "});",
    "child.unref();",
    "const deadline = Date.now() + 10000;",
    "while (!existsSync('writer-ready')) {",
    "  if (Date.now() > deadline) throw new Error('Writer readiness timed out');",
    "  await new Promise((resolve) => setTimeout(resolve, 10));",
    "}",
    "process.stdout.write('HESPERIA_HOLD_WRITER_READY\\n');",
  ].join("\n");
  let operation: ReturnType<typeof executeCreator> | undefined;
  let operationRetired = false;
  let observedOutput = "";
  let cancelled = false;
  const decoder = new TextDecoder();

  try {
    operation = executeCreator(
      resolveCreator({ destination, hostIntegration: "none", install: true }),
      {
        signal: controller.signal,
        installerOutput: {
          kind: "capture",
          onChunk(chunk) {
            if (chunk.channel !== "stdout") return;
            observedOutput += decoder.decode(chunk.bytes);
            if (cancelled || !observedOutput.includes("HESPERIA_HOLD_WRITER_READY")) return;

            cancelled = true;
            controller.abort(new Error("Observe pending inherited installer output."));
          },
        },
        onProgress(progress) {
          if (progress.kind !== "created") return;
          prepareLocalPostinstall(destination, postinstall);
          writeFileSync(join(destination, "held-writer.mjs"), writer);
        },
      },
    );
    const retirementPromise = operation.retired.then((retirement) => {
      operationRetired = true;

      return retirement;
    });
    const result = await operation.result;

    await Promise.resolve();
    expect(operationRetired).toBe(false);
    expect(cancelled).toBe(true);
    expect(result.status).toBe("cancelled");
    if (result.status !== "cancelled") throw new Error("Expected cancellation");
    expect(result.installer?.pendingResource).toBe(false);
    expect(result.installer?.outputPendingResource).toBe(true);

    const stopPromise = operation.requestStop(new Error("Read the bounded pending report."));
    const stopReport = await stopPromise;

    expect(stopReport.status).toBe("pending");
    expect(stopReport.installer?.pendingResource).toBe(false);
    expect(stopReport.installer?.outputPendingResource).toBe(true);
    expect(stopReport.resources.installer?.outputPendingResource).toBe(true);
    expect(operationRetired).toBe(false);

    writeFileSync(releaseFile, "release");
    const retirement = await retirementPromise;

    expect(retirement.installer).not.toBeNull();
    if (retirement.installer === null) throw new Error("Expected installer retirement evidence");
    expect(retirement.installer.stdoutEof).toBe(true);
    expect(retirement.installer.stderrEof).toBe(true);
    expect(retirement.installer.stdoutReaderReleased).toBe(true);
    expect(retirement.installer.stderrReaderReleased).toBe(true);
    expect(operation.requestStop()).toBe(stopPromise);
    expect(await stopPromise).toBe(stopReport);
    expect(stopReport.status).toBe("pending");
    expect(stopReport.resources.installer?.outputPendingResource).toBe(true);
    const completedResult = await operation.result;

    expect(completedResult).toBe(result);
    expect(completedResult.status).toBe("cancelled");
  } finally {
    try {
      writeFileSync(releaseFile, "release");
    } catch {
      // The postinstall fixture may not have created the destination yet.
    }

    if (operation !== undefined) await operation.retired;
    await rm(root, { recursive: true, force: true });
  }
}, 45_000);

test("does not acquire files or an installer when abort listener registration fails", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-create-registration-failure-"));
  const destination = join(root, "registration-app");
  const controller = new AbortController();
  const signal = controller.signal;
  const originalDescriptor = Object.getOwnPropertyDescriptor(signal, "addEventListener");
  const registrationError = new Error("Caller abort listener registration failed.");

  try {
    Object.defineProperty(signal, "addEventListener", {
      configurable: true,
      value() {
        throw registrationError;
      },
    });

    const operation = executeCreator(
      resolveCreator({ destination, hostIntegration: "none", install: true }),
      {
        signal,
        installerOutput: {
          kind: "descriptors",
          stdout: process.stdout.fd,
          stderr: process.stderr.fd,
        },
      },
    );
    const result = await operation.result;

    expect(result.status).toBe("failed");

    if (result.status !== "failed") throw new Error("Expected signal registration to fail");

    expect(result.message).toBe(registrationError.message);
    expect(result.cleanup.status).toBe("complete");
    expect(result.resources.installer).toBeNull();
    expect(await readdir(root)).toStrictEqual([]);

    const retirement = await operation.retired;

    expect(retirement).toStrictEqual({
      acquisitionClosed: true,
      executionFinished: true,
      installer: null,
    });
  } finally {
    if (originalDescriptor === undefined) {
      Reflect.deleteProperty(signal, "addEventListener");
    } else {
      Object.defineProperty(signal, "addEventListener", originalDescriptor);
    }

    await rm(root, { recursive: true, force: true });
  }
});
test("shares a scheduled stop report and keeps a reasoned stop as cancellation", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-create-shared-stop-"));
  const destination = join(root, "stopped-before-work");

  try {
    const operation = executeCreator(
      resolveCreator({ destination, hostIntegration: "none", install: false }),
      { signal: new AbortController().signal },
    );
    const firstStop = operation.requestStop(new Error("Controller stopped this operation."));
    const repeatedStop = operation.requestStop(
      new Error("A later reason cannot replace the first."),
    );

    expect(repeatedStop).toBe(firstStop);
    expect((await firstStop).status).toBe("retired");

    const result = await operation.result;

    expect(result.status).toBe("cancelled");
    if (result.status !== "cancelled") throw new Error("Expected explicit stop to cancel");
    expect(result.cleanup.status).toBe("complete");
    expect(await readdir(root)).toStrictEqual([]);
    await expect(operation.retired).resolves.toStrictEqual({
      acquisitionClosed: true,
      executionFinished: true,
      installer: null,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("refuses to overwrite preexisting and concurrent files", async () => {
  await withBoundedCreatorCommandFixture(
    "hesperia-create-existing-json-",
    async (root, runCommand) => {
      const destination = join(root, "existing");
      const resolvedDestination = join(root, "resolved-existing");

      await mkdir(destination);
      await writeFile(join(destination, "keep.txt"), "keep this file");

      await runCommand(
        [destination, "--no-install", "--json"],
        undefined,
        process.env,
        async (result) => {
          expect(result.exitCode).toBe(1);
          const json = parseSingleCreatorJsonResult(result.stdout);

          if (json.retirement !== "complete") return false;

          expect(Object.keys(json).sort()).toStrictEqual([
            "cleanup",
            "message",
            "packageName",
            "projectRoot",
            "retirement",
            "schemaVersion",
            "status",
          ]);
          expect(json.status).toBe("failed");

          expect(json.projectRoot).toBe(resolve(destination));
          expect(json.packageName).toBe("existing");
          expect(json.message).toContain("Destination must be empty");
          expect(json.cleanup).toStrictEqual({ status: "complete", retainedPaths: [] });
          expect("installation" in json).toBe(false);
          expect(result.stderr).toContain("Destination must be empty");
          expect(await readFile(join(destination, "keep.txt"), "utf8")).toBe("keep this file");

          return true;
        },
      );

      const plan = resolveCreator({
        destination: resolvedDestination,
        hostIntegration: "none",
        install: false,
      });

      await mkdir(resolvedDestination);
      await writeFile(join(resolvedDestination, "keep.txt"), "author-owned contents");

      const operation = executeCreator(plan, { signal: new AbortController().signal });
      const execution = await operation.result;

      await operation.retired;

      expect(execution.status).toBe("failed");

      if (execution.status !== "failed") throw new Error("Expected destination validation to fail");

      expect(execution.message).toContain("Destination must be empty");

      expect(await readFile(join(resolvedDestination, "keep.txt"), "utf8")).toBe(
        "author-owned contents",
      );

      expect(await readdir(resolvedDestination)).toStrictEqual(["keep.txt"]);

      const concurrentDestination = join(root, "concurrent-app");
      const concurrentPlan = resolveCreator({
        destination: concurrentDestination,
        hostIntegration: "none",
        install: false,
      });
      const progress: string[] = [];
      let addedFutureTemplate = false;
      let conflictingTemplate = "tsconfig.json";
      const concurrentOperation = executeCreator(concurrentPlan, {
        signal: new AbortController().signal,
        onProgress(event) {
          progress.push(event.kind);

          if (event.kind === "scaffold" && event.completedFiles === 1) {
            addedFutureTemplate = true;
            conflictingTemplate =
              event.relativePath === "tsconfig.json" ? "package.json" : "tsconfig.json";

            writeFileSync(
              join(concurrentDestination, conflictingTemplate),
              "keep concurrent content",
            );
          }
        },
      });
      const concurrentWrite = await concurrentOperation.result;

      await concurrentOperation.retired;

      expect(addedFutureTemplate).toBe(true);
      expect(concurrentWrite.status).toBe("failed");

      if (concurrentWrite.status !== "failed") {
        throw new Error("Expected the concurrent template collision to fail");
      }

      expect(concurrentWrite.message).toContain("EEXIST");
      expect(concurrentWrite.cleanup.status).toBe("retained");
      expect(concurrentWrite.cleanup.retainedPaths).toContain(concurrentDestination);
      expect(progress).not.toContain("created");
      expect(await readdir(concurrentDestination)).toStrictEqual([conflictingTemplate]);
      expect(await readFile(join(concurrentDestination, conflictingTemplate), "utf8")).toBe(
        "keep concurrent content",
      );
    },
  );
}, 45_000);

test("cancels a partial scaffold and preserves replaced and concurrent files", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-create-cancel-"));
  const destination = join(root, "cancelled-app");
  const plan = resolveCreator({
    destination,
    hostIntegration: "none",
    install: false,
  });
  const controller = new AbortController();
  let observedFirstWrite = false;
  let replacedPath: string | undefined;

  try {
    const operation = executeCreator(plan, {
      signal: controller.signal,
      onProgress(progress) {
        if (progress.kind !== "scaffold" || progress.completedFiles !== 1) return;

        observedFirstWrite = true;
        replacedPath = join(destination, progress.relativePath);

        unlinkSync(replacedPath);
        writeFileSync(replacedPath, "keep this replacement");
        writeFileSync(join(destination, "user-note.txt"), "keep this concurrent file");
        controller.abort();
      },
    });
    const result = await operation.result;

    await operation.retired;

    expect(observedFirstWrite).toBe(true);
    expect(result.status).toBe("cancelled");

    if (result.status !== "cancelled") throw new Error("Expected creator execution to cancel");

    if (replacedPath === undefined) throw new Error("Expected a scaffold path to be replaced");

    expect(result.cleanup.status).toBe("retained");
    expect(result.cleanup.retainedPaths).toContain(replacedPath);
    expect(result.cleanup.retainedPaths).toContain(destination);
    expect(await readFile(replacedPath, "utf8")).toBe("keep this replacement");
    expect(await readFile(join(destination, "user-note.txt"), "utf8")).toBe(
      "keep this concurrent file",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("returns progress failures and preserves the scaffold cleanup boundary", async () => {
  const prototypeFailure = () =>
    new Proxy(
      {},
      {
        getPrototypeOf() {
          throw new Error("Prototype inspection failed.");
        },
      },
    );
  const cases = [
    {
      phase: "partial",
      failure: () => new Error("Progress consumer failed."),
      message: "Progress consumer failed.",
    },
    {
      phase: "partial",
      failure: () => Object.create(null) as unknown,
      message: "Creator operation failed.",
    },
    {
      phase: "partial",
      failure: prototypeFailure,
      message: "Creator operation failed.",
    },
    {
      phase: "completed",
      failure: prototypeFailure,
      message: "Creator operation failed.",
    },
    {
      phase: "partial",
      failure: () => {
        const error = new Error("Original progress failure.");

        Object.defineProperty(error, "message", {
          get() {
            throw new Error("Message access failed.");
          },
        });

        return error;
      },
      message: "Creator operation failed.",
    },
  ] as const;

  for (const testCase of cases) {
    const root = await mkdtemp(join(tmpdir(), "hesperia-create-progress-failure-"));
    const destination = join(root, "failed-app");
    const plan = resolveCreator({ destination, hostIntegration: "none", install: false });
    let observerFailed = false;

    try {
      const operation = executeCreator(plan, {
        signal: new AbortController().signal,
        onProgress(progress) {
          const selected =
            testCase.phase === "partial"
              ? progress.kind === "scaffold" && progress.completedFiles === 1
              : progress.kind === "created";

          if (selected) {
            observerFailed = true;

            throw testCase.failure();
          }
        },
      });
      const result = await operation.result;

      await operation.retired;

      expect(observerFailed).toBe(true);
      expect(result.status).toBe("failed");

      if (result.status !== "failed")
        throw new Error("Expected progress failure to fail execution");

      expect(result.message).toBe(testCase.message);

      if (testCase.phase === "partial") {
        expect(result.cleanup.status).toBe("complete");
        expect(await readdir(root)).toStrictEqual([]);
      } else {
        expect(result.cleanup.status).toBe("retained");
        expect(result.cleanup.retainedPaths).toContain(destination);
        expect(await readFile(join(destination, "package.json"), "utf8")).toContain(
          '"name": "failed-app"',
        );
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
});

test("does not remove a destination directory replaced during cancellation", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-create-replaced-directory-"));
  const destination = join(root, "replaced-app");
  const plan = resolveCreator({
    destination,
    hostIntegration: "none",
    install: false,
  });
  const controller = new AbortController();
  let observedFirstWrite = false;

  try {
    const operation = executeCreator(plan, {
      signal: controller.signal,
      onProgress(progress) {
        if (progress.kind !== "scaffold" || progress.completedFiles !== 1) return;

        observedFirstWrite = true;
        const createdPath = join(destination, progress.relativePath);

        unlinkSync(createdPath);

        let parentDirectory = dirname(createdPath);

        while (parentDirectory !== destination) {
          rmdirSync(parentDirectory);
          parentDirectory = dirname(parentDirectory);
        }

        rmdirSync(destination);
        mkdirSync(destination);
        writeFileSync(join(destination, "user-note.txt"), "keep this replacement directory");
        controller.abort();
      },
    });
    const result = await operation.result;

    await operation.retired;

    expect(observedFirstWrite).toBe(true);
    expect(result.status).toBe("cancelled");

    if (result.status !== "cancelled") throw new Error("Expected creator execution to cancel");

    expect(result.cleanup.status).toBe("retained");
    expect(result.cleanup.retainedPaths).toContain(destination);
    expect(await readdir(destination)).toStrictEqual(["user-note.txt"]);
    expect(await readFile(join(destination, "user-note.txt"), "utf8")).toBe(
      "keep this replacement directory",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
