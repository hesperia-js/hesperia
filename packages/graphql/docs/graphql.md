# GraphQL operations

`createGraphQLClient` builds public Aeolia query, mutation and stream definitions over
an adapter-owned Apollo Client. Supplying a link or declaring an operation does
not dispatch a request. Put those definitions in a contract, create a graph
with `createGraph({ contract })`, and adapt that same graph/contract pair with
`withAeolia` from `hesperia/aeolia`.

The factory infers both capabilities from its options. If you annotate a client,
the first type argument selects incremental progress and the second selects
the native cache. Both default to `false`. For example, `GraphQLClient<true>`
supports incremental progress and `GraphQLClient<false, true>` uses the native
cache with ordinary query results.

## Browser build

Applications can opt into the GraphQL browser build in `hesperia.config.ts`.
This example keeps the Bun/Hono target.

```ts
import { graphqlBrowser } from "@hesperia/graphql/browser-build";
import { defineConfig } from "@hesperia/tooling";

export default defineConfig({
  target: { version: 1, runtime: "bun", profile: "hono" },
  plugins: [graphqlBrowser()],
});
```

This build supports Apollo Client 4.3.5 and GraphQL 17.0.2. The application and
adapter must resolve the same installations. The build rejects unsupported or
modified dependency sources. The browser build omits the legacy global fallback,
Node tracing and Apollo DevTools. It reads the incremental cache writer options
inside the method body. Ordinary and server imports keep the original sources.

## Native transport and context

Pass the native Apollo link chain explicitly. A response-capture link runs ahead
of that chain to retain query extensions before Apollo transforms the result.
This factory does not modify an existing Apollo Client or infer its defaults,
authentication configuration or error policy.

Hesperia owns each ObservableQuery it creates for an incremental query. Apollo
exposes active queries to links through `operation.client.getObservableQueries()`.
A supplied link may forward requests, transform responses and write the supplied
cache. It must not refetch, reobserve, reset or stop a Hesperia-owned query.
The outer capture Link masks its private Symbol value before forwarding and
restores any caller value under that Symbol. A query fails if its actual
capture re-enters the outer Link. This detects capture reuse, not every form of
Link interference. The marker is private to the adapter but may be visible among
operation context keys; if the caller had no value under it, Apollo's merge-only
context setter can leave the key present with `undefined`.

The optional `context` supplies the factory's fixed native security and
representation scope. Include headers and other native options explicitly.
Keep response-relevant context stable while its graphs can reuse queries. When
authority changes, dispose/rebuild or reset the affected graph under its ordinary
source rules. Separate authority scopes need separately scoped graphs. Neither
Apollo's request deduplication nor its cache supplies Hesperia's query identity.

The query `key` must be nonempty and distinguish all response-relevant variables
within that context. Inputs with the same key share Aeolia value, errors,
requests, freshness and predictions. This adapter preserves ordinary borrowing:
keep reusable query variables stable while the graph can use them for refresh.

For queries, optional `nativeCache.fetchPolicy` selects the factory-wide Apollo
fetch policy. It accepts `cache-first`, `cache-only`, `network-only`, and
`no-cache`. Omission defaults to `no-cache`, including when `nativeCache` is
omitted; query definitions cannot override it. The factory creates its own
Apollo Client and disables Apollo query deduplication. Without `nativeCache`,
that client gets a private cache that is not a query-result owner. With
`nativeCache: { cache }`, it uses that exact caller-owned `InMemoryCache` for
native cache observations and query policy.

Finite-only clients accept all four policies. A complete `cache-first` or
`cache-only` hit returns a fresh result with `data` only; errors and extensions
are unavailable without response frames. A `cache-first` miss uses the link. A
`cache-only` miss raises a `GraphQLResultError` whose stable `name` is
`GraphQLCacheMissError`, without dispatching a request. `network-only` writes
network results to the supplied cache; `no-cache` does not.

Incremental clients require the effective query policy to be `no-cache`.
Creating one with `cache-first`, `cache-only`, or `network-only` throws a
`TypeError` before Apollo Client construction. A supplied cache still supports
separate Hesperia base-cache observations.

The graph's operation signal supplies the native HTTP fetch signal. A signal in
the configured native context cannot replace that operation authority.

