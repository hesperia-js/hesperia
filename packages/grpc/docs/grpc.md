# gRPC adapters

Use `@hesperia/grpc` to declare Aeolia operations over generated Protobuf service descriptors. The package supports unary queries, unary mutations, and server-streaming operations. A caller supplies a Connect `Transport`; Aeolia owns operation identity and state. To expose the graph to Hesperia components, bind it separately with the existing `withAeolia` function.

The package does not supply a browser transport or an SSR execution path. Component and browser integrations must provide a transport compatible with their execution environment. Qualifying and configuring that transport is the caller's responsibility.

The root export accepts a Connect `Transport`. The `./native` export supplies Connect-Node's native gRPC transport and the `nativeGrpcChannel` declaration factory for Node.js. These entries have separate import paths so the root module does not load Node HTTP/2 code.

## Choose a transport

Pass a transport to each operation definition:

```ts
import { grpcQuery } from "@hesperia/grpc";
import type { Transport } from "@connectrpc/connect";
import { AccountService } from "./gen/account/v1/account_pb.js";

declare const transport: Transport;

const lookup = grpcQuery({
  transport,
  method: AccountService.method.getAccount,
  name: "accounts.lookup",
  key: (request) => `account:${request.accountId ?? ""}`,
});
```

`Transport` is the protocol boundary from `@connectrpc/connect`. The root export does not create one or choose a protocol. The `@hesperia/grpc/native` subpath re-exports `createGrpcTransport` and `GrpcTransportOptions` from `@connectrpc/connect-node`:

```ts
import { createGrpcTransport } from "@hesperia/grpc/native";

const transport = createGrpcTransport({ baseUrl: "https://api.example.com" });
```

The native subpath uses Node's HTTP/2 API. Keep that import in Node code. This package does not provide a browser transport or claim that a caller-supplied transport supports every gRPC method kind.

Applications must provide `@connectrpc/connect` and `@bufbuild/protobuf`. Node applications using `./native` must also provide `@connectrpc/connect-node`. The package does not install a code generator, Buf CLI, or browser transport.

## Declare operations

`grpcQuery` accepts a unary descriptor and returns an Aeolia `QueryDefinition`. `grpcMutation` accepts a unary descriptor and returns a `MutationDefinition`. `grpcStream` accepts a server-streaming descriptor and returns a `StreamDefinition`.

Each descriptor contains the Connect `transport` and generated `method`. Query and stream descriptors also require a `name` and nonempty `key`. Mutation descriptors require a `name` and an explicit `affects` array. Supply `affects: []` when the mutation has no declared query effects.

The input and output types follow the generated Protobuf descriptors. Unary inputs use `MessageInitShape<Input>`, and results use `MessageShape<Output>`. A unary call returns the response message directly. A server-streaming operation yields each response message directly. The adapter adds no response envelope.

The builders validate method kind before declaring the operation. A query or mutation requires a unary method. A stream requires a server-streaming method. A mismatch throws `TypeError` synchronously, including when JavaScript bypasses TypeScript checks. Client-streaming and bidirectional descriptors are not accepted by these builders.

Choose query or mutation from the operation's application behavior. The adapter does not infer that choice from the RPC name or Protobuf idempotency metadata. An `IDEMPOTENT` method may still change state. A `NO_SIDE_EFFECTS` annotation describes the method, but the caller still chooses which Aeolia definition to declare.

Aeolia applies the existing query freshness and mutation effect rules. A successful mutation applies its declared effects. A failed native call does not prove that the server rolled back work. Aeolia handles the local mutation failure and skips its successful-settlement effects.

## Compose the Aeolia graph

Create definitions, place them in an Aeolia contract, then bind the graph to component owners through Hesperia's existing entry point. This example uses a public generated service descriptor and a caller-supplied transport compatible with the execution environment:

```ts
import { createGraph, defineContract } from "aeolia";
import { grpcQuery } from "@hesperia/grpc";
import type { Transport } from "@connectrpc/connect";
import { withAeolia } from "hesperia/aeolia";
import { AccountService } from "./gen/account/v1/account_pb.js";

declare const transport: Transport;

const getAccount = grpcQuery({
  transport,
  method: AccountService.method.getAccount,
  name: "accounts.get",
  key: (request) => `account:${request.accountId ?? ""}`,
});

const contract = defineContract({
  namespace: "app.accounts",
  operations: { getAccount },
});

const graph = createGraph({ contract });
export const accounts = withAeolia(graph, contract);
```

Pass the same contract used to create the graph. Hesperia binds the existing Aeolia handles to each component owner. Queries, mutations, and streams keep their standard Hesperia and Aeolia behavior; this package adds no graph factory or projection registry.

Creating a definition does not perform network I/O. Aeolia controls query fetches, mutation dispatch, and stream opening through its existing operation lifecycle. A mutation runs for each explicit invocation. An incoming stream remains a server-streaming operation projected through Hesperia's existing feed.

## Preserve operation identity and security context

Aeolia shares query and stream state by key within a graph. The inputs and native options used for a key must represent the same logical data and security context. Include each nonsecret value that changes the response representation in the query or stream key, or use a separate graph and transport for the other context.

Do not put credentials in a key. Supply authorization metadata through the transport or a per-call `nativeOptions` resolver. Do not change credentials or representation options behind an existing key and expect Aeolia to distinguish the results. This package adds no credential registry or context cache.

The resolver receives the original Aeolia context. Query callbacks receive `FetchOptions`, which includes `abortSignal`, `graph`, and `key`. Mutation callbacks receive `CallContext`, which includes `abortSignal` and `graph`. Stream-opening callbacks receive `OpenOptions`, which extends the query context with `reportGap`. `graph` is an opaque graph identity, not a `Graph` instance or an authorization principal.

Use a transport, contract, and graph for a stable security context. If the security context changes, use the application's existing graph replacement or reset lifecycle. Do not rely on this adapter to isolate different credentials that share the same graph and key.

## Resolve native call options

Each descriptor may include `nativeOptions(input, context)`. The resolver runs synchronously once immediately before an actual native call. It does not run when the definition is created or when an unused member is acquired.

The resolver may return Connect `CallOptions` except for `signal`. It can set `headers`, `timeoutMs`, `contextValues`, `onHeader`, and `onTrailer`. The adapter forwards `headers`, `timeoutMs`, and `contextValues` to the native RPC and invokes the metadata callbacks at the phases described below. It always supplies its owned signal to the RPC; it does not pass the full `CallOptions` object through to `Transport` unchanged.

Connect's `timeoutMs` applies to the native RPC. `undefined` uses the transport default. A value less than or equal to zero disables that default. A positive value sets the RPC timeout. This package adds no timeout default or second deadline.

The resolver context is the Aeolia context for that operation. Do not use it as a place to store call-global credentials or mutable identity. Close over credentials that belong to the stable transport context, and keep representation identity in the key.

## Observe headers, trailers, and errors

For a unary call, Connect resolves after it reads and validates the native response. The adapter calls `onHeader`, then `onTrailer`, then returns `response.message`. If `onHeader` throws, `onTrailer` does not run. If `onTrailer` throws, that error rejects the operation even though the RPC has already completed.

For a server stream, the adapter calls `onHeader` before yielding messages. It calls `onTrailer` only after normal response exhaustion and successful terminal validation. A late native failure propagates after any messages already yielded, and `onTrailer` is skipped. The adapter records native completion before calling `onTrailer`, so a callback exception after completion does not cancel a completed RPC.

The adapter does not wrap errors. Connect `ConnectError` instances retain their code and details and expose response metadata through `metadata`. Errors from the resolver, transport, or callbacks propagate unchanged. A callback error can occur after the server has completed a mutation; it does not prove remote rollback.

## Cancel a server stream

`grpcStream` uses the parent operation's abort signal through a linked child signal. The adapter returns an `AsyncIterableIterator` that can stop an outstanding native read when the consumer calls `return()` or `throw()`.

