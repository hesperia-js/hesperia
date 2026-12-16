import type {
  DescMethodBiDiStreaming,
  DescMethodClientStreaming,
  MessageShape,
} from "@bufbuild/protobuf";
import type { Transport } from "@connectrpc/connect";
import type { ChannelDeclaration } from "hesperia";
import { createRegisteredChannel } from "hesperia/runtime";
import { createConnectChannelCall } from "./native-channel-call.ts";
import type { GrpcNativeCallOptions } from "./types.ts";

/** Configuration captured by one Connect-backed native channel declaration. */
export interface NativeGrpcChannelOptions<Opening> {
  /** Configured Connect transport shared by calls to this declaration. */
  readonly transport: Transport;
  /**
   * Resolve the logical identity without including credentials.
   * @param opening - The captured opening value.
   * @returns A nonempty key for the representation and security context.
   */
  readonly key: (opening: Opening) => string;
  /**
   * Resolve Connect call options once for an underlying operation.
   * @param opening - The captured opening value.
   * @param context - The shared operation's lifetime, not an individual send.
   * @returns Native options, or undefined to use transport defaults.
   */
  readonly nativeOptions?: (
    opening: Opening,
    context: { readonly abortSignal: AbortSignal },
  ) => GrpcNativeCallOptions | undefined;
  /** Positive finite per-send timeout override, independent of the RPC timeout. */
  readonly sendTimeoutMs?: number;
  /** Positive safe accepted-send count override for the shared channel. */
  readonly maxPendingSends?: number;
}

/**
 * Declare a native client-streaming channel without invoking the transport.
 *
 * A send can fulfill when Connect consumes the independently prepared message
 * from its input iterator, before serialization or native write. Await the
 * channel for the RPC terminal outcome; send fulfillment is not a remote acknowledgment.
 * @param method - Generated client-streaming method descriptor.
 * @param options - Transport, logical key, and call and send policies.
 * @returns A channel with no incoming values and one terminal response.
 * @throws {TypeError} If the method or static options are invalid.
 */
export function nativeGrpcChannel<M extends DescMethodClientStreaming, Opening = void>(
  method: M,
  options: NativeGrpcChannelOptions<Opening>,
): ChannelDeclaration<Opening, never, MessageShape<M["input"]>, MessageShape<M["output"]>>;

/**
 * Declare a native bidirectional channel without invoking the transport.
 *
 * A send can fulfill when Connect consumes the independently prepared message
 * from its input iterator, before serialization or native write. Await the
 * channel for the RPC terminal outcome; send fulfillment is not a remote acknowledgment.
 * @param method - Generated bidirectional method descriptor.
 * @param options - Transport, logical key, and call and send policies.
 * @returns A channel whose terminal success result is void.
 * @throws {TypeError} If the method or static options are invalid.
 */
export function nativeGrpcChannel<M extends DescMethodBiDiStreaming, Opening = void>(
  method: M,
  options: NativeGrpcChannelOptions<Opening>,
): ChannelDeclaration<Opening, MessageShape<M["output"]>, MessageShape<M["input"]>, void>;

export function nativeGrpcChannel<
  M extends DescMethodClientStreaming | DescMethodBiDiStreaming,
  Opening,
>(
  method: M,
  options: NativeGrpcChannelOptions<Opening>,
):
  | ChannelDeclaration<Opening, never, MessageShape<M["input"]>, MessageShape<M["output"]>>
  | ChannelDeclaration<Opening, MessageShape<M["output"]>, MessageShape<M["input"]>, void> {
  if (
    !method ||
    !["client_streaming", "bidi_streaming"].includes(method.methodKind) ||
    !method.input ||
    !method.output ||
    !method.name ||
    !method.parent?.typeName
  ) {
    throw new TypeError("Expected a generated client-streaming or bidi method descriptor");
  }

  const { transport, key, nativeOptions, sendTimeoutMs, maxPendingSends } = captureOptions(options);

  if (!transport || typeof transport.stream !== "function" || typeof key !== "function")
    throw new TypeError("A native channel requires a Connect transport and key function");

  if (nativeOptions !== undefined && typeof nativeOptions !== "function")
    throw new TypeError("nativeOptions must be a function");

  if (sendTimeoutMs !== undefined && (!Number.isFinite(sendTimeoutMs) || sendTimeoutMs <= 0))
    throw new TypeError("sendTimeoutMs must be finite and positive");

  if (
    maxPendingSends !== undefined &&
    (!Number.isSafeInteger(maxPendingSends) || maxPendingSends <= 0)
  )
    throw new TypeError("maxPendingSends must be a positive safe integer");

  function register<Incoming, Result>(): ChannelDeclaration<
    Opening,
    Incoming,
    MessageShape<M["input"]>,
    Result
  > {
    return createRegisteredChannel<Opening, Incoming, MessageShape<M["input"]>, Result>({
      name: `${method.parent.typeName}.${method.name}`,
      key,
      sendTimeoutMs,
      maxPendingSends,
      createCall: (opening, context) =>
        createConnectChannelCall<Opening, Incoming, MessageShape<M["input"]>, Result>(
          { method, transport, nativeOptions },
          opening,
          context,
        ),
    });
  }

  return method.methodKind === "client_streaming"
    ? register<never, MessageShape<M["output"]>>()
    : register<MessageShape<M["output"]>, void>();
}

function captureOptions<Opening>(
  options: NativeGrpcChannelOptions<Opening>,
): NativeGrpcChannelOptions<Opening> {
  if (!options || typeof options !== "object" || Array.isArray(options))
    throw new TypeError("Native channel options require own data fields");

  const allowed = new Set([
    "transport",
    "key",
    "nativeOptions",
    "sendTimeoutMs",
    "maxPendingSends",
  ]);
  const captured: Record<string, unknown> = Object.create(null);

  for (const key of Reflect.ownKeys(options)) {
    const descriptor = Object.getOwnPropertyDescriptor(options, key);

    if (typeof key !== "string" || !allowed.has(key) || !descriptor || !("value" in descriptor))
      throw new TypeError("Unsupported native channel option or accessor");

    Object.defineProperty(captured, key, { value: descriptor.value, enumerable: true });
  }

  return captured as unknown as NativeGrpcChannelOptions<Opening>;
}