## Query results and errors

The query definition returns `GraphQLResult<TData>`, with available `data`,
`errors` and `extensions`. Execution can produce partial data with field errors,
or `data: null`. The default query policy is Apollo's `all`, so those execution
results resolve as one ordinary query value. Request errors without an execution
data field reject. Transport, response decoding and cancellation failures remain
failures under the applicable native policy and graph lifecycle.

Set `queryErrorPolicy` on the factory or `errorPolicy` on a query declaration to
choose an explicit native policy. `none` rejects GraphQL errors; `all` preserves
them with the available data; `ignore` omits deliberately ignored errors. An
ignored-error policy does not turn a missing execution result into valid data.
The adapter does not reconstruct information discarded by the native transport.

When a rejection has a captured GraphQL envelope, an ordinary Error carries it
in the optional `result` property. Its native failure is retained as `cause`.
This does not introduce another Aeolia status. Failed refresh follows the
existing query behavior, including retention of a previously committed value.

## Incremental query progress

Incremental delivery is disabled unless the factory opts in with the selected
experimental profile:

```ts
const graphql = createGraphQLClient({
  link: new HttpLink({ uri: "/graphql" }),
  experimentalIncremental: { profile: "graphql17-v0.2" },
});
```

This profile uses Apollo Client 4.3.5's `GraphQL17Alpha9Handler` with the
GraphQL.js 17.0.2 `pending`/`incremental`/`completed` multipart format. The
exact Apollo Client 4.3.5 and GraphQL.js 17.0.2 pairing is an experimental
source target awaiting qualification; it is not a qualified compatibility
claim. The server must implement that format and the corresponding `@defer`
and `@stream` directives. The adapter sends the profile's Accept value only
for documents that select those directives. It does not fall back to another
incremental wire format. When an `experimentalIncremental` object is supplied,
a missing or unsupported profile throws a `TypeError` before the Apollo Client
is constructed. Incremental clients also require the effective query fetch
policy to be `no-cache`. Omitting the option keeps the existing finite query
path and does not add a progress type to the query.

For an opted-in query, the owner-bound Hesperia query view exposes `project()`.
It reports the latest Apollo result state. Accumulation and reduction policies
create independent projections over the same query execution. A prepared view
can be projected while its asynchronous input schema is validating. Its reducer
shows the declared initializer and its accumulator shows an empty array while
pending. Input rejection ends those projections without acquiring a native
query.

```tsx
const board = api.board({});
const progress = board.project();
const phase = progress.value()?.dataState ?? "pending";
```

`GraphQLProgress.dataState` comes from Apollo's public result observation. A
`streaming` value may contain `DeepPartial<TData>` because selected fields or
list items can still be missing. Apollo can also type a streaming emission as
`TData` before assembly completes, so the data shape alone does not mean the
response is complete. The adapter reports Apollo's result; it does not convert
wire patches into typed data.

The retained `ObservableQuery.reobserve()` promise supplies the returned data
and errors. Apollo Client 4.3.5 strips `dataState` and `loading` from that
promise result. After the same promise fulfills, Hesperia reads
`getCurrentResult()` from the same locally owned no-cache query. That public
observation supplies Apollo's actual final assembly state. Hesperia accepts a
successful result only when the observation is not loading, the same request's
Link completes without an error, and any observed `hasNext` is exactly `false`.
A response with no `hasNext` field is finite. Hesperia also rejects a second
entry into the same request capture. Downstream Link retries remain inside one
capture entry.

Apollo may retain `dataState: "streaming"` when its GraphQL 17 handler sees a
completed entry with errors. Hesperia reports terminal streaming only when the
same Link capture records an error-bearing `completed` entry, the Link completes
with explicit `hasNext: false`, and Apollo's non-loading final observation
remains streaming. Under `all`, the original promise must also expose
CombinedGraphQLErrors. Under `ignore`, the capture retains raw error evidence
while the returned envelope omits errors. The adapter preserves Apollo's final
state. It does not correlate completed IDs with pending IDs, so it does not
certify identifier consistency in the incremental wire protocol.