The adapter aborts the child signal synchronously before it waits for iterator delegation. This lets early return cancel a pending read without waiting for another `next()` call. Returning before the first `next()` does not start the native RPC. The adapter observes an already-aborted parent and removes the parent listener exactly once on normal end, failure, early return, or throw.

If the transport supplies a response after cancellation, the adapter skips the metadata callbacks and does not request a message. It awaits the response iterator's `return()` when available. The pending read rejects with the original cancellation reason. If Connect rejects the open or read itself, the adapter propagates that error unchanged.

Native cancellation is best effort. Local iterator cleanup does not prove successful server completion. Normal stream completion removes the abort listener without reporting local cancellation. Trailer callback failure after normal completion propagates without aborting the finished RPC.

The adapter does not reconnect, replay, or synthesize a data gap on ordinary completion or transport failure. Aeolia and Hesperia retain their existing stream demand, retention, and feed projection behavior. Reading a feed does not control native transport capacity.

## Declare a native channel

`nativeGrpcChannel` accepts generated client-streaming and bidirectional descriptors and a Connect `Transport`. Construction creates one frozen `incoming` declaration. It does not run the key or `nativeOptions` callbacks, encode messages, or open an RPC.

Place the declaration in the same contract used to create the graph. The raw `incoming` definition rejects direct opening because an authored carrier cannot acquire an operation. This example declares a client-streaming upload:

```ts
import { createGrpcTransport, nativeGrpcChannel } from "@hesperia/grpc/native";
import { UploadService } from "./gen/upload/v1/upload_pb.js";

type Opening = { tenantId: string; authScopeId: string; token: string };

const transport = createGrpcTransport({ baseUrl: "https://api.example.com" });

export const upload = nativeGrpcChannel(UploadService.method.upload, {
  transport,
  key: (opening: Opening) => `${opening.tenantId}:${opening.authScopeId}`,
  nativeOptions: (opening) => ({
    headers: { authorization: `Bearer ${opening.token}` },
    timeoutMs: 30_000,
  }),
  sendTimeoutMs: 5_000,
  maxPendingSends: 64,
});
```

In this example, `authScopeId` is a stable, nonsecret identifier. The token stays in the call header.

Pass the genuine generated method descriptor as the first argument. The method must be client-streaming or bidirectional. Its input and output schemas determine the channel's message types. A client-streaming declaration has `never` as its application incoming type and the generated response as its terminal result. A bidirectional declaration uses the generated response as its incoming type and `void` as its terminal result. Sends use complete generated message values.

The `./native` subpath re-exports Connect-Node's `createGrpcTransport` and `GrpcTransportOptions`. It is Node-only and requires the matching `@connectrpc/connect-node` peer. The channel uses the supplied Connect `Transport`; callers can use another compatible transport through the same declaration. Hesperia remains an optional peer for users of the generic root entry and is required for native channel declarations.

## Declare a browser channel

`@hesperia/grpc/browser` exports `browserGrpcChannel` and the `BrowserGrpcChannelOptions` type. It uses the same registered Channel implementation as `nativeGrpcChannel` without importing Connect-Node. Pass the generated client-streaming or bidirectional method and the Connect transport your app uses.

```ts
import { browserGrpcChannel } from "@hesperia/grpc/browser";
import type { Transport } from "@connectrpc/connect";
import { UploadService } from "./gen/upload_pb.js";

declare const transport: Transport;
const upload = browserGrpcChannel(UploadService.method.upload, {
  transport,
  key: () => "upload",
});
```

Check that your browser transport and server support the streaming method you use. The Connect `Transport` type covers transports with different capabilities. Your app configures and owns the connection. Channel send, finish, terminal outcome and cleanup follow the same rules described below.

### Select the gRPC browser build

For browser compilation, opt in to the pinned Protobuf ESM compatibility
transforms in the application configuration:

```ts
import { grpcBrowser } from "@hesperia/grpc/browser-build";
import { defineConfig } from "@hesperia/tooling";

export default defineConfig({
  target: { version: 1, runtime: "bun", profile: "hono" },
  plugins: [grpcBrowser()],
});
```

