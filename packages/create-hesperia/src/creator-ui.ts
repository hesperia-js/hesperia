import {
  executeCreator,
  resolveCreator,
  type CreatorOperation,
  type CreatorProgress,
  type CreatorRequest,
  type CreatorResult,
  type CreatorRetirement,
  type CreatorStopReport,
} from "./creator.ts";
import type { CreatorOutputChunk } from "./installer.ts";
import CreatorView from "#creator-view";
import type { CreatorViewProps, CreatorViewSnapshot } from "#creator-view-contract";
import {
  openTerminalSession,
  type TerminalSession,
  type TerminalSessionOptions,
} from "./terminal/session.js";

const outputTailLimit = 64 * 1024;

type ControllerDisposition = "active" | "cancelled" | "failed" | "created";

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
}

interface ControllerState {
  disposition: ControllerDisposition;
  request: CreatorRequest;
  operationStatus: CreatorViewSnapshot["operation"];
  sessionStatus: CreatorViewSnapshot["session"];
  retirementStatus: CreatorViewSnapshot["retirement"];
  stopRequested: boolean;
  progress: CreatorProgress | undefined;
  message: string | undefined;
  output: CreatorOutputChunk[];
  outputBytes: number;
  outputTruncated: boolean;
  acceptingPresentation: boolean;
  submitted: boolean;
  sessionOpening: boolean;
  publisher: ((snapshot: CreatorViewSnapshot) => void) | undefined;
  detachPresentation: (() => void) | undefined;
  session: TerminalSession | undefined;
  sessionClose: Promise<void> | undefined;
  operation: CreatorOperation | undefined;
  stopAttempt: Promise<CreatorStopReport> | undefined;
  result: CreatorResult | undefined;
  retirement: CreatorRetirement | undefined;
  failure: unknown;
  cancellationReason: unknown;
  stop: CreatorStopReport | undefined;
  cleanupFailures: unknown[];
  seenCleanupFailures: Set<unknown>;
}

export interface CreatorInteractiveOptions {
  readonly request: CreatorRequest;
  readonly signal: AbortSignal;
  readonly stdin: TerminalSessionOptions["stdin"];
  readonly stdout: TerminalSessionOptions["stdout"];
}

export interface CreatorInteractiveOutcome {
  readonly status: Exclude<ControllerDisposition, "active">;
  readonly request: CreatorRequest;
  readonly snapshot: CreatorViewSnapshot;
  readonly result: CreatorResult | undefined;
  readonly error: unknown;
  readonly cancellationReason: unknown;
  readonly stop: CreatorStopReport | undefined;
  readonly operation: CreatorOperation | undefined;
  readonly cleanupFailures: readonly unknown[];
}

function deferred<T>(): Deferred<T> {
  let resolvePromise!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    resolvePromise = resolve;
  });

  return {
    promise,
    resolve(value) {
      resolvePromise(value);
    },
  };
}

function copyRequest(request: CreatorRequest): CreatorRequest {
  const { destination, hostIntegration, developmentRuntime, install } = request;

  return Object.freeze({
    destination,
    hostIntegration,
    developmentRuntime: developmentRuntime === undefined ? "bun" : developmentRuntime,
    install,
  });
}

function assertInteractiveDevelopmentRuntime(value: unknown): asserts value is "bun" {
  if (value === "bun") return;

  if (value === "deployment") {
    throw new Error('The deployment runtime is unavailable for this starter. Choose "bun".');
  }

  throw new TypeError('Creator request development runtime must be "bun" or "deployment".');
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) return error.message;

  try {
    return String(error);
  } catch {
    return "An unexpected creator error occurred.";
  }
}

function snapshotFor(state: ControllerState): CreatorViewSnapshot {
  return Object.freeze({
    request: state.request,
    operation: state.operationStatus,
    session: state.sessionStatus,
    retirement: state.retirementStatus,
    stopRequested: state.stopRequested,
    progress: state.progress,
    message: state.message,
    output: Object.freeze([...state.output]),
    outputBytes: state.outputBytes,
    outputTruncated: state.outputTruncated,
  });
}