The Hesperia progress status becomes `complete` only after the result and
any bound output validation succeed. Under `none`, Apollo rejects GraphQL errors.
Apollo Client 4.3.5 uses `dataState: "empty"` for both `data: null` and
undefined data. Hesperia reports terminal empty progress only when the original
reobserve promise and the same query's final non-loading observation both contain
strict `data: null`, the observation state is `empty`, and the same captured
Link completes without an error. If any frame has `hasNext`, its latest value
must be exactly `false`. The adapter does not treat `dataState: "empty"`
alone as proof of null data.

The final progress value is `{ dataState: "empty", data: null }`. It retains
the response's `errors` and `extensions` under the selected native query
error policy. Missing or undefined data, a transport failure, or a truncated
stream does not produce terminal empty progress. Incremental cache hits and
cache-only misses are unavailable because incremental clients require no-cache.
If output validation rejects, the raw empty value remains available while
progress status is `failed`.

Progress metadata comes from the response frames. `errors` preserves the errors
captured from the top-level frame, incremental entries and completion entries
in frame order, subject to the selected native error policy. `extensions`
uses the latest actual top-level extension object. Nested incremental
extensions are not promoted or merged into it.

Aeolia can finish the request while Hesperia is still checking its result.
During that check, `view.project().status()` stays `streaming` if a report has
arrived. A schema rejection changes the projection to `failed`. Its `error()`
returns the validation failure and its `value()` keeps the last raw report.
A refresh starts a new execution even when the Store retains an equal value.

A local write can update `view.ready` without changing the outcome of the
previous request. Views in the same application and security context can
validate that request's result separately. If an application completed a raw
query before Hesperia could observe its result, a later projection can still
read the last progress report. Its status is `failed` with a
`query-unavailable` fault because the current Store may contain a later edit.
An explicit `view.revalidate()` starts a request the view can observe.

Cancellation detaches the progress observer promptly and forwards the query's
abort signal through the native context. Local cancellation does not establish
remote resolver completion or acknowledgement.

## Incoming subscriptions

Supply an Apollo subscription link and declare an ordinary keyed stream with
`graphql.subscription()`. For the experimental `graphql-transport-ws` profile,
use `graphql-ws@6.4.1` with Apollo Client 4.3.5 and GraphQL 17.0.2. Add
`graphql-ws` to the application that configures the socket:

```ts
import { GraphQLWsLink } from "@apollo/client/link/subscriptions";
import type { TypedDocumentNode } from "@apollo/client";
import { createGraphQLClient } from "@hesperia/graphql/client";
import { createGraph, defineContract } from "aeolia";
import { parse } from "graphql";
import { createClient } from "graphql-ws";
import { withAeolia } from "hesperia/aeolia";

const socket = createClient({ url: "wss://example.com/graphql" });
const graphql = createGraphQLClient({ link: new GraphQLWsLink(socket) });
const document = parse(`
  subscription Events($room: ID!) {
    event(room: $room) { message }
  }
`) as TypedDocumentNode<{ event: { message: string } }, { room: string }>;
const events = graphql.subscription({
  name: "events",
  document,
  key: ({ room }) => room,
});
const contract = defineContract({ namespace: "chat", operations: { events } });
const graph = createGraph({ contract });

export const api = withAeolia(graph, contract);

export async function disposeChat(): Promise<void> {
  graph.dispose();
  graphql.stop();

  await socket.dispose();
}
```

Declaring a subscription performs no native work. An owner-bound Feed activates
through the ordinary Hesperia component lifecycle. Inputs with the same key in
the same graph share one stream source and its native operation. Include all
response-relevant variables in the key and scope graphs to the factory's fixed
authority context, as for queries. Each Feed's projection has its own state;
removing one consumer does not dispose the caller's socket.

```tsx
import { api } from "../chat.ts";

export default function Messages() {
  const events = api.events({ room: "general" });

  return <p>{events.value()?.data?.event.message ?? "Waiting for an event"}</p>;
}
```

Each emitted value is a `GraphQLResult<TData>`. The subscription error policy
defaults to `none`; set `subscriptionErrorPolicy` on the factory or `errorPolicy`
on a declaration to change it. An execution-error `Next` event stays
nonterminal. Under `none`, its data is omitted while its available errors and
extensions remain. Under `all`, partial data and errors remain together. Under
`ignore`, execution errors are omitted; an error-only event without data is
suppressed. A later valid event can update the same Feed under all three
policies. An explicit `data: null` execution value remains distinct from absent
data, including when Apollo filters its public notification.