Include the selection in the application's existing configuration. The app,
generated service modules (including `codegenv2` and `wkt` imports), gRPC
adapter, and Connect must resolve the same `@bufbuild/protobuf` installation.
The app and adapter must also share `@connectrpc/connect`. The selection
checks the installed versions and the original bytes of the three transformed
Protobuf ESM files. An unrecognized version, changed source, or split peer
installation is refused. The normal browser compiler checks still apply to
the resulting sources and to the application's transport and generated code.

This selection applies only to browser compilation. It leaves native, server,
and ordinary package imports unchanged. It retains Protobuf's BigInt and
DataView capability checks and string fallback. In the selected browser
sources, the host-only `BUF_BIGINT_DISABLE` environment probe is omitted,
including when a browser supplies a simulated `process.env`. The selection
does not supply a transport or add support for streaming methods to one.

## Acquire and use a native channel

For a caller outside a component, use `bindChannel` with an explicit application, security scope, and lifetime:

```ts
import { create } from "@bufbuild/protobuf";
import { createGraph, defineContract } from "aeolia";
import { createDataApplication } from "hesperia";
import { bindChannel } from "hesperia/aeolia";
import { UploadService } from "./gen/upload/v1/upload_pb.js";
import { upload } from "./upload.js";

const contract = defineContract({
  namespace: "app.uploads",
  operations: { upload },
});
const graph = createGraph({ contract });
const application = createDataApplication();
const lifetime = new AbortController();
const channel = bindChannel(
  graph,
  contract,
  upload,
  { uploadId: "report" },
  {
    application,
    security: { kind: "none" },
    lifetime: lifetime.signal,
  },
);

try {
  await channel.send(create(UploadService.method.upload.input, {/* message fields */}));
  await channel.finish();

  const response = await channel;
} finally {
  channel.close();
  lifetime.abort();
  graph.dispose();
}
```

The application is a genuine singleton from `createDataApplication`. Use `security: { kind: "none" }` only for an explicitly unpartitioned scope; otherwise pass the application's genuine security partition. Callers share an operation only when their actual graph, application, security partition, incoming definition, original member, and logical key match. Separate caller lifetimes may share that scope. Closing a view releases its local projections and unfinished sends; compatible sibling views stay live. Aborting the last eligible scope lifetime cancels the shared operation. Security changes must revoke every affected root and standalone lifetime through the application's environment lifecycle.

For a component owner, create `withAeolia(graph, contract)` as for other operations. Calling its channel member with the opening input prepares a fixed `ChannelView`; source attachment waits for owner commit. Incoming reads use the owner-bound accessors, and `project` creates an independent owner-bound projection. Standalone views expose Aeolia readables and projections. Send, finish, and standalone acquisition are component-body effects and throw there. Awaiting a prepared channel before commit also throws; use event or task work after commit.

Every `send` returns a separate cancellable promise with its own `id` and `signal`. The adapter prepares an independent message, and the send can fulfill when Connect consumes it from the outgoing input iterator. Connect may serialize or write the message later. This local boundary does not acknowledge server receipt or processing. Either fulfillment or rejection ends the adapter's access to the send payload. Cancellation and timeout affect an unfinished send; they do not change a settled result. Cleanup may remain charged against the shared allowance. `waitForCapacity` observes possible capacity without reserving a slot, borrowing a payload, or keeping incoming activity alive. Recheck by submitting the send after it resolves.

`finish()` closes outgoing admission for all views of the operation and preserves already accepted sends. Its promise reports the local writable finish boundary. Await the channel itself for the RPC terminal result: a client-streaming response message or a bidirectional `void` result. This await adds no incoming demand. The RPC terminal outcome, local input finish, and adapter cleanup have separate lifetimes.

Each view remains fixed to the operation it acquired. After logical retirement, a fresh explicit acquisition can start a successor with the same key while old cleanup remains retained. Old views keep their own sealed incoming facets and terminal result; they cannot send into or retarget to the successor. Acquisition during a synchronous retirement transition throws `TypeError`. It performs no implicit wait, retry, reconnect, or replay.

## Configure a native channel

