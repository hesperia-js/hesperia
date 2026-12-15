import {
  fromBinary,
  toBinary,
  type DescMethodBiDiStreaming,
  type DescMethodClientStreaming,
  type MessageShape,
} from "@bufbuild/protobuf";
import { Code, ConnectError, type Transport } from "@connectrpc/connect";
import type { NativeGrpcCall, NativeGrpcSuccess, NativeWriteWork } from "hesperia/runtime";
import type { NativeGrpcChannelOptions } from "./native-channel.ts";

interface Deferred<Value> {
  readonly promise: Promise<Value>;
  readonly resolve: (value: Value) => void;
  readonly reject: (cause: unknown) => void;
}

interface WriteRecord<Message> {
  message: Message | undefined;
  readonly signal: AbortSignal;
  readonly deadline: number;
  readonly completion: Deferred<void>;
  readonly release: Deferred<void>;
  failure?: { readonly cause: unknown };
  accessing: boolean;
  settled: boolean;
  stopAbort?: () => void;
}

interface Configuration<Opening> {
  readonly method: DescMethodClientStreaming | DescMethodBiDiStreaming;
  readonly transport: Transport;
  readonly nativeOptions: NativeGrpcChannelOptions<Opening>["nativeOptions"];
}

interface CallContext {
  readonly abortSignal: AbortSignal;
  readonly reportCleanupFailure: (cause: unknown) => void;
}

const signalAborted = Object.getOwnPropertyDescriptor(AbortSignal.prototype, "aborted")!.get!;
const signalReason = Object.getOwnPropertyDescriptor(AbortSignal.prototype, "reason")!.get!;
const addSignalListener = EventTarget.prototype.addEventListener;
const removeSignalListener = EventTarget.prototype.removeEventListener;

/** Construct the inert call retained by the Channel operation. @internal */
export function createConnectChannelCall<Opening, Incoming, Message, Result>(
  configuration: Configuration<Opening>,
  opening: Opening,
  context: CallContext,
): NativeGrpcCall<Incoming, Message, Result> {
  return new ConnectChannelCall<Opening, Incoming, Message, Result>(
    configuration,
    opening,
    context,
  );
}

class ConnectChannelCall<Opening, Incoming, Message, Result> implements NativeGrpcCall<
  Incoming,
  Message,
  Result
