/** One chunk of actual output from the dependency installer. */
export interface CreatorOutputChunk {
  readonly channel: "stdout" | "stderr";
  readonly bytes: Uint8Array;
}

/** Output handling selected by the creator's real command caller. */
export type CreatorInstallerOutputMode =
  | {
      readonly kind: "descriptors";
      readonly stdout: number;
      readonly stderr: number;
    }
  | { readonly kind: "capture" };

export type CreatorInstallerStreamState =
  | "borrowed"
  | "reading"
  | "eof"
  | "read-failed"
  | "release-failed";

export interface CreatorInstallerChannelSnapshot {
  readonly state: CreatorInstallerStreamState;
  readonly readerReleased: boolean | null;
}

/** Current evidence for the installer resources owned by this operation. */
export interface CreatorInstallerResourceSnapshot {
  readonly child: {
    readonly state: "running" | "exited" | "unknown";
    readonly pid: number | null;
    readonly exitCode: number | null;
    readonly signalCode: string | number | null;
  };
  readonly outputMode: "descriptors" | "capture";
  readonly stdout: CreatorInstallerChannelSnapshot;
  readonly stderr: CreatorInstallerChannelSnapshot;
  readonly delivery: "not-applicable" | "open" | "closed" | "complete" | "failed";
  readonly outputPendingResource: boolean;
  readonly failures: readonly string[];
}

/** Positive evidence that the direct installer and all owned readers retired. */
export interface CreatorInstallerRetirement {
  readonly pid: number | null;
  readonly exitCode: number;
  readonly signalCode: string | number | null;
  readonly outputMode: "descriptors" | "capture";
  readonly stdoutEof: boolean | null;
  readonly stderrEof: boolean | null;
  readonly stdoutReaderReleased: boolean | null;
  readonly stderrReaderReleased: boolean | null;
  readonly delivery: "not-applicable" | "closed" | "complete" | "failed";
  readonly failures: readonly string[];
}

/** One bounded direct-child stop and output observation. */
export interface CreatorInstallerStop {
  readonly pid: number | null;
  readonly signalRequested: "SIGINT" | null;
  readonly forcedStopRequested: boolean;
  readonly reaped: boolean;
  readonly exitCode: number | null;
  readonly signalCode: string | number | null;
  /** This field describes only the direct child. */
  readonly pendingResource: boolean;
  /** Capture debt is reported separately from the direct child. */
  readonly outputPendingResource: boolean;
  readonly signalRequestError?: string;
  readonly unrefError?: string;
  readonly resources: CreatorInstallerResourceSnapshot;
}

export type CreatorInstallerResult =
  | {
      readonly status: "installed";
      readonly resources: CreatorInstallerResourceSnapshot;
    }
  | {
      readonly status: "cancelled";
      readonly stop: CreatorInstallerStop;
      readonly resources: CreatorInstallerResourceSnapshot;
    }
  | {
      readonly status: "failed";
      readonly message: string;
      readonly cause?: unknown;
      readonly stop?: CreatorInstallerStop;
      readonly resources: CreatorInstallerResourceSnapshot;
    };

/** Private installer owner used by the creator operation. */
export interface CreatorInstallerOperation {
  readonly result: Promise<CreatorInstallerResult>;
  readonly retired: Promise<CreatorInstallerRetirement>;
  readonly requestStop: (reason?: unknown) => Promise<CreatorInstallerStop>;
  readonly fail: (reason: unknown) => Promise<CreatorInstallerStop>;
  readonly snapshot: () => CreatorInstallerResourceSnapshot;
}

interface InstallerSubprocess {
  readonly pid?: number;
  readonly exited: Promise<number>;
  readonly exitCode?: number | null;
  readonly signalCode?: string | number | null;
  readonly stdout?: unknown;
  readonly stderr?: unknown;
  kill(signal: "SIGINT" | "SIGKILL"): unknown;
  unref(): unknown;
}

interface ChannelState {
  state: CreatorInstallerStreamState;
  readerReleased: boolean | null;
}

interface ExitObservation {
  readonly status: "exited";
  readonly exitCode: number;
  readonly signalCode: string | number | null;
}

interface ExitFailure {
  readonly status: "unknown";
  readonly error: unknown;
}

type ExitResult = ExitObservation | ExitFailure;
type StopKind = "cancelled" | "failed";

interface StopCause {
  readonly kind: StopKind;
  readonly reason?: unknown;
}