An errors-only raw `Next` without defined data also follows the native event
policy: `none` and `all` emit its available errors/extensions without a data
field, while `ignore` suppresses it. It remains nonterminal. The adapter does
not classify a `Next` as a finite request failure merely because data is absent.

A protocol `Error` or Link error fails the stream under every policy, including
`ignore`. A normal protocol `Complete` closes it. The adapter captures these
Link notifications per operation before Apollo transforms errors into value
notifications or completion. A supplied native link can also complete after
caller socket disposal; graphql-ws 6.4.1 does so without a server `Complete`
message. Feed status describes the ordinary stream lifecycle. A closed Feed
does not establish a successful remote terminal result or acknowledge server
cleanup.

Graph retirement aborts the open operation's signal and returns its iterator.
Iterator return and `graphql.stop()` unsubscribe the native operation and fence
later callbacks. Cancellation drops queued values; natural completion and
failure preserve earlier queued events in order. These local cleanup calls do
not await a server acknowledgement or dispose a shared socket. The caller owns
authentication, reconnect configuration and `socket.dispose()`. A factory does
not dispose a socket supplied through an Apollo link.

Subscription calls use `fetchPolicy: "no-cache"` and independent operation
dispatch. The optional `nativeCache` profile applies to queries; it does not
write subscription events into Apollo's cache. Incoming subscriptions use the
ordinary receive-only StreamDefinition/Feed API, including its existing latest,
accumulation and reduction views.

## Native cache observations

Pass an `InMemoryCache` when you want a Hesperia query view to observe complete
base-cache results. Apollo's optimistic layers are excluded. A native cache
write can update the same Aeolia query value without changing a finite request
policy. An incremental client can use this observation with the default no-cache
policy, but cannot use cache-backed request policies:

```tsx
import { gql, HttpLink, InMemoryCache } from "@apollo/client";
import type { TypedDocumentNode } from "@apollo/client";
import { createGraphQLClient } from "@hesperia/graphql/client";
import { createGraph, defineContract } from "aeolia";
import type { StandardSchemaV1 } from "@standard-schema/spec";
import type { GraphQLResult } from "@hesperia/graphql/client";
import { createDataApplication, mount } from "hesperia";
import { withAeolia } from "hesperia/aeolia";

const greetingDocument = gql`
  query Greeting($name: String!) {
    greeting(name: $name)
  }
` as TypedDocumentNode<{ greeting: string }, { name: string }>;

const cache = new InMemoryCache();
const graphql = createGraphQLClient({
  link: new HttpLink({ uri: "/graphql" }),
  nativeCache: { cache, fetchPolicy: "cache-first" },
});

type GreetingData = { greeting: string };

const greetingInput: StandardSchemaV1<{ fullName: string }, { name: string }> = {
  "~standard": {
    version: 1,
    vendor: "example",
    validate(value) {
      if (
        typeof value !== "object" ||
        value === null ||
        !("fullName" in value) ||
        typeof value.fullName !== "string"
      )
        return { issues: [{ message: "Expected a fullName" }] };

      return { value: { name: value.fullName.trim() } };
    },
  },
};

const greetingOutput: StandardSchemaV1<GraphQLResult<GreetingData>, string> = {
  "~standard": {
    version: 1,
    vendor: "example",
    validate(value) {
      if (
        typeof value !== "object" ||
        value === null ||
        !("data" in value) ||
        value.data === null ||
        typeof value.data !== "object" ||
        !("greeting" in value.data) ||
        typeof value.data.greeting !== "string"
      )
        return { issues: [{ message: "Expected greeting data" }] };

      return { value: value.data.greeting };
    },
  },
};

const greeting = graphql.query({
  name: "greeting",
  document: greetingDocument,
  key: ({ name }) => name,
  validation: { input: greetingInput, output: greetingOutput },
});
const contract = defineContract({ namespace: "example", operations: { greeting } });
const graph = createGraph({ contract });
const api = withAeolia(graph, contract);

function Greeting() {
  const greeting = api.greeting({ fullName: "Ada" });

  return <p>{greeting.value() ?? "Loading…"}</p>;
}

const application = createDataApplication();
mount(
  document.querySelector("#app")!,
  Greeting,
  {},
  {
    dataBinding: {
      application,
      security: () => ({ kind: "none" }),
    },
  },
);

cache.writeQuery({
  query: greetingDocument,
  variables: { name: "Ada" },
  data: { greeting: "Hello, Ada" },
});
```