function appendOutput(state: ControllerState, chunk: CreatorOutputChunk): void {
  if (chunk.channel !== "stdout" && chunk.channel !== "stderr") {
    throw new TypeError("Creator installer output has an unknown channel.");
  }

  if (!(chunk.bytes instanceof Uint8Array)) {
    throw new TypeError("Creator installer output must contain bytes.");
  }

  if (chunk.bytes.byteLength === 0) return;

  let bytes = chunk.bytes.slice();

  if (bytes.byteLength > outputTailLimit) {
    bytes = bytes.slice(bytes.byteLength - outputTailLimit);
    state.output = [];
    state.outputBytes = 0;
    state.outputTruncated = true;
  }

  let excess = Math.max(0, state.outputBytes + bytes.byteLength - outputTailLimit);

  while (excess > 0) {
    const oldest = state.output[0];

    if (oldest === undefined) break;

    if (oldest.bytes.byteLength <= excess) {
      state.output.shift();
      state.outputBytes -= oldest.bytes.byteLength;
      excess -= oldest.bytes.byteLength;
    } else {
      state.output[0] = Object.freeze({
        channel: oldest.channel,
        bytes: oldest.bytes.slice(excess),
      });
      state.outputBytes -= excess;
      excess = 0;
    }

    state.outputTruncated = true;
  }

  state.output.push(Object.freeze({ channel: chunk.channel, bytes }));
  state.outputBytes += bytes.byteLength;
}

/**
 * Run one interactive Creator request through the selected terminal view.
 *
 * The returned operation is present only when its real result or retirement is
 * still outstanding. Session restoration and operation retirement remain
 * separate observations.
 *
 * @param options - Initial typed request, caller cancellation, and terminal streams.
 * @returns Command outcome, final bounded view snapshot, and any pending owner.
 */