const stopWaitMs = 5_000;
const postExitOutputWaitMs = 5_000;
const maximumChunkBytes = 16 * 1024;

function safeErrorMessage(error: unknown): string {
  try {
    const message = error instanceof Error ? error.message : String(error);

    return typeof message === "string" ? message : "Creator operation failed.";
  } catch {
    return "Creator operation failed.";
  }
}

function frozenSnapshot(
  child: InstallerSubprocess,
  exit: ExitResult | undefined,
  outputMode: CreatorInstallerOutputMode,
  stdout: ChannelState,
  stderr: ChannelState,
  delivery: CreatorInstallerResourceSnapshot["delivery"],
  failures: readonly string[],
): CreatorInstallerResourceSnapshot {
  const capture = outputMode.kind === "capture";
  const stdoutSnapshot = Object.freeze({ ...stdout });
  const stderrSnapshot = Object.freeze({ ...stderr });
  const outputPendingResource =
    capture &&
    (stdout.state !== "eof" ||
      stdout.readerReleased !== true ||
      stderr.state !== "eof" ||
      stderr.readerReleased !== true);

  return Object.freeze({
    child: Object.freeze({
      state:
        exit?.status === "exited" ? "exited" : exit?.status === "unknown" ? "unknown" : "running",
      pid: typeof child.pid === "number" ? child.pid : null,
      exitCode: exit?.status === "exited" ? exit.exitCode : null,
      signalCode: exit?.status === "exited" ? exit.signalCode : null,
    }),
    outputMode: capture ? "capture" : "descriptors",
    stdout: stdoutSnapshot,
    stderr: stderrSnapshot,
    delivery,
    outputPendingResource,
    failures: Object.freeze([...failures]),
  });
}

function readableStream(value: unknown, channel: "stdout" | "stderr"): ReadableStream<Uint8Array> {
  if (
    typeof value !== "object" ||
    value === null ||
    !("getReader" in value) ||
    typeof value.getReader !== "function"
  ) {
    throw new TypeError(`Bun install ${channel} did not provide a readable pipe.`);
  }

  return value as ReadableStream<Uint8Array>;
}