The `security` callback above selects the public data scope. Choose a genuine
security partition for private data. Keep the cache and the factory's fixed
context within the same authority scope. This factory cannot infer or retarget
an opaque existing Apollo Client.

Cache observation remains dormant until a real Hesperia root commits an
owner that uses the query. Finite requests retain the ordinary query acquisition
lifecycle. The root must have an explicit `dataBinding`
descriptor, as in the `mount` example. Reuse one `DataApplication` identity
across compatible roots.

Compatible Hesperia owners share one base-cache watch for a query. A raw
Aeolia caller and a Hesperia view can have distinct caller handles while
sharing the same keyed value. Before a Hesperia owner commits, a cache write
alone leaves the raw caller's value unchanged. Once the watch is active, a
complete result that passes validation updates that shared value.

The watch reads with `optimistic: false`. Each complete cache result supplies
a fresh `{ data }` envelope. It carries no `errors` or `extensions`. Their
absence says nothing about whether the last execution had errors.

Parking or detaching an owner removes that owner's observation eligibility.
Hesperia stops the shared watch and revokes its pending processing when its last
committed owner releases it. A compatible live owner keeps the watch and shared
issue. These transitions do not abort unrelated finite requests.

An incomplete cache diff advances the observation sequence but never publishes
a query value or clears an observation issue. It does not make the query ready.
It is not execution progress without an actual association to that execution.
Writing a cache value does not finish a pending request, clear a request error
or change the last fetch time. If the first value arrives from the cache
during an initial fetch, the status changes from `fetching` to `revalidating`.
The request stays pending and its original promise still determines when
`ready` settles.

The Hesperia view exposes a reactive `observationIssue()` that reports a
schema issue or a processing fault. A schema issue retains the last query value
and its structured issues. A mapper or validator that throws or rejects produces
a processing fault with the original cause and diagnostics. The next eligible
cache result that validates clears the issue. A successful finite request alone
leaves it in place. Reset, context replacement, collection, and graph disposal
invalidate old observation leases and issues.

When a query uses `validation`, its optional `input` schema receives the
authored view input and can transform it into native variables before key
acquisition. Its optional `output` schema receives a full finite execution
envelope or the fresh data-only envelope from a complete cache result. The
profile keeps the exact Standard Schema instances.
Schemas can also be supplied without `nativeCache`; that declaration validates
finite completions through the same validation profile and creates no cache watch.

The graph's native Aeolia definition keeps the document's native variables and
`GraphQLResult<TData>` envelope. Compiled `withAeolia` views infer the authored
input and transformed output types. An output schema does not receive a value it
has already transformed. The profile preserves the ordinary native query
definition and adds the type witness used by the compiled Hesperia facade. Add
`@standard-schema/spec` as a direct dependency when importing its type.

Pass `initial` and `equals` options for the raw `GraphQLResult<TData>` envelope
on both the Aeolia member and the adapted Query. A view with an output schema
exposes the raw caller through `view.source`. Read the validated result from
`view.value()` or await `view.ready`. For example, a schema can turn
`{ data: { count: 3 } }` into `3`. The Store retains the envelope, and the
view has no `set` or `update` method. A completed value of `undefined` is a
valid result.

## Mutation effects and optimistic state

Declare a mutation with `graphql.mutation({ name, document, affects })`. `affects`
is the ordinary public Aeolia effect list. Use `affects(query, { select, on,
optimistic })` from `aeolia` to select existing query stores, choose settled
invalidation/revalidation, and provide any optimistic prediction explicitly.
The adapter never infers effects from a document or normalized entity identifier.

The default mutation policy is `none`: GraphQL execution errors reject even if
the response contains some data. Available response fields remain on the
ordinary Error's `result`. Aeolia removes that attempt's predictions and skips
ordinary successful effects. The server may already have written data; rejection
does not imply rollback or authorize automatic retry, replay or invalidation.

