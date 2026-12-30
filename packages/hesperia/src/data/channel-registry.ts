import { createStream, type OpenOptions, type StreamDefinition } from "aeolia";
import type { ChannelCarrier, ChannelDeclaration } from "./channel-types.ts";

/** A successful native outcome, independent from local cleanup. @internal */
export interface NativeGrpcSuccess<Result> {
  /** Method result; bidi methods return void. */
  readonly result: Result;
}

/** One write's outcomes, observable before it accesses the payload. @internal */
export interface NativeWriteWork {
  /** Local write completion; both outcomes follow the end of caller access. */
  readonly completion: Promise<void>;
  /** Fulfillment-only notice of actual controlled release. */
  readonly released: Promise<void>;
}

/** An inert owned native call, installed before start. @internal */
export interface NativeGrpcCall<Incoming, Message, Result> {
  /** The single ordered application receive sequence. */
  readonly incoming: AsyncIterable<Incoming>;
  /** Actual native outcome, independent from physical release. */
  readonly terminal: Promise<NativeGrpcSuccess<Result>>;
  /** Fulfillment-only notice covering all call and write ownership. */
  readonly released: Promise<void>;
  /**
   * Start effects once; cancellation before start permanently suppresses them.
   * @returns Nothing; setup failures reject terminal asynchronously.
   */
  start(): void;
  /**
   * Return an inert ticket before encoding, listeners, reservations or Node work.
   * @param message - Caller-owned message retained until the ticket releases it.
   * @param signal - Individual accepted-send lifetime, separate from the RPC signal.
   * @param deadline - The original send deadline in performance-clock milliseconds.
   * @returns Local completion and actual release promises, available before payload access.
   * @throws TypeError synchronously when input is closed or the bounded pipeline is full.
   */
  write(message: Message, signal: AbortSignal, deadline: number): NativeWriteWork;
  /**
   * Close admission and finish accepted input once.
   * @returns The shared local writable-finish promise; native success remains separate.
   */
  finish(): Promise<void>;
  /**
   * Cancel only this native operation.
   * @param reason - Local cancellation cause; no remote rollback is inferred.
   * @returns Nothing; terminal and release settle through their existing promises.
   */
  cancel(reason?: unknown): void;
}

/** Captured declaration inputs from a genuine optional native factory. @internal */
export interface NativeChannelRecipe<Opening, Incoming, Message, Result> {
  /** Diagnostic definition name; it is not the operation key. */
  readonly name: string;
  /**
   * Authored logical key, evaluated later by the authorized core operation.
   * @param opening - Captured opening value for the logical operation.
   * @returns Its nonempty logical key, without credentials.
   */
  readonly key: (opening: Opening) => string;
  /** Declaration send timeout override, in finite positive milliseconds. */
  readonly sendTimeoutMs?: number;
  /** Declaration accepted-send bound, a positive safe integer. */
  readonly maxPendingSends?: number;
  /**
   * Construct an inert call after the core reserves an actual operation.
   * @param opening - Captured value whose logical operation has been reserved.
   * @param context - Core-owned source lifetime and cleanup failure reporter.
   * @returns A fully observable native call before any setup effects.
   */
  readonly createCall: (
    opening: Opening,
    context: {
      /** Pooled operation lifetime, never an individual sender's signal. */
      readonly abortSignal: AbortSignal;
      /**
       * Nonthrowing operation-local failure reporter; it releases no hold.
       * @param cause - Failure encountered while retiring actual owned work.
       * @returns Nothing; reporting does not change an already fixed native outcome.
       */
      readonly reportCleanupFailure: (cause: unknown) => void;
    },
  ) => NativeGrpcCall<Incoming, Message, Result>;
}

/** Exact registered definition and captured native recipe. @internal */
export interface RegisteredChannel<Opening, Incoming, Message, Result> {
  /** Genuine one-leaf declaration produced by the trusted constructor. */
  readonly declaration: ChannelDeclaration<Opening, Incoming, Message, Result>;
  /** Immutable snapshot of the inert constructor inputs. */
  readonly recipe: NativeChannelRecipe<Opening, Incoming, Message, Result>;
}

const channels = new WeakMap<object, RegisteredChannel<any, any, any, any>>();
const carriers = new WeakMap<object, IssuedCarrier>();

interface IssuedCarrier {
  readonly incoming: object;
  readonly key: string;
  readonly assertCurrent: () => void;
  readonly open: (options: OpenOptions) => AsyncIterable<unknown>;
}

/**
 * Issue the exact carrier reserved by one core operation, without opening it.
 * @param registration - Genuine registry entry selected by the actual contract path.
 * @param opening - Captured authored input; it is never an implicit outgoing message.
 * @param operation - The fixed operation's private identity.
 * @param source - Its captured key, authority fence and dormant receive bridge.
 * @returns The only carrier accepted by this definition for that operation.
 * @internal
 */
export function issueChannelCarrier<Opening, Incoming>(
  registration: RegisteredChannel<Opening, Incoming, any, any>,
  opening: Opening,
  operation: object,
  source: {
    readonly key: string;
    readonly assertCurrent: () => void;
    readonly open: (options: OpenOptions) => AsyncIterable<Incoming>;
  },
): ChannelCarrier<Opening> {
  if (channels.get(registration.declaration.incoming) !== registration)
    throw new TypeError("A channel carrier requires genuine core registration");

  source.assertCurrent();

  const carrier = Object.freeze({ opening, operation });

  carriers.set(carrier, { incoming: registration.declaration.incoming, ...source });

  return carrier;
}

