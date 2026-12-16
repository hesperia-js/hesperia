import {
  CliRenderEvents,
  createCliRenderer,
  type CliRenderer,
  type CliRendererConfig,
  type CliRendererErrorEvent,
  type KeyEvent,
  type MouseEvent,
} from "@opentui/core";
import {
  createRenderHostRoot,
  type CallerProps,
  type RenderHostRoot,
  type RuntimeComponent,
} from "hesperia/runtime";
import { createTerminalHost } from "./host.ts";

/** Available render-area dimensions for the private creator presentation. */
export interface TerminalViewport {
  readonly columns: number;
  readonly rows: number;
}

/** Caller-owned streams and controller notifications for one interactive session. */
export interface TerminalSessionOptions {
  readonly stdin: NonNullable<CliRendererConfig["stdin"]>;
  readonly stdout: NonNullable<CliRendererConfig["stdout"]>;
  readonly signal: AbortSignal;
  /** Cancel the current controller operation; terminal closure does not settle its children. */
  readonly onCancel: () => void;
  /** Observe the first fatal failure after the shared dispatch gate has closed. */
  readonly onFailure: (error: unknown) => void;
  /** Update presentation state synchronously without replacing the mounted root. */
  readonly onResize?: (viewport: TerminalViewport) => void;
  readonly warn?: (message: string) => void;
}

/** Private session lifetime; the controller retains engine, final-output and exit ownership. */
export interface TerminalSession {
  readonly open: boolean;
  /** Last live render-area snapshot; reading it does not wait for terminal presentation. */
  readonly viewport: TerminalViewport;
  /** Shared restoration result, rejecting with originating and cleanup failures when present. */
  readonly closed: Promise<void>;

  /** Mount one synchronous compiled definition through the shared Hesperia root. */
  mount<P>(definition: RuntimeComponent<P, unknown>, props: CallerProps<P>): void;

  /** Wait for shared scheduling/effects only; this is not a native paint acknowledgement. */
  settled(): Promise<void>;

  /** Stop dispatch and dispose synchronously, then await native closure and listener release. */
  close(reason?: unknown): Promise<void>;
}

type Host = ReturnType<typeof createTerminalHost>;
type Root = RenderHostRoot<Host["root"], NonNullable<ReturnType<Host["native"]>>>;
type State = "opening" | "live" | "closing" | "closed";

/**
 * Acquire one real OpenTUI renderer and its document-free Hesperia root.
 *
 * Cancellation while acquisition is pending keeps the input/effect gate closed
 * and awaits the factory before releasing a later-acquired renderer. The factory
 * owns its own setup-failure cleanup; this session preserves the failure it exposes.
 * Controller callback exceptions join cleanup errors without skipping restoration.
 *
 * @param options Actual controller streams, cancellation and presentation callbacks.
 * @returns A mountable session only after native acquisition and failure subscriptions.
 * @throws Rejects after restoration when acquisition fails or cancellation wins opening.
 */