An explicitly selected `mutationErrorPolicy`, or a declaration's `errorPolicy`,
keeps its native meaning. Under `all`, a completed envelope containing errors
can be an authored successful native outcome. Under `ignore`, ignored errors
are omitted. Native optimistic responses, cache update callbacks and automatic
refetches are not configured by this factory. Aeolia remains the prediction and
declared-effect owner.

## Linking an external native mutation

Experimental: connected optimistic publication and reconciliation have not
been qualified at an emitted or installed package boundary. A source-level
declaration is not runtime proof.

The ordinary GraphQL factory does not infer optimistic effects from Apollo cache
writes. To connect an external write to an existing Aeolia effect, declare its
original `graphql.mutation()` with the ordinary `affects` entry. Create a
`createGraphQLNativeOptimismWriter` for that exact factory mutation and query.
The writer requires the actual first-party definitions. A custom query or a
structurally similar definition cannot substitute. The current writer supports
one complete original query-effect position. Include every cooperating writer's
carrier `definition`, the source mutation, and the query in the same contract
before calling `createGraphQLNativeOptimismGraph`. The constructor associates
the graph with those exact members for registration. If one source mutation has
multiple writers, give each carrier a distinct `name` because the contract
requires unique operation names.

After a real mounted owner has committed and its query view has acquired the
store, await `enrollGraphQLNativeOptimismQuery`. Pass the issued graph, owner,
original contract, query key, exact cache supplied as `nativeCache.cache` to
`createGraphQLClient`, and the acquired store exposed by `view.source`. This
enrolls the first-party query's base-cache observation for the exact raw graph
API store and the acquired completed-value query profile. Base-cache
publications can update those views, but they do not complete mutation work or
retire predictions. Register each declared writer against this enrollment
before preparing work.

For registered Apollo optimism, create a `GraphQLNativeOptimismCache` and
give that same instance to your existing Apollo client and Hesperia.

```ts
import { ApolloClient } from "@apollo/client";
import { createGraphQLClient, GraphQLNativeOptimismCache } from "@hesperia/graphql";

const cache = new GraphQLNativeOptimismCache();
const apollo = new ApolloClient({ cache, link });
const graphql = createGraphQLClient({ link, nativeCache: { cache } });
```

The app passes its own Apollo Link as `link`. This cache tracks the layer
created by the registered Apollo mutation. For a shared Query, the adapter
replays its raw prediction over the preceding cache layers. A direct-cache
transaction supplies its own layer. Each writer retains the original
mutation result. The view validates the visible cache data while `.ready`
continues to read the committed response. A callback that replaces the
whole result can overwrite earlier edits. For an append, read the current
optimistic data before adding the new entry.

On this opt-in cache, an adapter or direct-cache writer owns its layer ID
while the layer is present. A second transaction cannot use that ID until
you remove the first layer. If you then reuse the ID, the first writer's
cleanup leaves the new layer in place. Removing a prediction does not settle
the original mutation or end its transfer exclusion.

Suppose three pending operations append A, B and C to a list in that order.
When the server confirms B, the cache applies the confirmation and replays
the remaining updates over it. The visible order becomes B, A, C. If A then
fails, B and C remain. For relative edits, read the current value inside the
cache update each time it runs. Apollo retains the optimistic response it
created at the start of the mutation.

Apollo may request removal again after an asynchronous callback rejects.
The opt-in cache reserves Apollo's generated layer name until the original
mutation settles. A layer the application created between two pending writes
keeps its public name and its place in the sequence. Run `reset` or `restore`
outside cache transactions. Replacing the cache clears its previous layers.

On normalized records, a mutation can confirm a field even if Apollo already
holds the same value. Suppose the cache has red and a local edit changes the
color to blue. A response that supplies red confirms red. If the response
omits color and the callback copies the cached red, the local blue survives.
A callback that changes the color to green commits green. Hesperia uses the
Query's response names, including aliases, when it validates the result.
Other pending predictions continue over that committed value.

A mutation can also return a list of normalized records. If the Query
reads a single card, only a returned record for that card can confirm its
color. The adapter follows Apollo's references in an ordinary list write.
It skips this inference for custom merges, streamed fields and competing
response aliases that write the same list. This rule does not match individual
items inside a list returned by the Query.