function waitFor<T>(promise: Promise<T>, timeoutMs: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>((resolveTimeout) => {
    timer = setTimeout(() => resolveTimeout(undefined), timeoutMs);
  });

  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

/**
 * Start the fixed Bun installer and take ownership of its real child and, in
 * capture mode, both readable output pipes.
 *
 * @param projectRoot - Completed scaffold used as the install working directory.
 * @param outputMode - Borrowed descriptors for the terminal-free command or owned capture pipes.
 * @param onChunk - Synchronous consumer for captured bytes; each view is at most 16 KiB.
 * @param onObserverFailure - Internal callback that closes creator admission after a consumer throws.
 * @returns A private result, retirement, stop, and resource-snapshot owner.
 */
export function startCreatorInstaller(
  projectRoot: string,
  outputMode: CreatorInstallerOutputMode,
  onChunk: ((chunk: CreatorOutputChunk) => void) | undefined,
  onObserverFailure: (reason: unknown) => void,
): CreatorInstallerOperation {
  const command = [process.execPath, "install"];
  const spawned =
    outputMode.kind === "capture"
      ? Bun.spawn(command, {
          cwd: projectRoot,
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        })
      : Bun.spawn(command, {
          cwd: projectRoot,
          stdout: outputMode.stdout,
          stderr: outputMode.stderr,
        });
  const child = spawned as unknown as InstallerSubprocess;
  const capture = outputMode.kind === "capture";
  const stdout: ChannelState = {
    state: capture ? "reading" : "borrowed",
    readerReleased: capture ? false : null,
  };
  const stderr: ChannelState = {
    state: capture ? "reading" : "borrowed",
    readerReleased: capture ? false : null,
  };
  const failures: string[] = [];
  let delivery: CreatorInstallerResourceSnapshot["delivery"] = capture
    ? onChunk === undefined
      ? "closed"
      : "open"
    : "not-applicable";
  let deliveryObserver = onChunk;
  let observerFailure: ((reason: unknown) => void) | undefined = onObserverFailure;
  let exit: ExitResult | undefined;
  let retirement: CreatorInstallerRetirement | undefined;
  let resolveRetirement!: (value: CreatorInstallerRetirement) => void;
  const retired = new Promise<CreatorInstallerRetirement>((resolveRetired) => {
    resolveRetirement = resolveRetired;
  });
  let stopCause: StopCause | undefined;
  let stopAttempt: Promise<CreatorInstallerStop> | undefined;
  let resolveStopCause!: (cause: StopCause) => void;
  const stopRequested = new Promise<StopCause>((resolveStop) => {
    resolveStopCause = resolveStop;
  });

  function snapshot(): CreatorInstallerResourceSnapshot {
    return frozenSnapshot(child, exit, outputMode, stdout, stderr, delivery, failures);
  }

  function maybeRetire(): void {
    if (retirement !== undefined || exit?.status !== "exited") return;

    if (
      capture &&
      (stdout.state !== "eof" ||
        stdout.readerReleased !== true ||
        stderr.state !== "eof" ||
        stderr.readerReleased !== true)
    ) {
      return;
    }

    deliveryObserver = undefined;
    observerFailure = undefined;
    const resources = snapshot();

    retirement = Object.freeze({
      pid: resources.child.pid,
      exitCode: exit.exitCode,
      signalCode: exit.signalCode,
      outputMode: resources.outputMode,
      stdoutEof: capture ? stdout.state === "eof" : null,
      stderrEof: capture ? stderr.state === "eof" : null,
      stdoutReaderReleased: capture ? stdout.readerReleased === true : null,
      stderrReaderReleased: capture ? stderr.readerReleased === true : null,
      delivery:
        resources.delivery === "open"
          ? "complete"
          : resources.delivery === "not-applicable"
            ? "not-applicable"
            : resources.delivery,
      failures: Object.freeze([...failures]),
    });
    resolveRetirement(retirement);
  }

  function closeDelivery(status: "closed" | "failed"): void {
    if (!capture) {
      deliveryObserver = undefined;
      observerFailure = undefined;

      return;
    }

    if (delivery === "complete" || delivery === "failed") {
      deliveryObserver = undefined;
      observerFailure = undefined;

      return;
    }

    delivery = status;
    deliveryObserver = undefined;
    observerFailure = undefined;
  }

  function recordFailure(error: unknown): void {
    failures.push(safeErrorMessage(error));
  }

  function notifyObserverFailure(error: unknown): void {
    const notify = observerFailure;

    observerFailure = undefined;

    try {
      notify?.(error);
    } catch (observerError) {
      recordFailure(observerError);
    }
  }

  function maybeCompleteDelivery(): void {
    if (
      capture &&
      delivery === "open" &&
      stdout.state === "eof" &&
      stdout.readerReleased === true &&
      stderr.state === "eof" &&
      stderr.readerReleased === true
    ) {
      delivery = "complete";
      deliveryObserver = undefined;
      observerFailure = undefined;
    }
  }

  let stdoutPump: Promise<void> = Promise.resolve();
  let stderrPump: Promise<void> = Promise.resolve();

  // Give Creator the installer handle before accessing the child's exit observer.
  async function observeExit(): Promise<ExitResult> {
    await Promise.resolve();

    try {
      const exitCode = await child.exited;
      const signalCode = child.signalCode;

      exit = {
        status: "exited",
        exitCode,
        signalCode:
          typeof signalCode === "string" || typeof signalCode === "number" ? signalCode : null,
      };

      maybeRetire();
    } catch (error) {
      exit = { status: "unknown", error };

      recordFailure(error);
    }

    return exit;
  }

  const exitPromise = observeExit();

  async function waitForOutputDrain(): Promise<boolean> {
    if (!capture) return true;

    const drained = Promise.all([stdoutPump, stderrPump]).then(() => true);
    const observed = await waitFor(drained, postExitOutputWaitMs);

    return observed === true;
  }

  async function waitForChildExit(): Promise<ExitResult | undefined> {
    const deadline = performance.now() + stopWaitMs;
    const observed = await waitFor(exitPromise, Math.max(0, deadline - performance.now()));

    if (observed?.status === "exited") return observed;

    if (observed?.status === "unknown") {
      const remaining = deadline - performance.now();

      if (remaining > 0) await waitFor(new Promise<void>(() => {}), remaining);
    }

    return undefined;
  }

  async function makeStopReport(
    signalRequested: "SIGINT" | null,
    forcedStopRequested: boolean,
    reaped: boolean,
    signalRequestError?: string,
    unrefError?: string,
  ): Promise<CreatorInstallerStop> {
    if (reaped) await waitForOutputDrain();

    return Object.freeze({
      pid: typeof child.pid === "number" ? child.pid : null,
      signalRequested,
      forcedStopRequested,
      reaped,
      exitCode: exit?.status === "exited" ? exit.exitCode : null,
      signalCode: exit?.status === "exited" ? exit.signalCode : null,
      pendingResource: !reaped,
      outputPendingResource: snapshot().outputPendingResource,
      ...(signalRequestError === undefined ? {} : { signalRequestError }),
      ...(unrefError === undefined ? {} : { unrefError }),
      resources: snapshot(),
    });
  }

  function hasExitStatus(): boolean {
    // A status can rule out another signal, but only the original exit observation proves retirement.
    try {
      const { exitCode, signalCode } = child;

      return (
        typeof exitCode === "number" ||
        typeof signalCode === "number" ||
        typeof signalCode === "string"
      );
    } catch (error) {
      recordFailure(error);

      return false;
    }
  }

  async function performStop(): Promise<CreatorInstallerStop> {
    let signalRequested: "SIGINT" | null = null;
    let signalRequestError: string | undefined;
    let unrefError: string | undefined;
    let forcedStopRequested = false;
    let observedExit = exit;

    if (observedExit?.status !== "exited") {
      signalRequested = "SIGINT";

      try {
        child.kill("SIGINT");
      } catch (error) {
        signalRequestError = safeErrorMessage(error);
        recordFailure(error);
      }

      observedExit = await waitForChildExit();
    }

    if (observedExit?.status !== "exited" && !hasExitStatus()) {
      forcedStopRequested = true;

      try {
        child.kill("SIGKILL");
      } catch (error) {
        signalRequestError ??= safeErrorMessage(error);
        recordFailure(error);
      }

      observedExit = await waitForChildExit();
    }

    const reaped = observedExit?.status === "exited";

    if (!reaped) {
      try {
        child.unref();
      } catch (error) {
        unrefError = safeErrorMessage(error);
        recordFailure(error);
      }
    }

    return makeStopReport(
      signalRequested,
      forcedStopRequested,
      reaped,
      signalRequestError,
      unrefError,
    );
  }

  function requestStopFor(kind: StopKind, reason?: unknown): Promise<CreatorInstallerStop> {
    if (stopAttempt !== undefined) return stopAttempt;

    if (retirement !== undefined) {
      stopAttempt = Promise.resolve(
        Object.freeze({
          pid: retirement.pid,
          signalRequested: null,
          forcedStopRequested: false,
          reaped: true,
          exitCode: retirement.exitCode,
          signalCode: retirement.signalCode,
          pendingResource: false,
          outputPendingResource: false,
          resources: snapshot(),
        }),
      );

      return stopAttempt;
    }

    stopCause = Object.freeze({ kind, ...(reason === undefined ? {} : { reason }) });
    closeDelivery(kind === "failed" ? "failed" : "closed");
    resolveStopCause(stopCause);
    stopAttempt = performStop().catch((error: unknown) => {
      recordFailure(error);

      return makeStopReport(null, false, exit?.status === "exited", safeErrorMessage(error));
    });

    void stopAttempt.catch(() => undefined);

    return stopAttempt;
  }

  function failFromOutput(error: unknown): void {
    recordFailure(error);
    notifyObserverFailure(error);
    closeDelivery("failed");
    void requestStopFor("failed", error).catch(() => undefined);
  }

  async function consume(
    channel: "stdout" | "stderr",
    reader: ReadableStreamDefaultReader<Uint8Array>,
    state: ChannelState,
  ): Promise<void> {
    try {
      while (true) {
        const item = await reader.read();

        if (item.done) {
          state.state = "eof";
          break;
        }

        if (!(item.value instanceof Uint8Array)) {
          throw new TypeError(`Bun install ${channel} returned a non-byte chunk.`);
        }

        for (let offset = 0; offset < item.value.byteLength; offset += maximumChunkBytes) {
          const bytes = item.value.subarray(offset, offset + maximumChunkBytes);
          const observer = deliveryObserver;

          if (delivery !== "open" || observer === undefined) continue;

          try {
            observer({ channel, bytes });
          } catch (error) {
            failFromOutput(error);
          }
        }
      }
    } catch (error) {
      state.state = "read-failed";
      failFromOutput(error);
    } finally {
      try {
        reader.releaseLock();
        state.readerReleased = true;
      } catch (error) {
        state.state = "release-failed";
        state.readerReleased = false;
        recordFailure(error);
        failFromOutput(error);
      }

      maybeCompleteDelivery();
      maybeRetire();
    }
  }

  let stdoutStream: ReadableStream<Uint8Array> | undefined;
  let stderrStream: ReadableStream<Uint8Array> | undefined;
  const pipeFailures: unknown[] = [];

  if (capture) {
    try {
      stdoutStream = readableStream(child.stdout, "stdout");
    } catch (error) {
      stdout.state = "read-failed";
      stdout.readerReleased = false;
      recordFailure(error);
      pipeFailures.push(error);
    }

    try {
      stderrStream = readableStream(child.stderr, "stderr");
    } catch (error) {
      stderr.state = "read-failed";
      stderr.readerReleased = false;
      recordFailure(error);
      pipeFailures.push(error);
    }
  }

  function acquireReader(
    stream: ReadableStream<Uint8Array> | undefined,
    state: ChannelState,
  ): ReadableStreamDefaultReader<Uint8Array> | undefined {
    if (stream === undefined) return undefined;

    try {
      return stream.getReader();
    } catch (error) {
      state.state = "read-failed";
      state.readerReleased = false;
      recordFailure(error);
      pipeFailures.push(error);

      return undefined;
    }
  }

  const stdoutReader = acquireReader(stdoutStream, stdout);
  const stderrReader = acquireReader(stderrStream, stderr);

  if (stdoutReader !== undefined) {
    stdoutPump = Promise.resolve().then(() => consume("stdout", stdoutReader, stdout));
  }

  if (stderrReader !== undefined) {
    stderrPump = Promise.resolve().then(() => consume("stderr", stderrReader, stderr));
  }

  if (pipeFailures.length > 0) {
    const primary = pipeFailures[0];

    notifyObserverFailure(primary);
    closeDelivery("failed");
    void requestStopFor("failed", primary).catch(() => undefined);
  }

  maybeCompleteDelivery();
  maybeRetire();
  async function stopOutcome(cause: StopCause): Promise<CreatorInstallerResult> {
    const stop = await (stopAttempt ?? requestStopFor(cause.kind, cause.reason));
    const resources = snapshot();

    if (cause.kind === "cancelled") {
      return Object.freeze({ status: "cancelled", stop, resources });
    }

    return Object.freeze<CreatorInstallerResult>({
      status: "failed",
      message: safeErrorMessage(cause.reason),
      cause: cause.reason,
      stop,
      resources,
    });
  }

  async function run(): Promise<CreatorInstallerResult> {
    const first = await Promise.race([
      exitPromise.then((result) => ({ kind: "exit" as const, result })),
      stopRequested.then((cause) => ({ kind: "stop" as const, cause })),
    ]);

    if (first.kind === "stop") return stopOutcome(first.cause);

    if (first.result.status === "unknown") {
      return stopOutcome({ kind: "failed", reason: first.result.error });
    }

    const drainOutcome = await waitFor(
      Promise.race([
        Promise.all([stdoutPump, stderrPump]).then(() => ({ kind: "drained" as const })),
        stopRequested.then((cause) => ({ kind: "stop" as const, cause })),
      ]),
      postExitOutputWaitMs,
    );

    if (drainOutcome === undefined) {
      closeDelivery("closed");

      return Object.freeze({
        status: "failed",
        message: "Bun install exited, but captured output did not reach EOF within five seconds.",
        resources: snapshot(),
      });
    }

    if (drainOutcome.kind === "stop") return stopOutcome(drainOutcome.cause);

    if (stopCause !== undefined) return stopOutcome(stopCause);

    if (
      stdout.state === "read-failed" ||
      stdout.state === "release-failed" ||
      stderr.state === "read-failed" ||
      stderr.state === "release-failed"
    ) {
      const cause =
        failures.length > 0 ? new Error(failures[0]) : new Error("Bun install output failed.");

      return stopOutcome({ kind: "failed", reason: cause });
    }

    if (first.result.exitCode !== 0) {
      return Object.freeze({
        status: "failed",
        message: `Dependency installation failed with exit code ${first.result.exitCode}.`,
        resources: snapshot(),
      });
    }

    if (capture && delivery !== "complete") {
      return Object.freeze({
        status: "failed",
        message: "Captured installer output was not fully delivered.",
        resources: snapshot(),
      });
    }

    return Object.freeze({ status: "installed", resources: snapshot() });
  }

  const result = run();

  void result.catch(() => undefined);

  return Object.freeze({
    result,
    retired,
    requestStop: (reason?: unknown) => requestStopFor("cancelled", reason),
    fail: (reason: unknown) => requestStopFor("failed", reason),
    snapshot,
  });
}
