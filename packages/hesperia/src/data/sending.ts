import type { NativeGrpcCall, NativeWriteWork } from "./channel-registry.ts";
import type { ChannelSendOptions } from "./channel-types.ts";
import type { TaskRun } from "./types.ts";

/** Exact operation and membership authority for one sender. @internal */
export interface ChannelSendContext<Message> {
  /** Inert write entrypoint of this sender's fixed native operation. */
  readonly call: Pick<NativeGrpcCall<unknown, Message, unknown>, "write">;
  /** This local membership's lifetime, independent from sibling memberships. */
  readonly signal: AbortSignal;
  /** Effective per-view default, after declaration and project precedence. */
  readonly sendTimeoutMs: number;
  /** Captured accepted-send allowance for this operation. */
  readonly maxPendingSends: number;
  /**
   * Check body restrictions, exact membership and current operation authority.
   * Shared finish closes admission through seal without invalidating accepted work.
   * @returns Nothing while this sender's captured membership and operation are current.
   * @throws The actual body, membership or operation refusal.
   */
  readonly assertActive: () => void;
  /**
   * Check the captured Owner's ancestor and execution gates before admission or provider entry.
   * @returns Nothing while this Owner remains eligible to dispatch.
   * @throws A lifecycle refusal when an ancestor or execution gate is ineligible.
   */
  readonly assertDispatchEligible: () => void;
  /**
   * Retain the actual operation's accepted-send activity and cleanup ownership.
   * @returns A callback that releases that hold after actual write release.
   * @throws A cleanup failure; an unreturned hold remains charged and is reported.
   */
  readonly retain: () => () => void;
  /**
   * Report an operation-local cleanup failure without releasing its ownership.
   * @param cause - Original failure from retention or release.
   * @returns Nothing; this callback must not throw or release a hold.
   */
  readonly reportCleanupFailure: (cause: unknown) => void;
}

/** Independent sends owned by one exact local channel membership. @internal */
export interface ChannelSender<Message> {
  /**
   * Admit a message after validation and shared retained-capacity checks.
   * @param message - Payload borrowed only by the native write ticket.
   * @param options - Own data timeout and cancellation overrides.
   * @returns A native promise with this send's identity and cancellation methods.
   * @throws Before admission when options, authority or capacity are invalid.
   */
  send(message: Message, options?: ChannelSendOptions): TaskRun<void>;
  /**
   * Wait for advisory capacity without a payload, reservation or source activity.
   * @param options - Own data cancellation option for this wait only.
   * @returns A promise rejected by cancellation or lost admission authority.
   */
  waitForCapacity(options?: { readonly signal?: AbortSignal }): Promise<void>;
  /**
   * Stop admission and reject capacity waits while preserving accepted sends.
   * @param reason - Refusal used for later admission and pending waits.
   * @returns Nothing; already accepted sends retain their independent outcomes.
   */
  seal(reason?: unknown): void;
  /**
   * Stop admission and cancel only this membership's unfinished sends.
   * @param reason - Cancellation cause retained until actual caller-access release.
   * @returns Nothing; neither sibling sends nor the shared RPC are cancelled.
   */
  close(reason?: unknown): void;
}

interface SendRecord {
  readonly id: number;
  readonly limit: number;
  readonly deadline: number;
  readonly controller: AbortController;
  readonly resolve: () => void;
  readonly reject: (cause: unknown) => void;
  failure?: { readonly cause: unknown };
  work?: NativeWriteWork;
  callerSignal?: AbortSignal;
  releaseHold?: () => void;
  stopCallerAbort?: () => void;
  timer?: ReturnType<typeof setTimeout>;
  settled: boolean;
  releaseStarted: boolean;
}

interface CapacityWaiter {
  readonly wake: () => void;
  readonly reject: (cause: unknown) => void;
}

interface CapturedOptions {
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

const signalAborted = Object.getOwnPropertyDescriptor(AbortSignal.prototype, "aborted")!.get!;
const signalReason = Object.getOwnPropertyDescriptor(AbortSignal.prototype, "reason")!.get!;
const addSignalListener = EventTarget.prototype.addEventListener;
const removeSignalListener = EventTarget.prototype.removeEventListener;

/**
 * Retained-send accounting for one physical graph/member/key and security scope.
 *
 * Keep this ledger across operation and native-context replacement. Actual work
 * from a retired operation continues to constrain later operation admission.
 * @internal
 */
export class ChannelSendLedger {
  private readonly records = new Set<SendRecord>();
  private readonly waiters = new Set<CapacityWaiter>();
  private nextId = 0;