For a direct-cache writer, a partial normalized response can leave some of
the same edit pending. Suppose the edit predicts a color and a revision.
If the server confirms only the color, the revision remains visible while
the mutation waits for the application callback. A later revision prediction
takes precedence. Discarding that later edit reveals the earlier revision.
The committed Query and its readiness exclude both predictions.

When Apollo skips or removes its prediction, that operation stops supplying
the displayed value. If no other prediction is active, the view can show a
new local edit while Apollo waits for an `onQueryUpdated` promise. The local
edit leaves Apollo's cache unchanged.

If Apollo selects an ID that the application already uses, the cache rejects
the incoming transaction before dispatch. The application keeps its layer.
The rejected operation reports the conflict through its mutation and cleanup
promises. Once its calls settle, page transfer can proceed without waiting
for the application to remove its own layer.

Ordinary GraphQL queries can keep their existing cache.

Without a captured driver, the writer uses the source mutation's original
`run` callback and its existing `no-cache` fetch policy. To run a cache-writing
operation through Apollo, use a captured driver.
`createGraphQLNativeOptimismApolloDriver` captures a real Apollo Client
mutation on the same cache, including its `optimisticResponse` and cache
callbacks. `createGraphQLNativeOptimismDirectCacheDriver` uses the public
`recordOptimisticTransaction()` API with a unique opaque layer ID. It pairs that
owned layer with a real Apollo mutation on the same cache for confirmation. The
direct transaction owns its layer. The driver rejects an explicit
`optimisticResponse` in its options. For confirmation it uses Apollo's
`IGNORE` sentinel to skip any client default prediction, including one
configured after driver creation. Other mutations on the same client keep
their defaults.

The writer effect retains the query and selector. The carrier preserves the
source effect's freshness policy. Apollo mode uses the cache publication
as its prediction. Omit `rawOptimistic` and the source effect's `optimistic`
callback. Adapter and direct-cache modes may include
`rawOptimistic`, which returns the original `GraphQLResult` envelope.
No mode accepts a separate completed-value prediction. The writer and driver
mode are fixed when created. When you supply `driver` or `inputSchema`, set
each as an own data property. The writer rejects inherited values and accessors.
Prediction callbacks and the direct cache transaction can run again when
predictions fold or Apollo replays cache layers. Keep these callbacks pure and
replayable. Perform network work only in the selected driver's actual
operation.

Without `inputSchema`, pass the source mutation's native input. With
`inputSchema`, `prepare()` validates authored input and transforms it once to
the source mutation's input. `prepare(input, { abortSignal })` also captures an
optional caller signal before dispatch. Preparation returns directly when schema
validation is synchronous and returns a promise when it is asynchronous. Await
either form before calling `start()`.

```ts
const prepared = await registered.prepare(input);
const execution = prepared.start();
const [mutation, cleanup] = await Promise.allSettled([execution.result, execution.retirement]);
```

`start()` synchronously checks the captured owner and context, graph generation,
and enrolled query input. A stale owner, context, graph, or query input can
make it throw before it returns an execution. Call it once. `start()` invokes
the raw graph carrier member for the prepared operation. The selected driver
starts the mutation. Await `result` for its outcome and `retirement` for cleanup.

This workflow starts newly registered work. It does not adopt an Apollo
optimistic operation that was already active before registration. Such adoption
requires a verified original operation identity, a real completion signal, and
complete coverage of affected query targets. Until all three facts are
established, leave existing operations outside the integration.

`prepared.operation` is a read-only live view available before `start()`.
Its `result` is the shared operation result returned by a successful execution.
`raw` stays `undefined` until its graph carrier returns. `actual` and
`retirement` stay `undefined` until dispatch and startup respectively.
Reading the view starts no work. If `start()` throws after a carrier or driver promise
exists, the view still exposes every exact handle that exists and the thrown cause is unchanged.

`start()` publishes native protection for the exact query target before it
calls the graph carrier or actual driver. A new Graph created from the same first-party query
registration can continue that protection while matching work remains active.
A new query call can continue it under a current Data binding with the same
application, security scope, profile, provider, and key. Another key remains
independent. A matching key with incompatible security or profile lineage is
refused before the new query member is acquired.