`NativeGrpcChannelOptions` accepts `transport`, `key`, `nativeOptions`, `sendTimeoutMs`, and `maxPendingSends`. `key(opening)` runs once per acquisition and returns a nonempty logical key. Include the representation and security context in that identity, but keep credentials out of keys.

Options must use own data properties. Accessors, symbols, and unknown fields throw `TypeError`. `transport` must provide `stream`, and `key` must be a function. `sendTimeoutMs` must be finite and positive. `maxPendingSends` must be a positive safe integer.

The channel's `nativeOptions(opening, { abortSignal })` callback runs synchronously once for each underlying operation. Its context contains the operation's signal, not an Aeolia `CallContext`. It may return `GrpcNativeCallOptions`, which is Connect `CallOptions` without `signal`. The adapter owns cancellation and supplies the operation signal to `Transport.stream`.

The callback may set `headers`, `timeoutMs`, `contextValues`, `onHeader`, and `onTrailer`. The adapter passes `headers`, `timeoutMs`, and `contextValues` to `Transport.stream`. It calls `onHeader` after the response arrives and before reading response messages. It calls `onTrailer` after normal message exhaustion and client-streaming response-count validation. A callback exception rejects the channel operation. `timeoutMs` uses the transport's timeout behavior: an omitted value uses the transport default, and a value less than or equal to zero disables that default.

The finite-operation `GrpcNativeOptionsResolver` has a different context: its query, mutation, or stream callback receives Aeolia's context. A channel resolver receives only the opening value and operation signal. It does not receive or manufacture a graph context.

Configure connection options on the transport. For Connect-Node, `baseUrl` selects the endpoint, `nodeOptions` configures Node TLS, and `readMaxBytes` and `writeMaxBytes` configure separate message limits. The transport owns its connection and credential configuration. The channel does not snapshot TLS credentials at declaration time.

This API changes the previous channel-specific options. `authority` moves to transport configuration, and `tls` moves to Connect-Node's `nodeOptions`. `prepareMetadata` is replaced by a synchronous resolver that returns Connect call options. Connect headers do not promise the old ordered string and byte pair representation. Use Connect's supported representation for binary metadata. The old asynchronous metadata resolver is not accepted; an interceptor can perform asynchronous authentication, but its timing and cancellation behavior need qualification with the selected transport.

The old `rpcTimeoutMs` becomes `nativeOptions(...).timeoutMs`. Connect applies that timeout in its transport. The old deadline began before asynchronous metadata preparation, so the timing behavior is not identical. The per-send deadline remains independent and covers send setup and backpressure. It does not reset when the transport accepts the message.

The channel no longer has a `maxMessageBytes` option. Configure the transport's read and write limits instead. Those limits are separate, have transport-specific defaults, and do not provide the old per-message validation semantics. The channel's accepted-send and retained-message budgets remain owned by Hesperia's existing Channel layer. A transport's message limit does not establish aggregate memory boundedness.

## Channel results and errors

Connect's `Transport.stream` handles protocol framing and exposes Connect response messages, headers, trailers, and errors. The adapter does not parse raw gRPC frames, decode `google.rpc.Status`, or map HTTP statuses to fallback codes. Connect errors and resolver or callback exceptions propagate through the channel operation. A serialization, transport, or server failure after a send fulfills remains an RPC terminal failure; it does not change the settled send.

A client-streaming call must return exactly one response message. Its terminal result is that message. A bidirectional call yields each response message as incoming data and has a `void` terminal result. `send()` returns `TaskRun<void>` for local send completion. `finish()` returns `Promise<void>` for local input finish. Neither result acknowledges remote processing or durability.

Channel retirement, the Connect stream's terminal outcome, and operation cleanup have separate lifetimes. Cancellation fixes the local outcome and stops new work. The adapter's access to each send payload ends when that send settles, although cleanup can continue. Cleanup failures are reported separately and do not replace a fixed terminal result. The adapter does not reconnect, retry, replay, or synthesize an application acknowledgment.

The retained [ServiceAll fixture provenance](../proto/UPSTREAM.md) records the generated descriptor and the pinned regeneration inputs.