  /**
   * Create a sender bound to one exact operation and local membership.
   * @param context - Current operation, local lifetime and actual retention hooks.
   * @returns Independent sending and advisory capacity methods for that membership.
   * @throws When a captured count or timeout is invalid.
   */
  createSender<Message>(context: ChannelSendContext<Message>): ChannelSender<Message> {
    if (!Number.isSafeInteger(context.maxPendingSends) || context.maxPendingSends <= 0) {
      throw new TypeError("maxPendingSends must be a positive safe integer");
    }

    if (!Number.isFinite(context.sendTimeoutMs) || context.sendTimeoutMs <= 0) {
      throw new TypeError("sendTimeoutMs must be finite and positive");
    }

    return new Sender(this, context);
  }

  /**
   * Check the current allowance together with every still-retained allowance.
   * @param limit - Current operation's captured allowance.
   * @returns Whether one more send could currently be admitted.
   * @internal
   */
  hasCapacity(limit: number): boolean {
    let effective = limit;

    for (const record of this.records) effective = Math.min(effective, record.limit);

    return this.records.size < effective;
  }

  /**
   * Reserve one accepted record before any payload or retention callout.
   * @param create - Internal record constructor given its ledger-local identity.
   * @returns The exact record charged until its actual release.
   * @throws RangeError when the identity sequence is exhausted.
   * @internal
   */
  accept(create: (id: number) => SendRecord): SendRecord {
    if (this.nextId >= Number.MAX_SAFE_INTEGER) {
      throw new RangeError("Channel send identity sequence is exhausted");
    }

    const record = create(++this.nextId);

    this.records.add(record);

    return record;
  }

  /**
   * Drop only the exact record whose concrete owner has released its work.
   * @param record - Positively released accepted record.
   * @returns Nothing; pending capacity observations are advisory.
   * @internal
   */
  release(record: SendRecord): void {
    if (!this.records.delete(record)) return;

    const waiting = [...this.waiters];

    for (const waiter of waiting) waiter.wake();
  }

  /**
   * Observe shared retained capacity without reserving it.
   * @param waiter - Payload-free local membership observation.
   * @returns A callback removing exactly this observation.
   * @internal
   */
  observeCapacity(waiter: CapacityWaiter): () => void {
    this.waiters.add(waiter);

    return () => {
      this.waiters.delete(waiter);
    };
  }
}

class Sender<Message> implements ChannelSender<Message> {
  private readonly unfinished = new Set<SendRecord>();
  private readonly waiters = new Set<CapacityWaiter>();
  private stopped?: { readonly cause: unknown };
  private closed = false;
  private stopMembershipAbort: () => void;

  constructor(
    private readonly ledger: ChannelSendLedger,
    private readonly context: ChannelSendContext<Message>,
  ) {
    const abort = () => this.close(signalReason.call(context.signal));

    addSignalListener.call(context.signal, "abort", abort, { once: true });

    this.stopMembershipAbort = () => {
      removeSignalListener.call(context.signal, "abort", abort);
    };

    if (signalAborted.call(context.signal)) abort();
  }