A settled carrier result, Owner disposal, or graph reset does not by itself
retire the operation's target coverage. The adapter retains the operation under its
exact registered query until the original driver promise is terminal, any
owned Apollo or direct-cache layer has finished cleanup, and native retirement is
accepted. Unknown cleanup keeps the operation held. A watcher can throw after
Apollo installs a layer. In that case the original error stays on the rejected
cleanup promise. If the cache later removes that same layer, a new transfer
can proceed once the remaining work settles. Removing a layer inside a cache
update cannot establish this because Apollo restores the previous cache view
when the update returns. This path remains experimental and unqualified at the
emitted and installed package boundaries.

A receiver query with a registered provider watch stages its genuine
native ObservationLease and Hesperia Resource membership with the required
Store adoption. Claims in one candidate share the pending lease when they use
the same graph, native Store identity, and registration; another candidate
prepares an independent pending lease. Preparation creates no watcher and calls
no provider code.
The fixed publication installs native observation metadata and the Data
Resource/membership before post-cut Owner lifecycle activation can start the
registered provider. An existing Resource is reused only with the exact native
lease authenticated by its actual passive claim, so its publisher and watch
remain shared.

The required native image has no payload for private observation issue values.
If a non-undefined issue cannot be proven compatible with an actual receiver
lease, the complete required plan is refused before publication. This staged
source path remains unqualified until the existing Hesperia GraphQL and
installed-package checks pass.

Aeolia's original query effect owns native prediction settlement. A later
genuine query issue must capture a succeeded prediction. The query's current
accepted success must land before Aeolia retires that prediction. A cache
publication cannot provide that query success.

An execution exposes its raw graph carrier promise, the original driver
promise as `actual`, and the shared `result` promise. Drivers must return the
genuine Promise from the native operation; arbitrary thenables are unsupported.
`actual` contains that original Promise after it has been accepted and can
remain absent after dispatch if return-value or completion observation fails.
`protocolFailure` carries the cause without claiming that the external work
finished. The shared `result` remains pending while confirmation is unknown.
Owner or context loss does not establish actual completion or physical
retirement. No effect mode has a separate completed-value prediction. For
Apollo and direct-cache drivers, `retirement` and `retirementFailure` describe cleanup of
its owned cache layer separately from the actual mutation result. Layer cleanup
does not prove that a remote resolver or backend write stopped.

## Ownership and shutdown

Public `withAeolia` supplies Hesperia's ordinary QueryView and dormant mutation
Task. Component/query retention, caller cancellation, graph reset, prediction
settlement and late-publication authority remain with those existing lifecycles.
A callback forwards its graph-owned signal to the native call and checks it
again before returning a result. Canceling local authority does not prove a
remote resolver or an already-applied backend write stopped.

Dispose every graph using the factory before calling `graphql.stop()`. That
method stops its owned Apollo Client and native cache watches, is idempotent,
and prevents later callbacks from starting native work. The caller still owns
the supplied cache. `stop()` does not dispose graphs on the caller's behalf.

## Typed declarations and native compatibility

Use a `TypedDocumentNode<TData, TVariables>` from Apollo's public types or a
compatible native generator. Query keys, mutation inputs, effect selectors and
predictions retain those variable/result types. For an operation with no
variables, use the document's empty variable object with its normal definition.

When development assertions are enabled, each operation declaration throws a
`TypeError` synchronously for a missing, null, or primitive document value
before creating the definition. This check only distinguishes input categories.
Non-null objects and functions pass unchanged to Apollo, which remains
responsible for AST and operation validation. Passing the category check does
not establish that the value is a valid document or a successful operation.
The check does not validate a missing options object.

This entry handles finite operations by default with the selected Apollo 4.3.5,
GraphQL 17.0.2 and RxJS 7.8.2 profile. The separately opted-in experimental
incremental query path targets `graphql17-v0.2` and remains awaiting
qualification. A native link is still responsible for wire encoding, headers
and reaching the corresponding server schema. Document types cannot verify a
deployed endpoint. To validate authored inputs or transformed results, pass
explicit Standard Schema instances through the query's `validation` option;
discovering a GraphQL schema does not enable validation.
