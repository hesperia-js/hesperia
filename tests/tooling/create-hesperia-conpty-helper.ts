import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { existsSync, readFileSync, watch, writeFileSync, writeSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inspect } from "node:util";
import type { CreatorCliSettlement } from "../../scripts/ci/coverage-installed-cli.ts";

interface CreatorCommandResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

interface CreatorAdapter {
  runCreatorCli(input: {
    readonly cwd: string;
    readonly execPath: string;
    readonly entryPath: string;
    readonly args: readonly string[];
    readonly preload?: string;
    readonly env: Record<string, string | undefined>;
    readonly stdin?: "inherit";
    readonly wrapperNonce?: string;
    readonly onCreatorCliSettled?: (settlement: CreatorCliSettlement) => void;
  }): Promise<CreatorCommandResult & { readonly checkedInvocation?: string }>;
}

interface CreatorConptyConfig {
  readonly cwd: string;
  readonly entryPath: string;
  readonly args: readonly string[];
  readonly preload?: string;
  readonly adapterPath?: string;
  readonly wrapperNonce?: string;
  readonly receiptPath: string;
  readonly captureConsoleInput?: boolean;
}

type CreatorConsoleInput = "unknown" | "absent" | "processed" | "unprocessed";
type CreatorCliInterrupt = "unknown" | "observed-order-unknown" | "before-fallback-exit";

interface CreatorConptyReceipt {
  readonly wrapperPid: number;
  readonly wrapperSignals: number;
  readonly consoleInput?: CreatorConsoleInput;
  readonly checkedInvocation?: string;
  readonly cliSettlement?: CreatorCliSettlement | "direct-unobserved" | "unavailable";
  readonly result?: CreatorCommandResult;
  readonly failure?: string;
}

export interface CreatorConptyTransport {
  readonly etxAttempted: boolean;
  readonly etxWriteBytes?: number;
  readonly etxWriteError?: string;
  readonly readyWatchError?: string;
  readonly readyWatchTimedOut: boolean;
  readonly wrapperPid: number;
  readonly wrapperSignals: number;
  readonly wrapperExitCode: number;
  readonly terminalExitCode: number;
  readonly terminalExitSignal: string | null;
  readonly terminalClosed: boolean;
  readonly terminalHandleClosed: boolean;
  readonly terminalOutput: string;
  readonly terminalCloseError?: string;
}

export interface CreatorConptyResult extends CreatorCommandResult {
  readonly transport: CreatorConptyTransport;
}

function errorText(error: unknown): string {
  try {
    return error instanceof Error ? error.message : String(error);
  } catch {
    return "An unprintable Creator wrapper error occurred.";
  }
}

function serializeCause(error: unknown): string {
  try {
    return inspect(error, {
      depth: null,
      colors: false,
      customInspect: false,
      maxArrayLength: null,
      maxStringLength: null,
    });
  } catch {
    return errorText(error);
  }
}

interface CapturedStream {
  readonly text: string;
  readonly eof: boolean;
  readonly readerReleased: boolean;
}

async function readCapturedStream(stream: ReadableStream<Uint8Array>): Promise<CapturedStream> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let eof = false;
  let readFailed = false;
  let readFailure: unknown;
  let releaseFailed = false;
  let releaseFailure: unknown;

  try {
    for (;;) {
      const next = await reader.read();

      if (next.done) {
        eof = true;
        break;
      }

      chunks.push(next.value);
    }
  } catch (error) {
    readFailed = true;
    readFailure = error;
  }

  try {
    reader.releaseLock();
  } catch (error) {
    releaseFailed = true;
    releaseFailure = error;
  }

  if (readFailed || releaseFailed) {
    const failures: unknown[] = [];

    if (readFailed) failures.push(readFailure);

    if (releaseFailed) failures.push(releaseFailure);

    throw new AggregateError(
      failures,
      "Creator output reader failed while reading or releasing its lock.",
    );
  }

  const bytes = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.byteLength, 0));
  let offset = 0;

  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return { text: new TextDecoder().decode(bytes), eof, readerReleased: true };
}