  send(message: Message, options?: ChannelSendOptions): TaskRun<void> {
    this.assertAdmission();

    const captured = captureOptions(options, true, () => this.assertAdmission());
    const timeout = captured.timeoutMs ?? this.context.sendTimeoutMs;
    const deadline = performance.now() + timeout;

    if (!Number.isFinite(deadline)) {
      throw new RangeError("Channel send deadline is unrepresentable");
    }

    this.assertAdmission();

    if (captured.signal && signalAborted.call(captured.signal)) {
      throw signalReason.call(captured.signal);
    }

    if (!this.ledger.hasCapacity(this.context.maxPendingSends)) {
      throw new TypeError("Channel send capacity is exhausted; waitForCapacity is advisory");
    }

    const controller = new AbortController();
    let resolve!: () => void;
    let reject!: (cause: unknown) => void;
    const promise = new Promise<void>((fulfill, fail) => {
      resolve = fulfill;
      reject = fail;
    });
    const record = this.ledger.accept((id) => ({
      id,
      limit: this.context.maxPendingSends,
      deadline,
      controller,
      resolve,
      reject,
      settled: false,
      releaseStarted: false,
      callerSignal: captured.signal,
    }));
    const handle: TaskRun<void> = Object.assign(promise, {
      id: record.id,
      signal: controller.signal,
      cancel: (reason: unknown = cancellation("Channel send cancelled")) => {
        this.cancel(record, reason);
      },
    });

    void promise.catch(() => undefined);

    this.unfinished.add(record);

    try {
      record.releaseHold = this.context.retain();

      if (typeof record.releaseHold !== "function") {
        throw new TypeError("Channel send retention must return its actual release callback");
      }
    } catch (cause) {
      this.reportCleanupFailure(cause);

      this.settle(record, { cause });

      return handle;
    }

    let workReturned = false;

    try {
      this.assertCurrent();

      this.context.assertDispatchEligible();

      if (captured.signal) {
        const abort = () => this.cancel(record, signalReason.call(captured.signal));

        addSignalListener.call(captured.signal, "abort", abort, { once: true });

        record.stopCallerAbort = () => {
          removeSignalListener.call(captured.signal, "abort", abort);
        };

        if (signalAborted.call(captured.signal)) abort();
      }

      this.checkDeadline(record);

      if (record.failure) throw record.failure.cause;

      this.assertCurrent();

      this.context.assertDispatchEligible();

      const work = this.context.call.write(message, controller.signal, record.deadline);

      record.work = work;
      workReturned = true;
      const released = work.released;

      void released.then(
        () => this.release(record),
        (cause: unknown) => this.reportCleanupFailure(cause),
      );

      void work.completion.then(
        () => this.complete(record),
        (cause: unknown) => this.settle(record, { cause }),
      );

      this.assertCurrent();

      this.armDeadline(record);
    } catch (cause) {
      this.cancel(record, cause);

      if (!workReturned) {
        this.release(record);

        this.settle(record, { cause });
      }
    }

    return handle;
  }

  waitForCapacity(options?: { readonly signal?: AbortSignal }): Promise<void> {
    let callerSignal: AbortSignal | undefined;

    try {
      this.assertActive();

      callerSignal = captureOptions(options, false, () => this.assertActive()).signal;

      this.assertActive();

      if (callerSignal && signalAborted.call(callerSignal)) {
        throw signalReason.call(callerSignal);
      }
    } catch (cause) {
      return observedRejection(cause);
    }

    let resolve!: () => void;
    let reject!: (cause: unknown) => void;
    const promise = new Promise<void>((fulfill, fail) => {
      resolve = fulfill;
      reject = fail;
    });
    let settled = false;
    let stopObservation: (() => void) | undefined;
    let stopAbort: (() => void) | undefined;
    const settle = (failure?: { readonly cause: unknown }) => {
      if (settled) return;

      settled = true;

      stopObservation?.();
      stopAbort?.();
      this.waiters.delete(waiter);

      if (failure) reject(failure.cause);
      else resolve();
    };
    const waiter: CapacityWaiter = {
      reject: (cause) => settle({ cause }),
      wake: () => {
        try {
          this.assertActive();

          if (callerSignal && signalAborted.call(callerSignal)) {
            throw signalReason.call(callerSignal);
          }

          if (this.ledger.hasCapacity(this.context.maxPendingSends)) settle();
        } catch (cause) {
          settle({ cause });
        }
      },
    };

    void promise.catch(() => undefined);

    this.waiters.add(waiter);

    stopObservation = this.ledger.observeCapacity(waiter);

    if (callerSignal) {
      const abort = () => settle({ cause: signalReason.call(callerSignal) });

      addSignalListener.call(callerSignal, "abort", abort, { once: true });

      stopAbort = () => {
        removeSignalListener.call(callerSignal, "abort", abort);
      };
    }

    waiter.wake();

    return promise;
  }

  seal(reason: unknown = new TypeError("Channel input is closed")): void {
    this.stopped ??= { cause: reason };

    const waiting = [...this.waiters];

    for (const waiter of waiting) waiter.reject(this.stopped.cause);
  }

  close(reason: unknown = cancellation("Channel membership closed")): void {
    if (this.closed) return;

    this.closed = true;

    this.seal(reason);
    this.stopMembershipAbort();

    const accepted = [...this.unfinished];

    for (const record of accepted) this.cancel(record, reason);
  }