/** Revoke only this exact operation's carrier after logical retirement. @internal */
export function revokeChannelCarrier(carrier: ChannelCarrier<unknown>): void {
  carriers.delete(carrier);
}

function issuedCarrier(value: unknown, incoming: object): IssuedCarrier {
  const record = value !== null && typeof value === "object" ? carriers.get(value) : undefined;

  if (!record || record.incoming !== incoming)
    throw new TypeError("A channel incoming stream requires an issued core operation");

  record.assertCurrent();

  return record;
}
const recipeFields = new Set(["name", "key", "sendTimeoutMs", "maxPendingSends", "createCall"]);

/**
 * Construct and register an inert leaf for the genuine native factory.
 * @param input - Own data fields containing validated factory callbacks.
 * @returns One frozen own-data incoming leaf with private definition provenance.
 * @throws TypeError for malformed fields; callbacks are never invoked here.
 * @internal
 */
export function createRegisteredChannel<Opening, Incoming, Message, Result>(
  input: NativeChannelRecipe<Opening, Incoming, Message, Result>,
): ChannelDeclaration<Opening, Incoming, Message, Result> {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("A channel recipe must contain own data fields");
  }

  const captured: Record<string, unknown> = Object.create(null);

  for (const field of Reflect.ownKeys(input)) {
    const descriptor = Object.getOwnPropertyDescriptor(input, field);

    if (
      typeof field !== "string" ||
      !recipeFields.has(field) ||
      !descriptor ||
      !("value" in descriptor)
    ) {
      throw new TypeError("A channel recipe must contain only supported own data fields");
    }

    Object.defineProperty(captured, field, { value: descriptor.value, enumerable: true });
  }

  if (
    typeof captured.name !== "string" ||
    !captured.name ||
    typeof captured.key !== "function" ||
    typeof captured.createCall !== "function"
  ) {
    throw new TypeError("A channel recipe requires a name, key and native call constructor");
  }

  if (
    captured.sendTimeoutMs !== undefined &&
    (typeof captured.sendTimeoutMs !== "number" ||
      !Number.isFinite(captured.sendTimeoutMs) ||
      captured.sendTimeoutMs <= 0)
  ) {
    throw new TypeError("sendTimeoutMs must be finite and positive");
  }

  if (
    captured.maxPendingSends !== undefined &&
    (typeof captured.maxPendingSends !== "number" ||
      !Number.isSafeInteger(captured.maxPendingSends) ||
      captured.maxPendingSends <= 0)
  ) {
    throw new TypeError("maxPendingSends must be a positive safe integer");
  }

  const recipe = Object.freeze(captured) as unknown as NativeChannelRecipe<
    Opening,
    Incoming,
    Message,
    Result
  >;
  const incoming: StreamDefinition<ChannelCarrier<Opening>, Incoming, string> = createStream<
    ChannelCarrier<Opening>,
    Incoming,
    string
  >({
    name: recipe.name,
    key: (carrier): string => issuedCarrier(carrier, incoming).key,
    open: (carrier, options) => {
      const record = issuedCarrier(carrier, incoming);
      const source = record.open(options) as AsyncIterable<Incoming>;

      record.assertCurrent();

      return source;
    },
  });
  const declaration = Object.freeze(
    Object.defineProperty(Object.create(null), "incoming", {
      value: incoming,
      enumerable: true,
    }),
  ) as ChannelDeclaration<Opening, Incoming, Message, Result>;

  channels.set(incoming, Object.freeze({ declaration, recipe }));

  return declaration;
}

/**
 * Classify an own-data leaf by its exact incoming definition.
 * @param value - Contract member before ordinary stream/tree classification.
 * @returns Its existing core record, or undefined for an unregistered member.
 * @throws TypeError for an inherited or malformed registered wrapper.
 * @internal
 */
export function registeredChannel(
  value: unknown,
): RegisteredChannel<any, any, any, any> | undefined {
  if (value === null || typeof value !== "object") return undefined;

  const incoming = Object.getOwnPropertyDescriptor(value, "incoming");

  // A normal operation namespace can have an accessor called incoming.
  if (incoming && !("value" in incoming)) return undefined;

  if (!incoming) {
    let prototype = Object.getPrototypeOf(value);

    while (prototype !== null) {
      const inherited = Object.getOwnPropertyDescriptor(prototype, "incoming");

      if (
        inherited &&
        "value" in inherited &&
        isObject(inherited.value) &&
        channels.has(inherited.value)
      ) {
        throw new TypeError("A registered channel incoming member cannot be inherited");
      }

      prototype = Object.getPrototypeOf(prototype);
    }

    return undefined;
  }

  const record = isObject(incoming.value) ? channels.get(incoming.value) : undefined;

  if (!record) return undefined;

  if (Array.isArray(value) || Reflect.ownKeys(value).length !== 1) {
    throw new TypeError("A registered channel must contain exactly its own incoming member");
  }

  return record;
}

/** @internal Exclude a registered carrier from ordinary Stream acquisition. */
export function isChannelIncoming(value: object): boolean {
  return channels.has(value);
}

function isObject(value: unknown): value is object {
  return value !== null && (typeof value === "object" || typeof value === "function");
}