async function runCreatorDirectly(
  config: CreatorConptyConfig,
  env: Record<string, string | undefined>,
): Promise<CreatorCommandResult> {
  if (!isAbsolute(config.entryPath)) {
    throw new Error("Creator wrapper requires an absolute CLI entry path.");
  }

  const command = [process.execPath];

  if (config.preload) command.push("--preload", config.preload);

  command.push(config.entryPath, ...config.args);

  const child = Bun.spawn(command, {
    cwd: config.cwd,
    env,
    stdin: "inherit",
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdoutTask = readCapturedStream(child.stdout);
  const stderrTask = readCapturedStream(child.stderr);
  const settled = await Promise.allSettled([child.exited, stdoutTask, stderrTask]);
  const [exit, stdout, stderr] = settled;

  if (exit.status === "rejected" || stdout.status === "rejected" || stderr.status === "rejected") {
    const failures = settled
      .filter((result) => result.status === "rejected")
      .map((result) => result.reason);

    throw new AggregateError(
      failures,
      "Creator child exit and both output readers did not settle.",
    );
  }

  if (
    !stdout.value.eof ||
    !stdout.value.readerReleased ||
    !stderr.value.eof ||
    !stderr.value.readerReleased
  ) {
    throw new Error("Creator output readers did not reach EOF and release their locks.");
  }

  if (child.signalCode !== null) {
    throw new Error(
      `Creator CLI child was terminated by signal ${child.signalCode}; natural exit code was ${exit.value}`,
    );
  }

  return {
    exitCode: exit.value,
    stdout: stdout.value.text,
    stderr: stderr.value.text,
  };
}

async function observeCreatorConsoleInput(): Promise<CreatorConsoleInput> {
  if (process.platform !== "win32") return "unknown";

  try {
    const { dlopen, ptr } = await import("bun:ffi");

    const library = dlopen("kernel32.dll", {
      GetStdHandle: { args: ["u32"], returns: "ptr" },
      GetConsoleMode: { args: ["ptr", "ptr"], returns: "i32" },
    });

    try {
      const stdInputHandle = 0xffff_fff6;
      const enableProcessedInput = 0x0001;
      const input = library.symbols.GetStdHandle(stdInputHandle);

      if (input === null) return "absent";

      const mode = new Uint32Array(1);

      if (!library.symbols.GetConsoleMode(input, ptr(mode))) return "unknown";

      return (mode[0]! & enableProcessedInput) === 0 ? "unprocessed" : "processed";
    } finally {
      library.close();
    }
  } catch {
    return "unknown";
  }
}

async function runCreatorWrapper(configPath: string): Promise<void> {
  const config = JSON.parse(await readFile(configPath, "utf8")) as CreatorConptyConfig;
  let wrapperSignals = 0;
  let cliSettlement: CreatorCliSettlement | "direct-unobserved" | "unavailable" = config.adapterPath
    ? "unavailable"
    : "direct-unobserved";
  const onInterrupt = () => {
    wrapperSignals += 1;
  };

  process.on("SIGINT", onInterrupt);

  // Observe the wrapper's input before the CLI starts, without changing the console.
  const consoleInput = config.captureConsoleInput ? await observeCreatorConsoleInput() : undefined;
  let result: CreatorCommandResult | undefined;
  let checkedInvocation: string | undefined;
  let failure: string | undefined;

  const env = { ...process.env };

  delete env.HESPERIA_CREATOR_CONPTY_BUN_OPTIONS;
  delete env.HESPERIA_CREATOR_CONPTY_NODE_OPTIONS;
  delete env.HESPERIA_CREATOR_TEST_CONPTY_NONCE;

  if (config.captureConsoleInput && config.wrapperNonce && config.adapterPath) {
    env.HESPERIA_CREATOR_TEST_CONPTY_NONCE = config.wrapperNonce;
  }

  if (process.env.HESPERIA_CREATOR_CONPTY_BUN_OPTIONS !== undefined) {
    env.BUN_OPTIONS = process.env.HESPERIA_CREATOR_CONPTY_BUN_OPTIONS;
  }

  if (process.env.HESPERIA_CREATOR_CONPTY_NODE_OPTIONS !== undefined) {
    env.NODE_OPTIONS = process.env.HESPERIA_CREATOR_CONPTY_NODE_OPTIONS;
  }

  try {
    if (config.adapterPath) {
      const adapter = (await import(pathToFileURL(config.adapterPath).href)) as CreatorAdapter;

      const checked = await adapter.runCreatorCli({
        cwd: config.cwd,
        execPath: process.execPath,
        entryPath: config.entryPath,
        args: config.args,
        ...(config.preload === undefined ? {} : { preload: config.preload }),
        env,
        stdin: "inherit",
        ...(config.wrapperNonce === undefined ? {} : { wrapperNonce: config.wrapperNonce }),
        onCreatorCliSettled(settlement) {
          cliSettlement = settlement;
        },
      });

      checkedInvocation = checked.checkedInvocation;
      result = { exitCode: checked.exitCode, stdout: checked.stdout, stderr: checked.stderr };
    } else {
      result = await runCreatorDirectly(config, env);
    }
  } catch (error) {
    failure = serializeCause(error);
  }

  process.removeListener("SIGINT", onInterrupt);

  if (result === undefined && failure === undefined) {
    failure = "Creator wrapper completed without an original CLI result.";
  }

  const receipt: CreatorConptyReceipt = {
    wrapperPid: process.pid,
    wrapperSignals,
    ...(consoleInput === undefined ? {} : { consoleInput }),
    cliSettlement,
    ...(checkedInvocation === undefined ? {} : { checkedInvocation }),
    ...(result === undefined ? { failure } : { result }),
  };

  writeFileSync(config.receiptPath, `${JSON.stringify(receipt)}\n`, { flag: "wx" });

  if (failure !== undefined) {
    process.stderr.write(failure + "\n");
    process.exitCode = 1;
  } else {
    process.stdout.write("CREATOR_CONPTY_WRAPPER_FINISHED\n");
  }
}

function recognizedCreatorSettlement(
  value: unknown,
): CreatorCliSettlement | "direct-unobserved" | "unavailable" {
  switch (value) {
    case "natural-130":
    case "natural-1":
    case "natural-other":
    case "signal-int":
    case "signal-other":
    case "rejected":
    case "direct-unobserved":
      return value;
    default:
      return "unavailable";
  }
}

function creatorCancellationOutcome(
  result: CreatorCommandResult | undefined,
  destination: string,
): string {
  const unknown = "outcome=unknown retirement=unknown";

  if (!result || typeof result.stdout !== "string") return unknown;

  try {
    const json = JSON.parse(result.stdout) as Record<string, unknown> | null;

    if (
      json?.schemaVersion !== 1 ||
      json.projectRoot !== destination ||
      json.packageName !== "elysia-app" ||
      (json.retirement !== "complete" && json.retirement !== "incomplete")
    ) {
      return unknown;
    }

    const retirement = " retirement=" + json.retirement;

    if (result.exitCode === 130 && json.status === "cancelled" && !("message" in json)) {
      return "outcome=cancelled" + retirement;
    }

    if (result.exitCode !== 1 || json.status !== "failed" || typeof json.message !== "string") {
      return unknown;
    }

    const code = /^Dependency installation failed with exit code ([1-9][0-9]{0,9})\.$/u.exec(
      json.message,
    )?.[1];

    if (code === "9") return "outcome=install-9" + retirement;
    if (code === "1") return "outcome=install-1" + retirement;

    return (code === undefined ? "outcome=failed" : "outcome=install-other") + retirement;
  } catch {
    return unknown;
  }
}

function creatorFallback(readyPath: string, etxRecorded: boolean): string {
  try {
    const sample = readFileSync(readyPath + ".fallback", "utf8");

    if (sample === "saw-etx" && etxRecorded) return "saw-etx";
    if (sample === "fired") return "fired";
  } catch {
    // Missing evidence cannot establish that the fallback ran or which event won.
  }

  return "unknown";
}

function privateRecord(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;

  return value as Record<string, unknown>;
}

function processId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

interface CreatorCliInterruptEvidence {
  readonly invocation: string;
  readonly nonce: string;
  readonly wrapperPid: number;
  readonly exitCode: number;
  readonly runId: string;
  readonly fallback: string;
  readonly parent: unknown;
  readonly callback: unknown;
  readonly sample: unknown;
  readonly ambiguous: boolean;
}

function checkedCreatorCliParent(input: CreatorCliInterruptEvidence) {
  const parent = privateRecord(input.parent);

  if (
    input.ambiguous ||
    !parent ||
    parent.invocationId !== input.invocation ||
    parent.wrapperNonce !== input.nonce ||
    parent.parentPid !== input.wrapperPid ||
    parent.runId !== input.runId ||
    parent.command !== "admitted" ||
    parent.inherited !== true ||
    parent.exitCode !== input.exitCode ||
    !processId(parent.childPid) ||
    parent.childPid === input.wrapperPid
  ) {
    return undefined;
  }

  return parent;
}

export function classifyCreatorCliInterrupt(
  input: CreatorCliInterruptEvidence,
): CreatorCliInterrupt {
  const parent = checkedCreatorCliParent(input);
  const callback = privateRecord(input.callback);

  if (
    !parent ||
    !callback ||
    Object.keys(callback).length !== 5 ||
    callback.signal !== "SIGINT" ||
    callback.nonce !== input.nonce ||
    callback.pid !== parent.childPid ||
    callback.parentPid !== input.wrapperPid ||
    !processId(callback.installerPid) ||
    callback.installerPid === callback.pid ||
    callback.installerPid === callback.parentPid
  ) {
    return "unknown";
  }

  if (input.sample === undefined) return "observed-order-unknown";

  const sample = privateRecord(input.sample);

  return input.fallback === "saw-etx" &&
    sample &&
    Object.keys(sample).length === 5 &&
    Object.entries(callback).every(
      ([key, value]) => Object.hasOwn(sample, key) && sample[key] === value,
    )
    ? "before-fallback-exit"
    : "unknown";
}

type CreatorCliProbe =
  | "unknown"
  | "arm-unconfirmed"
  | "armed-missing"
  | "armed-rejected"
  | "armed-matched";

export function classifyCreatorCliProbe(
  input: CreatorCliInterruptEvidence & { readonly arm: unknown },
): { readonly interrupt: CreatorCliInterrupt; readonly probe: CreatorCliProbe } {
  const parent = checkedCreatorCliParent(input);

  if (!parent) return { interrupt: "unknown", probe: "unknown" };

  const interrupt = classifyCreatorCliInterrupt(input);
  const arm = privateRecord(input.arm);

  if (
    !arm ||
    Object.keys(arm).length !== 4 ||
    arm.nonce !== input.nonce ||
    arm.pid !== parent.childPid ||
    arm.parentPid !== input.wrapperPid ||
    !processId(arm.installerPid) ||
    arm.installerPid === arm.pid ||
    arm.installerPid === arm.parentPid
  ) {
    return { interrupt, probe: "arm-unconfirmed" };
  }

  if (input.callback === undefined) {
    return {
      interrupt: "unknown",
      probe: input.sample === undefined ? "armed-missing" : "armed-rejected",
    };
  }

  if (interrupt === "unknown" || privateRecord(input.callback)?.installerPid !== arm.installerPid) {
    return { interrupt: "unknown", probe: "armed-rejected" };
  }

  return { interrupt, probe: "armed-matched" };
}

export function classifyCreatorCliExitProbe(
  input: CreatorCliInterruptEvidence & { readonly arm: unknown },
): "hook-unobserved" | "predicate-refused" | "write-succeeded" | "write-threw" | "unknown" {
  // The legacy invalid marker also covers a failed write. The exit verdict has its own binding.
  const parent = checkedCreatorCliParent({ ...input, ambiguous: false });
  const arm = privateRecord(input.arm);
  const evidence = privateRecord(parent?.callbackExit);

  if (
    !parent ||
    typeof parent.fragment !== "string" ||
    !parent.fragment.startsWith(
      `${input.runId}-bun-tests-${input.invocation}-hits-${parent.childPid}-`,
    ) ||
    typeof parent.sha256 !== "string" ||
    !/^[0-9a-f]{64}$/u.test(parent.sha256) ||
    !arm ||
    Object.keys(arm).length !== 4 ||
    arm.nonce !== input.nonce ||
    arm.pid !== parent.childPid ||
    arm.parentPid !== input.wrapperPid ||
    !processId(arm.installerPid) ||
    arm.installerPid === arm.pid ||
    arm.installerPid === arm.parentPid ||
    !evidence ||
    Object.keys(evidence).length !== 3 ||
    evidence.nonce !== input.nonce ||
    evidence.installerPid !== arm.installerPid
  ) {
    return "unknown";
  }

  const verdict = evidence.verdict;

  return verdict === "hook-unobserved" ||
    verdict === "predicate-refused" ||
    verdict === "write-succeeded" ||
    verdict === "write-threw"
    ? verdict
    : "unknown";
}

function readCreatorCliEvidence(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    // Only a missing file can support an absence claim. Bad contents and failed reads refuse.
    return privateRecord(error)?.code === "ENOENT" ? undefined : null;
  }
}

function readCreatorCliInterrupt(
  readyPath: string,
  profile: string | undefined,
  runId: string | undefined,
  nonce: string | undefined,
  matched: CreatorConptyReceipt | undefined,
  fallback: string,
): CreatorCliInterrupt {
  const invocation = matched?.checkedInvocation;
  const exitCode = matched?.result?.exitCode;

  if (
    !matched ||
    !profile ||
    !runId ||
    !nonce ||
    !invocation ||
    typeof exitCode !== "number" ||
    !/^creator-cli-[1-9][0-9]*-[0-9a-f-]{36}$/u.test(invocation)
  ) {
    return "unknown";
  }

  try {
    const samplePath = readyPath + ".fallback-interrupt";
    const sample = existsSync(samplePath)
      ? JSON.parse(readFileSync(samplePath, "utf8"))
      : undefined;

    return classifyCreatorCliInterrupt({
      invocation,
      nonce,
      wrapperPid: matched.wrapperPid,
      exitCode,
      runId,
      fallback,
      parent: JSON.parse(
        readFileSync(join(dirname(profile), "creator-parents", invocation + ".json"), "utf8"),
      ),
      callback: JSON.parse(readFileSync(readyPath + ".cli-interrupt", "utf8")),
      sample,
      ambiguous: existsSync(readyPath + ".cli-interrupt-invalid"),
    });
  } catch {
    return "unknown";
  }
}

function readCreatorCliProbe(
  readyPath: string,
  profile: string | undefined,
  runId: string | undefined,
  nonce: string | undefined,
  matched: CreatorConptyReceipt | undefined,
  fallback: string,
): ReturnType<typeof classifyCreatorCliProbe> & {
  readonly exitProbe: ReturnType<typeof classifyCreatorCliExitProbe> | "exit-unavailable";
} {
  const invocation = matched?.checkedInvocation;
  const exitCode = matched?.result?.exitCode;

  if (
    !matched ||
    !profile ||
    !runId ||
    !nonce ||
    !invocation ||
    typeof exitCode !== "number" ||
    !/^creator-cli-[1-9][0-9]*-[0-9a-f-]{36}$/u.test(invocation)
  ) {
    return { interrupt: "unknown", probe: "unknown", exitProbe: "exit-unavailable" };
  }

  const evidence = {
    invocation,
    nonce,
    wrapperPid: matched.wrapperPid,
    exitCode,
    runId,
    fallback,
    parent: readCreatorCliEvidence(join(dirname(profile), "creator-parents", invocation + ".json")),
    arm: readCreatorCliEvidence(readyPath + ".cli-interrupt-armed"),
    callback: readCreatorCliEvidence(readyPath + ".cli-interrupt"),
    sample: readCreatorCliEvidence(readyPath + ".fallback-interrupt"),
    ambiguous: readCreatorCliEvidence(readyPath + ".cli-interrupt-invalid") !== undefined,
  };

  return { ...classifyCreatorCliProbe(evidence), exitProbe: classifyCreatorCliExitProbe(evidence) };
}

export async function runCreatorWithConpty(input: {
  readonly cwd: string;
  readonly entryPath: string;
  readonly args: readonly string[];
  readonly preload?: string;
  readonly env: Record<string, string | undefined>;
  readonly readyPath: string;
}): Promise<CreatorConptyResult> {
  const configPath = resolve(input.cwd, "creator-conpty-config.json");
  const receiptPath = resolve(input.cwd, "creator-conpty-receipt.json");
  const adapterPath = input.env.HESPERIA_CREATOR_CLI_CAPTURE_ADAPTER || undefined;
  const bunOptions = input.env.BUN_OPTIONS;
  const nodeOptions = input.env.NODE_OPTIONS;
  const wrapperEnv: Record<string, string | undefined> = { ...input.env };

  delete wrapperEnv.BUN_OPTIONS;
  delete wrapperEnv.NODE_OPTIONS;
  delete wrapperEnv.HESPERIA_CREATOR_CONPTY_BUN_OPTIONS;
  delete wrapperEnv.HESPERIA_CREATOR_CONPTY_NODE_OPTIONS;

  if (bunOptions !== undefined) wrapperEnv.HESPERIA_CREATOR_CONPTY_BUN_OPTIONS = bunOptions;
  if (nodeOptions !== undefined) wrapperEnv.HESPERIA_CREATOR_CONPTY_NODE_OPTIONS = nodeOptions;

  const profile = input.env.HESPERIA_COVERAGE_CREATOR_CLI_PROFILE;
  const wrapperNonce = adapterPath && profile ? randomUUID() : undefined;
  const observeCancellation =
    process.platform === "win32" &&
    process.env.GITHUB_ACTIONS === "true" &&
    process.env.HESPERIA_COVERAGE_CONTEXT === "coverage-runner" &&
    process.env.HESPERIA_COVERAGE_OWNER_ID === "bun-tests" &&
    process.env.HESPERIA_COVERAGE_WORKER_CAPTURE === undefined;
  const config: CreatorConptyConfig = {
    ...(observeCancellation ? { captureConsoleInput: true } : {}),
    ...(wrapperNonce === undefined ? {} : { wrapperNonce }),
    cwd: input.cwd,
    entryPath: input.entryPath,
    args: input.args,
    ...(input.preload === undefined ? {} : { preload: input.preload }),
    ...(adapterPath === undefined ? {} : { adapterPath: resolve(adapterPath) }),
    receiptPath,
  };

  await writeFile(configPath, `${JSON.stringify(config)}\n`, { flag: "wx" });

  let etxAttempted = false;
  let etxRecorded = false;
  let etxWriteBytes: number | undefined;
  let etxWriteError: string | undefined;
  let etxWriteCause: unknown;
  let readyWatchError: string | undefined;
  let readyWatchCause: unknown;
  let readyWatchTimedOut = false;
  let terminalClosed = false;
  let terminalOutput = "";
  let wrapperTerminal: Bun.Terminal | undefined;
  let readyDeadline: ReturnType<typeof setTimeout>;
  const terminalDecoder = new TextDecoder();
  let resolveTerminal!: (value: { code: number; signal: string | null }) => void;
  const terminalDone = new Promise<{ code: number; signal: string | null }>((resolveDone) => {
    resolveTerminal = resolveDone;
  });
  const signalCreator = () => {
    if (etxAttempted) return;

    if (wrapperTerminal === undefined) return;

    try {
      if (readFileSync(input.readyPath, "utf8") !== "ready") return;
    } catch {
      return;
    }

    etxAttempted = true;
    watcher.close();
    clearTimeout(readyDeadline);

    try {
      etxWriteBytes = wrapperTerminal.write(Uint8Array.of(0x03));
    } catch (error) {
      etxWriteCause = error;
      etxWriteError = errorText(error);
    }

    // The fallback can only see this file after the one-byte write returned.
    if (etxWriteBytes === 1) {
      try {
        writeFileSync(input.readyPath + ".etx", "one", { flag: "wx" });
        etxRecorded = true;
      } catch {
        // A missing observation establishes no ordering.
      }
    }
  };
  const watcher = watch(input.cwd, signalCreator);

  watcher.on("error", (error) => {
    readyWatchCause = error;
    readyWatchError = errorText(error);
    watcher.close();
  });
  readyDeadline = setTimeout(() => {
    readyWatchTimedOut = true;
    watcher.close();
  }, 12_000);
  readyDeadline.unref();

  const helperPath = fileURLToPath(import.meta.url);
  let wrapperProcess: Bun.Subprocess<"ignore", "pipe", "inherit">;

  try {
    wrapperProcess = Bun.spawn(
      [process.execPath, "--no-env-file", "--no-install", helperPath, "wrapper", configPath],
      {
        cwd: input.cwd,
        env: wrapperEnv,
        terminal: {
          cols: 100,
          rows: 30,
          data(_terminal, bytes) {
            terminalOutput = (
              terminalOutput + terminalDecoder.decode(bytes, { stream: true })
            ).slice(-65_536);
          },
          exit(_terminal, code, signal) {
            terminalOutput = (terminalOutput + terminalDecoder.decode()).slice(-65_536);
            terminalClosed = true;
            resolveTerminal({ code, signal });
          },
        },
      },
    );
  } catch (error) {
    clearTimeout(readyDeadline);
    watcher.close();

    throw error;
  }

  wrapperTerminal = wrapperProcess.terminal;
  signalCreator();
  const [wrapperExit, terminalExit] = await Promise.allSettled([
    wrapperProcess.exited,
    terminalDone,
  ]);

  clearTimeout(readyDeadline);
  watcher.close();

  let terminalCloseError: string | undefined;
  let terminalCloseCause: unknown;

  try {
    if (wrapperProcess.terminal && !wrapperProcess.terminal.closed) {
      wrapperProcess.terminal.close();
    }
  } catch (error) {
    terminalCloseCause = error;
    terminalCloseError = errorText(error);
  }

  const terminalHandleClosed = wrapperProcess.terminal?.closed ?? false;
  let receipt: CreatorConptyReceipt | undefined;
  let receiptError: unknown;

  try {
    receipt = JSON.parse(await readFile(receiptPath, "utf8")) as CreatorConptyReceipt;
  } catch (error) {
    receiptError = error;
  }

  const transport = {
    etxAttempted,
    ...(etxWriteBytes === undefined ? {} : { etxWriteBytes }),
    ...(etxWriteError === undefined ? {} : { etxWriteError }),
    ...(readyWatchError === undefined ? {} : { readyWatchError }),
    readyWatchTimedOut,
    wrapperPid: receipt?.wrapperPid ?? wrapperProcess.pid,
    wrapperSignals: receipt?.wrapperSignals ?? 0,
    wrapperExitCode: wrapperExit.status === "fulfilled" ? wrapperExit.value : Number.NaN,
    terminalExitCode: terminalExit.status === "fulfilled" ? terminalExit.value.code : Number.NaN,
    terminalExitSignal: terminalExit.status === "fulfilled" ? terminalExit.value.signal : null,
    terminalClosed,
    terminalHandleClosed,
    terminalOutput,
    ...(terminalCloseError === undefined ? {} : { terminalCloseError }),
  };
  const transportFailures: unknown[] = [];

  if (etxWriteError !== undefined) transportFailures.push(etxWriteCause);
  if (readyWatchError !== undefined) transportFailures.push(readyWatchCause);
  if (terminalCloseError !== undefined) transportFailures.push(terminalCloseCause);

  if (wrapperExit.status === "rejected") {
    transportFailures.push(wrapperExit.reason);
  } else if (wrapperExit.value !== 0) {
    transportFailures.push(new Error(`Creator ConPTY wrapper exited with ${wrapperExit.value}.`));
  }

  if (terminalExit.status === "rejected") {
    transportFailures.push(terminalExit.reason);
  } else if (terminalExit.value.code !== 0 || terminalExit.value.signal !== null) {
    transportFailures.push(
      new Error(
        `Creator ConPTY terminal closed with code ${terminalExit.value.code} and signal ${String(terminalExit.value.signal)}.`,
      ),
    );
  }

  if (!terminalClosed || !terminalHandleClosed || terminalCloseError !== undefined) {
    transportFailures.push(
      new Error("Creator ConPTY terminal callback or handle did not close cleanly."),
    );
  }

  if (receiptError !== undefined) transportFailures.push(receiptError);

  if (receipt?.failure !== undefined) {
    transportFailures.push(new Error(`Creator ConPTY wrapper failed: ${receipt.failure}`));
  }

  if (receipt === undefined || receipt.result === undefined) {
    transportFailures.push(
      new Error("Creator ConPTY wrapper exited without the original CLI result."),
    );
  }

  if (receipt !== undefined && receipt.wrapperPid !== wrapperProcess.pid) {
    transportFailures.push(
      new Error("Creator ConPTY receipt did not identify its original wrapper process."),
    );
  }

  if (!etxAttempted || etxWriteBytes !== 1 || etxWriteError !== undefined) {
    transportFailures.push(new Error("Creator ConPTY did not accept one controller ETX byte."));
  }

  if (readyWatchError !== undefined || readyWatchTimedOut) {
    transportFailures.push(
      new Error("Creator ConPTY ready-file observation did not complete cleanly."),
    );
  }

  if ((receipt?.wrapperSignals ?? 0) < 1) {
    transportFailures.push(new Error("Creator ConPTY wrapper did not observe Ctrl+C."));
  }

  if (observeCancellation) {
    try {
      const matched = receipt?.wrapperPid === wrapperProcess.pid ? receipt : undefined;
      const consoleInput = matched?.consoleInput;
      const result = matched?.result;
      const exit = result?.exitCode;
      const stderr = typeof result?.stderr === "string" ? result.stderr : "";
      const etx =
        etxWriteError !== undefined
          ? "throw"
          : etxWriteBytes === 1
            ? "one"
            : etxWriteBytes === undefined
              ? "absent"
              : "short";
      const signal = matched?.wrapperSignals;
      const wrapper =
        wrapperExit.status === "rejected" ? "rejected" : wrapperExit.value === 0 ? "ok" : "other";
      const terminal =
        terminalExit.status === "rejected"
          ? "rejected"
          : terminalExit.value.code === 0 && terminalExit.value.signal === null
            ? "ok"
            : "other";
      const count =
        typeof signal !== "number" || !Number.isSafeInteger(signal) || signal < 0
          ? "unknown"
          : signal > 9
            ? "many"
            : signal;
      const fallback = creatorFallback(input.readyPath, etxRecorded);
      const cliInterrupt = readCreatorCliInterrupt(
        input.readyPath,
        profile,
        input.env.HESPERIA_COVERAGE_RUN_ID,
        wrapperNonce,
        matched,
        fallback,
      );
      const fields = [
        "HESPERIA_CREATOR_CANCEL_V4",
        "readyAttempt=" + Number(etxAttempted),
        "etx=" + etx,
        "watchError=" + Number(readyWatchError !== undefined),
        "deadline=" + Number(readyWatchTimedOut),
        "receipt=" +
          (matched ? "match" : receipt === undefined || receipt === null ? "absent" : "foreign"),
        "signal=" + (signal === undefined ? "missing" : signal > 0 ? "seen" : "none"),
        "result=" + Number(result !== undefined && result !== null),
        "failure=" + Number(matched?.failure !== undefined),
        "cli=" +
          (exit === undefined ? "absent" : exit === 130 ? "130" : exit === 1 ? "1" : "other"),
        "cliSettlement=" + recognizedCreatorSettlement(matched?.cliSettlement),
        "out=" + Number(stderr.includes("HESPERIA_JSON_CANCEL_STDOUT")),
        "err=" + Number(stderr.includes("HESPERIA_JSON_CANCEL_STDERR")),
        "wrapper=" + wrapper,
        "terminal=" + terminal,
        "closed=" + Number(terminalClosed),
        "handle=" + Number(terminalHandleClosed),
        "closeError=" + Number(terminalCloseError !== undefined),
        "finish=" + Number(terminalOutput.includes("CREATOR_CONPTY_WRAPPER_FINISHED")),
        "errors=" + transportFailures.length,
        "signals=" + count,
        creatorCancellationOutcome(result, resolve(input.cwd, input.args[0] ?? ".")),
        "fallback=" + fallback,
        "consoleInput=" +
          (consoleInput === "absent" ||
          consoleInput === "processed" ||
          consoleInput === "unprocessed"
            ? consoleInput
            : "unknown"),
        "cliInterrupt=" + cliInterrupt,
      ];

      writeSync(2, fields.join(" ") + "\n");

      const { probe, exitProbe } = readCreatorCliProbe(
        input.readyPath,
        profile,
        input.env.HESPERIA_COVERAGE_RUN_ID,
        wrapperNonce,
        matched,
        fallback,
      );

      writeSync(2, "HESPERIA_CREATOR_ARM_PROBE " + probe + " exit=" + exitProbe + "\n");
    } catch {
      // Diagnostic failure must preserve the original transport outcome.
    }
  }

  if (transportFailures.length > 0) {
    throw new Error(
      `Creator ConPTY transport did not settle cleanly: ${JSON.stringify(transport)}`,
      { cause: new AggregateError(transportFailures, "Creator ConPTY transport evidence failed.") },
    );
  }

  if (receipt?.result === undefined) {
    throw new Error(
      `Creator ConPTY result is missing after transport settlement: ${JSON.stringify(transport)}`,
    );
  }

  // Only the spawning test process can confirm the wrapper's completed transport.
  if (
    profile &&
    wrapperNonce &&
    receipt.checkedInvocation &&
    receipt.cliSettlement === "natural-130" &&
    receipt.result.exitCode === 130
  ) {
    const acknowledgement = {
      runId: input.env.HESPERIA_COVERAGE_RUN_ID,
      invocationId: receipt.checkedInvocation,
      wrapperNonce,
      ownerPid: process.pid,
      wrapperPid: wrapperProcess.pid,
      settlement: receipt.cliSettlement,
      exitCode: receipt.result.exitCode,
    };

    writeFileSync(
      join(dirname(profile), "creator-parents", "conpty.json"),
      JSON.stringify(acknowledgement),
      { flag: "wx" },
    );
  }

  return { ...receipt.result, transport };
}

const helperPath = fileURLToPath(import.meta.url);

if (process.argv[1] && resolve(process.argv[1]) === helperPath && process.argv[2] === "wrapper") {
  const configPath = process.argv[3];

  if (!configPath) throw new Error("Creator ConPTY wrapper configuration path is missing.");

  await runCreatorWrapper(configPath);
}