  private assertActive(): void {
    this.assertCurrent();

    if (this.stopped) throw this.stopped.cause;
  }

  private assertAdmission(): void {
    this.assertActive();

    this.context.assertDispatchEligible();
  }

  private assertCurrent(): void {
    this.context.assertActive();

    if (signalAborted.call(this.context.signal)) {
      throw signalReason.call(this.context.signal);
    }
  }

  private cancel(record: SendRecord, cause: unknown): void {
    if (record.settled) return;

    record.failure ??= { cause };

    if (record.timer !== undefined) clearTimeout(record.timer);

    record.timer = undefined;

    if (!signalAborted.call(record.controller.signal))
      record.controller.abort(record.failure.cause);
  }

  private checkDeadline(record: SendRecord): void {
    if (!record.settled && performance.now() >= record.deadline) {
      this.cancel(record, new DOMException("Channel send deadline expired", "TimeoutError"));
    }
  }

  private armDeadline(record: SendRecord): void {
    this.checkDeadline(record);

    if (record.settled || record.failure) return;

    record.timer = setTimeout(
      () => {
        record.timer = undefined;

        this.armDeadline(record);
      },
      Math.min(Math.max(record.deadline - performance.now(), 1), 2_147_483_647),
    );
  }

  private complete(record: SendRecord): void {
    this.checkDeadline(record);

    if (!record.failure) {
      try {
        this.assertCurrent();

        if (record.callerSignal && signalAborted.call(record.callerSignal)) {
          this.cancel(record, signalReason.call(record.callerSignal));
        }
      } catch (cause) {
        this.cancel(record, cause);
      }
    }

    this.checkDeadline(record);

    this.settle(record);
  }

  private settle(record: SendRecord, failure?: { readonly cause: unknown }): void {
    if (record.settled) return;

    record.failure ??= failure;
    record.settled = true;

    if (record.timer !== undefined) clearTimeout(record.timer);

    try {
      record.stopCallerAbort?.();

      record.stopCallerAbort = undefined;
    } catch (cause) {
      this.reportCleanupFailure(cause);
    }

    record.timer = undefined;

    this.unfinished.delete(record);

    if (record.failure) record.reject(record.failure.cause);
    else record.resolve();
  }

  private release(record: SendRecord): void {
    if (record.releaseStarted) return;

    record.releaseStarted = true;

    try {
      record.stopCallerAbort?.();

      record.stopCallerAbort = undefined;

      record.releaseHold!();
    } catch (cause) {
      this.reportCleanupFailure(cause);

      return;
    }

    record.releaseHold = undefined;
    record.work = undefined;

    this.ledger.release(record);
  }

  private reportCleanupFailure(cause: unknown): void {
    try {
      this.context.reportCleanupFailure(cause);
    } catch {
      // A broken diagnostic callback cannot release the affected ownership.
    }
  }
}

/** Capture the caller's fields before the first use of a prepared Page view. @internal */
export function captureOptions(
  value: unknown,
  allowTimeout: boolean,
  assertActive: () => void,
): CapturedOptions {
  if (value === undefined) return {};

  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("Channel send options require own data fields");
  }

  const keys = Reflect.ownKeys(value);

  assertActive();

  let timeoutMs: number | undefined;
  let signal: AbortSignal | undefined;

  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    assertActive();

    if (
      !descriptor ||
      !("value" in descriptor) ||
      (key !== "signal" && !(allowTimeout && key === "timeoutMs"))
    ) {
      throw new TypeError("Channel send options require only supported own data fields");
    }

    if (key === "timeoutMs") {
      if (
        descriptor.value !== undefined &&
        (typeof descriptor.value !== "number" ||
          !Number.isFinite(descriptor.value) ||
          descriptor.value <= 0)
      ) {
        throw new TypeError("Channel send timeoutMs must be finite and positive");
      }

      timeoutMs = descriptor.value;
    } else if (descriptor.value !== undefined) {
      signalAborted.call(descriptor.value);

      signal = descriptor.value;
    }
  }

  return { timeoutMs, signal };
}

function cancellation(message: string): DOMException {
  return new DOMException(message, "AbortError");
}

function observedRejection(cause: unknown): Promise<void> {
  const promise = Promise.reject<void>(cause);

  void promise.catch(() => undefined);

  return promise;
}