export async function runCreatorInteractive(
  options: CreatorInteractiveOptions,
): Promise<CreatorInteractiveOutcome> {
  const initialRequest = copyRequest(options.request);

  assertInteractiveDevelopmentRuntime(initialRequest.developmentRuntime);
  const signal = options.signal;
  const stdin = options.stdin;
  const stdout = options.stdout;
  const state: ControllerState = {
    disposition: "active",
    request: initialRequest,
    operationStatus: "editing",
    sessionStatus: "opening",
    retirementStatus: "not-started",
    stopRequested: false,
    progress: undefined,
    message: undefined,
    output: [],
    outputBytes: 0,
    outputTruncated: false,
    acceptingPresentation: true,
    submitted: false,
    sessionOpening: false,
    publisher: undefined,
    detachPresentation: undefined,
    session: undefined,
    sessionClose: undefined,
    operation: undefined,
    stopAttempt: undefined,
    result: undefined,
    retirement: undefined,
    failure: undefined,
    cancellationReason: undefined,
    stop: undefined,
    cleanupFailures: [],
    seenCleanupFailures: new Set(),
  };
  const submission = deferred<void>();
  const terminalChange = deferred<void>();
  const resultObserved = deferred<void>();
  const retirementObserved = deferred<void>();
  let publicationPending = false;
  let publicationDirty = false;
  let publicationPromise: Promise<void> | undefined;
  let resolvePublication!: () => void;
  let abortListenerInstalled = false;

  const recordCleanupFailure = (error: unknown): void => {
    if (state.seenCleanupFailures.has(error)) return;

    state.seenCleanupFailures.add(error);
    state.cleanupFailures.push(error);
  };

  const releasePresentation = (): void => {
    state.acceptingPresentation = false;
    state.publisher = undefined;
    const detach = state.detachPresentation;

    state.detachPresentation = undefined;

    if (detach === undefined) return;

    try {
      detach();
    } catch (error) {
      recordCleanupFailure(error);

      if (state.disposition === "active") fail(error);
    }
  };

  const requestStopOnce = (reason: unknown): void => {
    const operation = state.operation;

    if (operation === undefined || state.stopRequested) return;

    state.stopRequested = true;
    let stop: Promise<CreatorStopReport>;

    try {
      stop = operation.requestStop(reason);
    } catch (error) {
      recordCleanupFailure(error);

      return;
    }

    state.stopAttempt = stop;

    void stop.then(
      (report) => {
        state.stop = report;
      },
      (error: unknown) => {
        recordCleanupFailure(error);
      },
    );
  };

  const startSessionClose = (reason?: unknown): Promise<void> | undefined => {
    if (state.sessionClose !== undefined) return state.sessionClose;

    const session = state.session;

    if (session === undefined) return undefined;

    let resolveClose!: () => void;
    const closePromise = new Promise<void>((resolve) => {
      resolveClose = resolve;
    });

    state.sessionClose = closePromise;
    releasePresentation();

    if (state.sessionStatus !== "failed") state.sessionStatus = "closing";

    const closeReason = state.failure ?? state.cancellationReason ?? reason;
    let closed: Promise<void>;

    try {
      closed = session.close(closeReason);
    } catch (error) {
      closed = Promise.reject(error);
    }

    void closed.then(
      () => {
        state.sessionStatus = "closed";
        state.session = undefined;
        resolveClose();
      },
      (error: unknown) => {
        state.sessionStatus = "failed";
        state.session = undefined;

        if (state.disposition === "active") fail(error);
        else recordCleanupFailure(error);

        resolveClose();
      },
    );

    return closePromise;
  };

  function fail(error: unknown, message = errorMessage(error)): void {
    if (state.disposition !== "active") {
      recordCleanupFailure(error);

      return;
    }

    state.disposition = "failed";
    state.failure = error;
    state.operationStatus = "failed";
    state.message = message;
    if (!state.sessionOpening && state.session === undefined) state.sessionStatus = "failed";
    terminalChange.resolve();
    releasePresentation();
    requestStopOnce(error);
    startSessionClose(error);
  }

  function cancel(reason: unknown): void {
    if (state.disposition !== "active") return;

    state.disposition = "cancelled";
    state.cancellationReason = reason;
    state.operationStatus = "cancelled";
    state.message = "Creation cancelled.";
    if (!state.sessionOpening && state.session === undefined) state.sessionStatus = "closed";
    terminalChange.resolve();
    releasePresentation();
    requestStopOnce(reason);
    startSessionClose(reason);
  }

  const schedulePresentation = (): Promise<void> => {
    if (!state.acceptingPresentation || state.publisher === undefined) return Promise.resolve();

    publicationDirty = true;

    if (publicationPending) return publicationPromise ?? Promise.resolve();

    publicationPending = true;
    publicationPromise = new Promise<void>((resolve) => {
      resolvePublication = resolve;
    });

    queueMicrotask(() => {
      publicationDirty = false;

      try {
        if (state.acceptingPresentation) state.publisher?.(snapshotFor(state));
      } catch (error) {
        fail(error);
      }

      publicationPending = false;
      const finishPublication = resolvePublication;

      publicationPromise = undefined;
      finishPublication();

      if (publicationDirty) void schedulePresentation();
    });

    return publicationPromise;
  };

  const attachView = (publish: (snapshot: CreatorViewSnapshot) => void): (() => void) => {
    if (!state.acceptingPresentation || state.disposition !== "active") {
      return () => undefined;
    }

    if (state.publisher !== undefined)
      throw new Error("Creator view already has a presentation publisher.");

    state.publisher = publish;
    let attachedPublisher: ((snapshot: CreatorViewSnapshot) => void) | undefined = publish;

    const detach = (): void => {
      const current = attachedPublisher;

      attachedPublisher = undefined;

      if (current !== undefined && state.publisher === current) state.publisher = undefined;
    };

    state.detachPresentation = detach;

    return detach;
  };

  const updateRequest = (request: CreatorRequest): void => {
    if (!state.acceptingPresentation || state.disposition !== "active" || state.submitted) return;

    try {
      state.request = copyRequest(request);
      void schedulePresentation();
    } catch (error) {
      fail(error);
    }
  };

  const submit = (): void => {
    if (!state.acceptingPresentation || state.disposition !== "active" || state.submitted) return;

    state.submitted = true;
    state.operationStatus = "running";
    state.message = "Preparing project.";
    void schedulePresentation();
    submission.resolve();
  };

  const receiveProgress = (progress: CreatorProgress): void => {
    if (!state.acceptingPresentation || state.disposition !== "active") return;

    try {
      state.progress = progress;
      state.message = undefined;
      void schedulePresentation();
    } catch (error) {
      fail(error);
      throw error;
    }
  };

  const receiveOutput = (chunk: CreatorOutputChunk): void => {
    if (!state.acceptingPresentation || state.disposition !== "active") return;

    try {
      appendOutput(state, chunk);
      void schedulePresentation();
    } catch (error) {
      fail(error);
      throw error;
    }
  };

  const observeOperation = (operation: CreatorOperation): void => {
    state.operation = operation;
    state.retirementStatus = "pending";

    void operation.result
      .then(
        (result) => {
          state.result = result;
          resultObserved.resolve();

          if (state.disposition !== "active") return;

          if (result.status === "created") {
            state.operationStatus = "created";
            state.message = "Project created; confirming cleanup.";
            void schedulePresentation();
          } else if (result.status === "cancelled") {
            cancel(signal.reason ?? new Error("Creation cancelled."));
          } else {
            fail(
              result.cause !== undefined ? result.cause : new Error(result.message),
              result.message,
            );
          }
        },
        (error: unknown) => {
          resultObserved.resolve();
          fail(error);
        },
      )
      .catch((error: unknown) => {
        resultObserved.resolve();
        fail(error);
      });

    void operation.retired
      .then(
        (retirement) => {
          if (retirement.acquisitionClosed !== true || retirement.executionFinished !== true) {
            const error = new Error(
              "Creator retirement did not include positive closed-acquisition evidence.",
            );

            state.retirementStatus = "unknown";
            retirementObserved.resolve();
            fail(error);

            return;
          }

          state.retirement = retirement;
          state.retirementStatus = "retired";
          retirementObserved.resolve();
          void schedulePresentation();
        },
        (error: unknown) => {
          state.retirementStatus = "unknown";
          retirementObserved.resolve();
          fail(error);
        },
      )
      .catch((error: unknown) => {
        state.retirementStatus = "unknown";
        retirementObserved.resolve();
        fail(error);
      });
  };

  const onAbort = (): void => {
    cancel(signal.reason ?? new Error("Creation cancelled."));
  };

  function handleSessionOpenFailure(error: unknown): void {
    state.sessionOpening = false;
    state.sessionStatus = state.disposition === "cancelled" ? "closed" : "failed";

    if (state.disposition === "active") fail(error);
    else if (state.disposition === "failed") recordCleanupFailure(error);
  }

  try {
    signal.addEventListener("abort", onAbort, { once: true });
    abortListenerInstalled = true;

    if (signal.aborted) onAbort();

    if (state.disposition === "active") {
      state.sessionOpening = true;

      try {
        const session = await openTerminalSession({
          stdin,
          stdout,
          signal,
          onCancel: () => cancel(new Error("Creation cancelled.")),
          onFailure: (error) => fail(error),
        });

        state.sessionOpening = false;
        state.session = session;
        state.sessionStatus = session.open ? "open" : "closing";
        void session.closed.catch((error: unknown) => {
          if (state.disposition === "active") fail(error);
          else recordCleanupFailure(error);
        });

        if (state.disposition !== "active")
          startSessionClose(state.failure ?? state.cancellationReason);
        else if (!session.open)
          fail(new Error("Terminal session closed before the Creator view mounted."));
      } catch (error) {
        handleSessionOpenFailure(error);
      }
    }

    const session = state.session;

    if (state.disposition === "active" && session !== undefined) {
      const viewProps: CreatorViewProps = {
        initialSnapshot: snapshotFor(state),
        attach: attachView,
        onRequestChange: updateRequest,
        onSubmit: submit,
      };

      try {
        session.mount(CreatorView, viewProps);
      } catch (error) {
        fail(error);
      }

      if (state.disposition === "active") {
        const settlement = session.settled().then(
          () => ({ kind: "settled" as const }),
          (error: unknown) => ({ kind: "failed" as const, error }),
        );
        const settled = await Promise.race([
          settlement,
          terminalChange.promise.then(() => ({ kind: "terminal" as const })),
        ]);

        if (settled.kind === "failed" && state.disposition === "active") fail(settled.error);

        if (state.disposition === "active" && !session.open) {
          fail(new Error("Terminal session closed before Creator submission."));
        }
      }
    }

    if (state.disposition === "active") {
      await Promise.race([submission.promise, terminalChange.promise]);
    }

    if (state.disposition === "active" && state.submitted) {
      try {
        const plan = resolveCreator(state.request);

        if (state.disposition === "active") {
          const operation = executeCreator(plan, {
            signal,
            installerOutput: { kind: "capture", onChunk: receiveOutput },
            onProgress: receiveProgress,
          });

          observeOperation(operation);
        }
      } catch (error) {
        fail(error);
      }
    }

    if (state.disposition === "active" && state.operation !== undefined) {
      await Promise.race([resultObserved.promise, terminalChange.promise]);
    }

    if (
      state.disposition === "active" &&
      state.result?.status === "created" &&
      state.retirement === undefined
    ) {
      await Promise.race([retirementObserved.promise, terminalChange.promise]);
    }

    if (
      state.disposition === "active" &&
      state.result?.status === "created" &&
      state.retirement !== undefined
    ) {
      state.message = undefined;
      await schedulePresentation();

      if (state.disposition === "active" && state.session !== undefined) {
        const session = state.session;
        const settlement = session.settled().then(
          () => ({ kind: "settled" as const }),
          (error: unknown) => ({ kind: "failed" as const, error }),
        );
        const settled = await Promise.race([
          settlement,
          terminalChange.promise.then(() => ({ kind: "terminal" as const })),
        ]);

        if (settled.kind === "failed" && state.disposition === "active") fail(settled.error);

        if (state.disposition === "active")
          await startSessionClose()?.catch((error: unknown) => fail(error));
      }

      if (state.disposition === "active") state.sessionStatus = "closed";
    }
  } catch (error) {
    fail(error);
  }

  const normalSuccessReady = (): boolean =>
    state.disposition === "active" &&
    state.result?.status === "created" &&
    state.retirement !== undefined &&
    state.sessionStatus === "closed";

  if (!normalSuccessReady() && state.disposition !== "created") {
    startSessionClose(state.failure ?? state.cancellationReason);

    if (state.sessionClose !== undefined) await state.sessionClose;

    if (state.stopAttempt !== undefined && state.stop === undefined) {
      try {
        state.stop = await state.stopAttempt;
      } catch (error) {
        recordCleanupFailure(error);
      }
    }

    await Promise.resolve();
  }

  if (abortListenerInstalled) {
    try {
      signal.removeEventListener("abort", onAbort);
    } catch (error) {
      if (state.disposition === "active") fail(error);
      else recordCleanupFailure(error);
    }
  }

  if (state.disposition === "active") {
    if (signal.aborted) onAbort();

    if (state.disposition === "active" && normalSuccessReady()) {
      state.disposition = "created";
    } else if (state.disposition === "active") {
      fail(new Error("Creator interactive operation ended without a completed result."));
    }
  }

  if (state.disposition !== "created") {
    startSessionClose(state.failure ?? state.cancellationReason);

    if (state.sessionClose !== undefined) await state.sessionClose;

    if (state.stopAttempt !== undefined && state.stop === undefined) {
      try {
        state.stop = await state.stopAttempt;
      } catch (error) {
        recordCleanupFailure(error);
      }
    }

    await Promise.resolve();
  }

  const snapshot = snapshotFor(state);
  const operationPending =
    state.operation !== undefined && (state.result === undefined || state.retirement === undefined);

  return Object.freeze({
    status: state.disposition === "active" ? "failed" : state.disposition,
    request: state.request,
    snapshot,
    result: state.result,
    error: state.failure,
    cancellationReason: state.cancellationReason,
    stop: state.stop,
    operation: operationPending ? state.operation : undefined,
    cleanupFailures: Object.freeze([...state.cleanupFailures]),
  });
}