export async function openTerminalSession(
  options: TerminalSessionOptions,
): Promise<TerminalSession> {
  let state: State = "opening";
  let renderer: CliRenderer | undefined;
  let root: Root | undefined;
  let viewport: TerminalViewport | undefined;
  let factoryPending = true;
  let openingDestroyed = false;
  let expectedDestroy = false;
  let insideDestroy = false;
  let closingReason: unknown;
  let gateClosed = false;
  let closingGate = false;
  let rootDisposed = false;
  let disposingRoot = false;
  let restorationStarted = false;
  let failureNotified = false;
  let cancellationNotified = false;
  const errors: unknown[] = [];
  const observedErrors = new Set<unknown>();
  const releases: (() => void)[] = [];
  let resolveClosed!: () => void;
  let rejectClosed!: (error: unknown) => void;
  const closed = new Promise<void>((resolve, reject) => {
    resolveClosed = resolve;
    rejectClosed = reject;
  });

  void closed.catch(() => undefined);

  const record = (error: unknown): void => {
    if (observedErrors.has(error)) return;

    observedErrors.add(error);

    errors.push(error);
  };

  const notifyFailure = (error: unknown): void => {
    if (failureNotified) return;

    failureNotified = true;

    try {
      options.onFailure(error);
    } catch (failure) {
      record(failure);
    }
  };

  const stop = (reason: unknown): void => {
    if (state === "closed") return;

    if (state !== "closing") {
      state = "closing";
      closingReason = reason;
    }

    if (root && !gateClosed) {
      gateClosed = true;
      closingGate = true;

      try {
        root.closeGate();
      } catch (error) {
        record(error);
      } finally {
        closingGate = false;
      }
    }
  };

  const disposeRoot = (): void => {
    if (!root || rootDisposed) return;

    rootDisposed = true;
    disposingRoot = true;

    try {
      root.dispose(closingReason);
    } catch (error) {
      record(error);

      notifyFailure(error);
    } finally {
      disposingRoot = false;
    }
  };

  const restore = async (native: CliRenderer | undefined): Promise<void> => {
    if (native) {
      try {
        await native.closed;
      } catch (error) {
        record(error);

        notifyFailure(error);
      }
    }

    for (const release of releases.splice(0).reverse()) {
      try {
        release();
      } catch (error) {
        record(error);

        notifyFailure(error);
      }
    }

    state = "closed";

    if (errors.length === 1) rejectClosed(errors[0]);
    else if (errors.length) rejectClosed(new AggregateError(errors, "Terminal session failed."));
    else resolveClosed();
  };

  const continueClose = (): void => {
    if (state !== "closing" || closingGate) return;

    if (errors.length) notifyFailure(errors[0]);

    disposeRoot();

    if (factoryPending || restorationStarted || disposingRoot) return;

    restorationStarted = true;

    const native = renderer;

    if (native && !native.isDestroyed && !insideDestroy) {
      expectedDestroy = true;

      try {
        native.destroy();
      } catch (error) {
        record(error);

        notifyFailure(error);
      }
    }

    void restore(native);
  };

  const fail = (error: unknown): void => {
    if (state === "closed") return;

    record(error);

    stop(error);

    notifyFailure(error);

    continueClose();
  };

  const cancellationReason = (): unknown =>
    options.signal.aborted
      ? (options.signal.reason ?? new Error("Terminal session cancelled."))
      : new Error("Terminal session cancelled.");

  const cancel = (): void => {
    if (state === "closing" || state === "closed") return;

    stop(cancellationReason());

    if (!cancellationNotified) {
      cancellationNotified = true;

      try {
        options.onCancel();
      } catch (error) {
        fail(error);
      }
    }

    continueClose();
  };

  const onDestroy = (): void => {
    if (factoryPending) {
      openingDestroyed = true;

      return;
    }

    if (!expectedDestroy && state !== "closing" && state !== "closed")
      fail(new Error("Native terminal renderer was unexpectedly destroyed."));
  };

  const onNativeDestroy = (): void => {
    insideDestroy = true;

    try {
      if (!expectedDestroy && state !== "closing" && state !== "closed")
        fail(new Error("Native terminal renderer was unexpectedly destroyed."));
      else if (state === "closing") disposeRoot();
    } finally {
      insideDestroy = false;
    }
  };

  const isOpen = (): boolean =>
    state === "live" &&
    root?.open === true &&
    renderer?.isDestroyed === false &&
    !options.signal.aborted;

  const isClosing = (): boolean => state === "closing";

  const onKey = (event: KeyEvent): void => {
    if (!isOpen() || (event.name !== "escape" && !(event.name === "c" && event.ctrl))) return;

    event.preventDefault();

    event.stopPropagation();

    cancel();
  };

  const onResize = (): void => {
    if (!isOpen()) return;

    viewport = Object.freeze({ columns: renderer!.width, rows: renderer!.height });

    try {
      options.onResize?.(viewport);
    } catch (error) {
      fail(error);
    }
  };

  const onRenderError = (event: CliRendererErrorEvent): void => {
    fail(new Error("Native terminal rendering failed.", { cause: event }));
  };

  const onHandlerError = (event: { readonly error: unknown; readonly event: MouseEvent }): void => {
    fail(new Error("Native terminal input handler failed.", { cause: event }));
  };

  const onAbort = (): void => cancel();

  options.signal.addEventListener("abort", onAbort);

  releases.push(() => options.signal.removeEventListener("abort", onAbort));

  if (options.signal.aborted) {
    cancel();

    factoryPending = false;

    continueClose();

    await closed;

    throw closingReason;
  }

  try {
    renderer = await createCliRenderer({
      stdin: options.stdin,
      stdout: options.stdout,
      exitOnCtrlC: false,
      exitSignals: [],
      onDestroy,
    });
  } catch (error) {
    factoryPending = false;

    fail(error);

    await closed;

    throw error;
  }

  factoryPending = false;

  try {
    const native = renderer;
    const subscriptions = [
      [CliRenderEvents.RENDER_ERROR, onRenderError],
      [CliRenderEvents.HANDLER_ERROR, onHandlerError],
      [CliRenderEvents.DESTROY, onNativeDestroy],
      [CliRenderEvents.RESIZE, onResize],
    ] as const;

    for (const [event, listener] of subscriptions) {
      native.on(event, listener);

      releases.push(() => native.off(event, listener));
    }

    void native.closed.then(
      () => {
        if (state !== "closing" && state !== "closed")
          fail(new Error("Native terminal renderer closed before session completion."));
      },
      (error: unknown) => fail(error),
    );

    native.keyInput.on("keypress", onKey);

    releases.push(() => native.keyInput.off("keypress", onKey));

    viewport = Object.freeze({ columns: native.width, rows: native.height });

    if (openingDestroyed || native.isDestroyed)
      fail(new Error("Native terminal renderer was destroyed during initialization."));

    if (options.signal.aborted) cancel();

    if (isClosing()) {
      continueClose();

      await closed;

      throw closingReason;
    }

    root = createRenderHostRoot(createTerminalHost(native, fail), {
      onFailure: fail,
      warn: options.warn,
    });

    state = "live";
  } catch (error) {
    fail(error);

    await closed;

    throw error;
  }

  const requireRoot = (): Root => {
    if (!isOpen()) throw new Error("Terminal session is not open.");

    return root!;
  };

  return {
    get open() {
      return isOpen();
    },
    get viewport() {
      return viewport!;
    },
    closed,
    mount(definition, props) {
      const current = requireRoot();

      try {
        current.mount(definition, props);
      } catch (error) {
        fail(error);

        throw error;
      }
    },
    async settled() {
      const current = requireRoot();

      try {
        await current.settled();

        requireRoot();
      } catch (error) {
        if (state === "live") fail(error);

        throw error;
      }
    },
    close(reason) {
      stop(reason);

      continueClose();

      return closed;
    },
  };
}