> {
  private readonly outcome = deferred<NativeGrpcSuccess<Result>>();
  private readonly release = deferred<void>();
  private readonly controller = new AbortController();
  private readonly records = new Set<WriteRecord<Message>>();
  private changed = deferred<void>();
  private phase: "inert" | "running" | "ended" = "inert";
  private inputClosed = false;
  private inputFailure?: { readonly cause: unknown };
  private failure?: { readonly cause: unknown };
  private writer?: WritableStreamDefaultWriter<WriteRecord<Message>>;
  private writerDone = false;
  private runDone = false;
  private nativeComplete = false;
  private finishPromise?: Promise<void>;
  private requestDemand?: Deferred<
    IteratorResult<MessageShape<DescMethodClientStreaming["input"]>>
  >;

  private receiveDemand?: Deferred<IteratorResult<Incoming>>;
  private incomingTaken = false;
  private stopSource?: () => void;

  readonly terminal = this.outcome.promise;
  readonly released = this.release.promise;
  readonly incoming: AsyncIterable<Incoming>;

  constructor(
    private readonly configuration: Configuration<Opening>,
    private opening: Opening | undefined,
    private readonly context: CallContext,
  ) {
    this.incoming = {
      [Symbol.asyncIterator]: () => {
        if (this.incomingTaken) throw new TypeError("A native channel has one incoming consumer");

        this.incomingTaken = true;

        return {
          next: () => this.nextIncoming(),
          return: async () => {
            this.cancel(new DOMException("Incoming consumer closed", "AbortError"));

            return { done: true as const, value: undefined };
          },
        };
      },
    };
  }

  start(): void {
    if (this.phase !== "inert") return;

    this.phase = "running";

    try {
      const stream = new WritableStream<WriteRecord<Message>>({
        write: (record) => this.consume(record),
        close: () => this.closeInput(),
      });

      this.writer = stream.getWriter();

      const source = this.context.abortSignal;
      const abort = () => this.cancel(signalReason.call(source));

      addSignalListener.call(source, "abort", abort, { once: true });

      this.stopSource = () => removeSignalListener.call(source, "abort", abort);

      if (signalAborted.call(source)) abort();

      queueMicrotask(() => {
        void this.run();
      });
    } catch (cause) {
      this.end({ cause });
      if (!this.writer) this.writerDone = true;
      this.runDone = true;
      this.maybeRelease();
    }
  }

  write(message: Message, signal: AbortSignal, deadline: number): NativeWriteWork {
    if (this.phase !== "running" || this.inputClosed || this.finishPromise)
      throw new TypeError("Native input is closed");

    const record: WriteRecord<Message> = {
      message,
      signal,
      deadline,
      completion: deferred<void>(),
      release: deferred<void>(),
      accessing: false,
      settled: false,
    };
    const ticket: NativeWriteWork = {
      completion: record.completion.promise,
      released: record.release.promise,
    };

    this.records.add(record);

    queueMicrotask(() => this.submit(record));

    return ticket;
  }

  finish(): Promise<void> {
    if (this.finishPromise) return this.finishPromise;

    const finished = deferred<void>();

    this.finishPromise = finished.promise;

    // Earlier write submissions were queued before this close request.
    queueMicrotask(() => {
      if (this.inputFailure || !this.writer) {
        finished.reject(
          this.inputFailure ? this.inputFailure.cause : new TypeError("Native input is closed"),
        );
        return;
      }

      void this.writer.close().then(
        () => {
          this.writerDone = true;
          finished.resolve();
          this.maybeRelease();
        },
        (cause: unknown) => {
          this.writerDone = true;
          finished.reject(cause);
          this.maybeRelease();
        },
      );
    });

    return this.finishPromise;
  }

  cancel(reason: unknown = new DOMException("Native RPC cancelled", "AbortError")): void {
    if (this.phase === "ended") return;

    this.end({ cause: reason });

    if (!this.writer) {
      this.runDone = true;
      this.writerDone = true;
      this.maybeRelease();
    }
  }

  private submit(record: WriteRecord<Message>): void {
    const abort = () => this.failRecord(record, signalReason.call(record.signal));

    try {
      addSignalListener.call(record.signal, "abort", abort, { once: true });
      record.stopAbort = () => removeSignalListener.call(record.signal, "abort", abort);

      if (signalAborted.call(record.signal)) abort();
    } catch (cause) {
      this.failRecord(record, cause);
      this.releaseRecord(record);
      return;
    }

    if (this.inputFailure) this.failRecord(record, this.inputFailure.cause);

    const writer = this.writer;

    if (!writer) {
      this.failRecord(record, new TypeError("Native input is unavailable"));
      this.releaseRecord(record);
      return;
    }

    try {
      void writer.write(record).then(
        () => this.releaseRecord(record),
        (cause: unknown) => {
          this.failRecord(record, cause);
          this.releaseRecord(record);
        },
      );
    } catch (cause) {
      this.failRecord(record, cause);
      this.releaseRecord(record);
    }
  }

  private async consume(record: WriteRecord<Message>): Promise<void> {
    try {
      while (!record.failure && !this.inputClosed && !this.requestDemand) {
        await this.changed.promise;
      }

      if (record.failure) return;

      if (this.inputClosed) {
        this.failRecord(
          record,
          this.inputFailure ? this.inputFailure.cause : new TypeError("Native input is closed"),
        );
        return;
      }

      if (this.expired(record)) return;

      record.accessing = true;
      let bytes: Uint8Array;

      try {
        bytes = toBinary(
          this.configuration.method.input,
          record.message as unknown as MessageShape<DescMethodClientStreaming["input"]>,
        );
      } finally {
        record.message = undefined;
        record.accessing = false;

        if (record.failure) this.settleRecord(record);
      }

      if (record.failure) return;

      if (this.expired(record)) return;

      const owned = fromBinary(this.configuration.method.input, bytes);

      if (record.failure || this.inputClosed) {
        if (!record.failure)
          this.failRecord(
            record,
            this.inputFailure ? this.inputFailure.cause : new TypeError("Native input is closed"),
          );

        return;
      }

      if (this.expired(record)) return;

      const demand = this.requestDemand;

      if (!demand) throw new TypeError("Connect request demand was withdrawn");

      this.requestDemand = undefined;
      demand.resolve({ done: false, value: owned });
      record.settled = true;
      record.completion.resolve();
    } catch (cause) {
      this.failRecord(record, cause);
    }
  }

  private failRecord(record: WriteRecord<Message>, cause: unknown): void {
    if (record.settled) return;

    record.failure ??= { cause };

    if (!record.accessing) {
      record.message = undefined;
      this.settleRecord(record);
    }

    this.notify();
  }

  private expired(record: WriteRecord<Message>): boolean {
    if (performance.now() < record.deadline) return false;

    this.failRecord(record, new DOMException("Channel send deadline expired", "TimeoutError"));

    return true;
  }

  private settleRecord(record: WriteRecord<Message>): void {
    if (record.settled || !record.failure) return;

    record.settled = true;
    record.completion.reject(record.failure.cause);
  }

  private releaseRecord(record: WriteRecord<Message>): void {
    if (!this.records.has(record)) return;

    if (!record.settled)
      this.failRecord(
        record,
        this.inputFailure ? this.inputFailure.cause : new TypeError("Native write did not settle"),
      );

    try {
      record.stopAbort?.();
    } catch (cause) {
      this.context.reportCleanupFailure(cause);
      return;
    }

    record.message = undefined;
    record.stopAbort = undefined;
    this.records.delete(record);
    record.release.resolve();
    this.maybeRelease();
  }

  private nextRequest(): Promise<IteratorResult<MessageShape<DescMethodClientStreaming["input"]>>> {
    if (this.inputFailure) return Promise.reject(this.inputFailure.cause);
    if (this.inputClosed) return Promise.resolve({ done: true, value: undefined });
    if (this.requestDemand) return Promise.reject(new TypeError("Concurrent Connect input demand"));

    this.requestDemand = deferred();
    const promise = this.requestDemand.promise;

    this.notify();

    return promise;
  }

  private closeInput(): void {
    this.inputClosed = true;
    this.requestDemand?.resolve({ done: true, value: undefined });
    this.requestDemand = undefined;
    this.notify();
  }

  private stopInput(cause: unknown): void {
    if (this.inputClosed) return;

    this.inputFailure = { cause };
    this.inputClosed = true;
    this.requestDemand?.reject(cause);
    this.requestDemand = undefined;

    for (const record of this.records) this.failRecord(record, cause);

    this.notify();

    if (this.writer && !this.writerDone) {
      void this.writer.abort(cause).then(
        () => {
          this.writerDone = true;
          this.maybeRelease();
        },
        (error: unknown) => {
          this.context.reportCleanupFailure(error);
        },
      );
    }
  }

  private nextIncoming(): Promise<IteratorResult<Incoming>> {
    if (this.failure) return Promise.reject(this.failure.cause);
    if (this.phase === "ended") return Promise.resolve({ done: true, value: undefined });
    if (this.receiveDemand) return Promise.reject(new TypeError("Concurrent incoming demand"));

    this.receiveDemand = deferred();
    const promise = this.receiveDemand.promise;

    this.notify();

    return promise;
  }

  private async deliver(value: Incoming): Promise<void> {
    while (this.phase !== "ended" && !this.receiveDemand) await this.changed.promise;

    if (this.phase === "ended")
      throw this.failure ? this.failure.cause : new TypeError("Native call ended");

    const demand = this.receiveDemand!;

    this.receiveDemand = undefined;
    demand.resolve({ done: false, value });
  }

  private async run(): Promise<void> {
    let iterator: AsyncIterator<MessageShape<DescMethodClientStreaming["output"]>> | undefined;
    let iteratorDone = false;

    try {
      if (this.isEnded()) return;

      const resolver = this.configuration.nativeOptions;
      const { timeoutMs, headers, contextValues, onHeader, onTrailer } =
        resolver?.(this.opening as Opening, { abortSignal: this.controller.signal }) ?? {};

      this.opening = undefined;

      if (this.controller.signal.aborted) throw this.controller.signal.reason;

      const input = {
        [Symbol.asyncIterator]: () => ({
          next: () => this.nextRequest(),
          return: async () => {
            if (!this.inputClosed)
              this.stopInput(
                this.failure
                  ? this.failure.cause
                  : new TypeError("Connect stopped accepting input"),
              );

            return { done: true as const, value: undefined };
          },
          throw: async (cause: unknown) => {
            this.end({ cause });

            throw cause;
          },
        }),
      };
      const response = await this.configuration.transport.stream(
        this.configuration.method,
        this.controller.signal,
        timeoutMs,
        headers,
        input,
        contextValues,
      );

      iterator = response.message[Symbol.asyncIterator]();

      if (this.isEnded()) return;

      // A supplied Transport can run code while reading response metadata.
      if (onHeader != null) {
        const header = response.header;

        if (this.isEnded()) return;
        onHeader(header);
      }

      let count = 0;
      let result: Result | undefined;

      for (;;) {
        if (this.isEnded()) return;

        const next = await iterator.next();

        if (this.isEnded()) return;

        if (next.done) {
          iteratorDone = true;
          break;
        }

        if (this.isEnded()) return;

        const value = next.value;

        if (this.configuration.method.methodKind === "client_streaming") {
          count++;

          if (count === 1) result = value as unknown as Result;
        } else {
          await this.deliver(value as unknown as Incoming);
        }
      }

      if (this.isEnded()) return;

      this.nativeComplete = true;

      if (this.configuration.method.methodKind === "client_streaming" && count === 0)
        throw new ConnectError("protocol error: missing response message", Code.Unimplemented);

      if (this.configuration.method.methodKind === "client_streaming" && count > 1)
        throw new ConnectError(
          "protocol error: received extra messages for client streaming method",
          Code.Unimplemented,
        );

      if (onTrailer != null) {
        const trailer = response.trailer;

        if (this.isEnded()) return;
        onTrailer(trailer);
      }

      this.end(undefined, result as Result);
    } catch (cause) {
      this.end({ cause });
    } finally {
      let cleaned = true;

      try {
        this.stopSource?.();
        this.stopSource = undefined;
      } catch (cause) {
        cleaned = false;
        this.context.reportCleanupFailure(cause);
      }

      try {
        if (iterator && !iteratorDone) await iterator.return?.();
      } catch (cause) {
        cleaned = false;
        this.context.reportCleanupFailure(cause);
      }

      if (cleaned) {
        this.runDone = true;
        this.maybeRelease();
      }
    }
  }

  private end(failure?: { readonly cause: unknown }, result?: Result): void {
    if (this.phase === "ended") return;

    this.phase = "ended";
    this.opening = undefined;
    this.failure = failure;

    if (failure) {
      if (!this.nativeComplete && !this.controller.signal.aborted)
        this.controller.abort(failure.cause);

      this.receiveDemand?.reject(failure.cause);
      this.outcome.reject(failure.cause);
    } else {
      this.receiveDemand?.resolve({ done: true, value: undefined });
      this.outcome.resolve({ result: result as Result });
    }

    this.receiveDemand = undefined;
    this.stopInput(failure ? failure.cause : new TypeError("The native RPC ended"));
    this.notify();
  }

  private notify(): void {
    const previous = this.changed;

    this.changed = deferred<void>();
    previous.resolve();
  }

  private isEnded(): boolean {
    return this.phase === "ended";
  }

  private maybeRelease(): void {
    if (this.runDone && this.writerDone && this.records.size === 0) this.release.resolve();
  }
}

function deferred<Value>(): Deferred<Value> {
  let resolve!: (value: Value) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<Value>((fulfill, fail) => {
    resolve = fulfill;
    reject = fail;
  });

  void promise.catch(() => undefined);

  return { promise, resolve, reject };
}
