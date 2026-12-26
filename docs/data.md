# Data members

Reader: a junior engineer familiar with TypeScript, promises, and Hesperia accessors.

Data members connect a component to shared Aeolia state. A **query** reads one
keyed resource and can refresh it. A **feed** reads a live stream and may keep
an accumulated or otherwise projected value. Both expose owner-bound views:
their reads stop being valid when the component owner is released.

An adapter module constructs an Aeolia graph and its matching contract, then
exports the adapted API. Components import that value directly from the module.
There is no startup registration step and no `client.api` property.

```tsx
import { AsyncBoundary, type Component } from "hesperia";
import { api } from "./api.ts";

async function User(props: Component.Props<{ id: string }>) {
  const view = api.users.get(props.id());
  const user = await view;
  return <span>{user().name}</span>;
}

export function App() {
  return (
    <AsyncBoundary fallback={<span>Loading...</span>}>
      <User id="ada" />
    </AsyncBoundary>
  );
}
```

`view.value()` is the synchronous live read and may be absent while the first
request is pending. `await view` is different: it waits for usable data when
the view has no committed value, then returns a callable live accessor. Calling
that accessor reads the current owner-bound value; it is not a frozen snapshot.
The component body above therefore calls `user()` after the await. An async
component using this form needs an `AsyncBoundary` around it. If the view is
already ready, stale, or revalidating, the await resolves immediately and
starts a refresh when no request is running.

For an ordinary Query, `view.ready` follows Aeolia's readiness promise.
A registered output schema also validates the committed result. Use
`await view` for the live accessor described above.

Closing a registered Query view rejects its pending `.ready` promises with
`AbortError`. This applies during input validation, while the provider runs,
during output validation and while the browser waits for activation. A caller
that cancels through its own abort signal keeps its original reason. Settled
promises keep their results. Other views of the same Query can still receive
the result. The final owner waits for provider cleanup.

When a registered Query closes during validation, its pending wait rejects
immediately. Cleanup still waits for the original validator promise and the
delivery of its result. A validator that throws or rejects reports the error
through the Query. If Hesperia cannot observe the original promise, cleanup
reports incomplete retirement with the original promise and the observation
error. A late result cannot start a cancelled request or update a closed view.

Query waits have explicit failure behavior. An initial request failure rejects
with the backend error. If a view is already in `failed` status, awaiting it
rejects immediately with `{ status: "failed", error }` and starts one shared
recovery attempt. A failed recovery stays disarmed until the author explicitly
calls `view.revalidate()`.

The public Hesperia adapter accepts the graph and contract produced by the
application's Aeolia setup:

```ts
import { createGraph, createQuery, defineContract } from "aeolia";
import { withAeolia } from "hesperia/aeolia";

async function loadUser(id: string, signal: AbortSignal): Promise<{ id: string; name: string }> {
  const response = await fetch(`/api/users/${encodeURIComponent(id)}`, { signal });
  if (!response.ok) throw new Error(`User request failed: ${response.status}`);
  return (await response.json()) as { id: string; name: string };
}

const getUser = createQuery({
  name: "users.get",
  key: (id: string) => `users/${id}`,
  fetch: (id, { abortSignal }) => loadUser(id, abortSignal),
});
const operations = { users: { get: getUser } };
const contract = defineContract({ namespace: "app", operations });
const graph = createGraph({ contract });
export const api = withAeolia(graph, contract);
```

Define `operations` with Aeolia's `createQuery`, `createMutation`, and/or
`createStream`; those definitions own the backend callbacks and I/O. Hesperia
only adapts the resulting graph and matching contract to owner-bound views. The
example above shows a query definition and adapter setup; the sections below
describe query options, owner-bound reads, and reset behavior. Import the
adapter from the published `hesperia/aeolia` subpath as shown above.

The graph and stores stay shared by the adapter. The compiler binds each
imported API to the current component owner, so query views, feeds, and task
handles retain separate cancellation and read lifetimes. Disposing one owner
revokes only that owner's projection and work; it does not dispose the shared
graph. Ordinary imported values keep their native identity.

### Root data binding

Configure `MountOptions.dataBinding` to identify the application and its current
security scope for queries with a validation profile or native observation.

For a filesystem application, `app.config.ts` can also declare `staticCache`
with the local Data application, security identity, and static-cache scope. The
declaration is fixed when the browser root starts. Replacing or revoking the
Data security binding does not change the declaration or dispose the component
tree. A StaticPage without a Data binding does not need this declaration. The
declaration does not authorize server delivery, and static Data adoption is not
yet supported.

A cached API facade resolves the current root binding each time it acquires a
new profiled query view. Each view keeps the binding captured at acquisition. Replacing or
revoking the root binding does not move an existing view into another security
scope. Acquire a new view after the new binding is published.

When a root closes, Hesperia revokes the current Data environment and
cancels any pending security replacement before route cleanup runs. An
authentication `attach` callback can return its detach function even if the
root closed during the callback. Hesperia runs that function once. If it
throws, both the setup error and the original disposal promise retain the
cleanup error.

### Profiled query preparation

A query with a registered input profile validates and transforms its authored
input once for that call. Hesperia retains the resulting native input with the
same profile and the current root binding. It acquires the Aeolia query only
after preparation succeeds.

An asynchronous profile still returns a query view immediately. While its input
is validating, `pending()` is `true`; the view waits for the same validation
result when you await it. A validation failure preserves its original cause and
does not acquire or fetch a query. Reads do not rerun validation.

The acquired view remains tied to the Owner, graph, registration, and root
binding that created it. Replacing the root binding requires a new query call
under the new binding.

### Query and mutation options

Import `queryOptions` from `hesperia/aeolia` when supplying query or mutation
options. It is the same constructor exported by Aeolia. It returns a frozen,
shallowly readonly copy with a private brand; nested option values keep their
original references. The operation validates its option values when called.

For an input-bearing query, supply the input and options separately:

```ts
import { queryOptions } from "hesperia/aeolia";
import { api } from "./api.ts";

const user = api.users.get("ada", queryOptions({ revalidateAfterMs: 5_000 }));
```

A query whose key and fetch callbacks both have zero parameters infers `void`
input. A mutation with a zero-parameter run callback and no effects also infers
`void`. Those operations accept `queryOptions(...)` in the first argument
position, including `queryOptions({})`. Callbacks with an optional object
parameter remain input-bearing.

For example, assume `api.notes.list` is a no-input query returning a readonly
array of strings, and `api.session.refresh` is a no-input mutation:

```ts
const notes = api.notes.list(
  queryOptions({ initial: ["First note"] as readonly string[], revalidateAfterMs: 5_000 }),
);
const refresh = api.session.refresh();
```

Acquire the mutation controller in the component body, then dispatch it from
an event handler or task:

```ts
const controller = new AbortController();
await refresh.run(queryOptions({ abortSignal: controller.signal }));
```

`queryOptions` does not remove an operation's declared input. Hesperia checks
single-argument operation calls against their concrete input and options
types. An argument that fits both produces `HES-API-CALL`; supply both
positions explicitly, such as `api.lookup(input, queryOptions({}))` or
`api.lookup(input, undefined)`. A typed input with a field such as
`revalidateAfterMs: string` remains input when it does not fit the options
type.

### Resetting an adapted graph

Call the named `reset` helper with the API returned by `withAeolia` when the
application needs to reset shared query state:

```ts
import { reset } from "hesperia/aeolia";
import { api } from "./api.ts";

await reset(api);
```

The helper forwards the graph's reset promise unchanged. Calling
`graph.reset()` directly has the same Hesperia recovery behavior. A reset keeps
the graph, adapted API, query stores, and saved raw `view.source` objects; it
advances the graph's reset version and clears the old query state. Existing
`QueryView` objects and awaited accessors remain tied to their creating owner.
After that owner is released, they fault as disposed. A still-live awaited
accessor drops its pre-reset cached value and faults while the new query has no
fresh committed value.

An affected `AsyncBoundary` tracks sources read while rendering content or
awaited by a component body. It retires the old content owner, shows its
fallback, and builds fresh content after those consumed sources have reached a
fresh terminal state. A callback that reads one of those sources from a
still-live owner while recovery is pending faults immediately and is not
queued or replayed. Merely obtaining `view.source` does not make the query a
rendered dependency. `view.ready` stays independent of the boundary's
fresh-data wait. Both a render read of
`value()`, `pending()`, `status()`, or `error()` and awaiting the view in a
component body consume the query.
The ordinary same-identity refresh behavior is unchanged: a live
accessor may keep its cached value while that query is revalidating without a
graph reset.

The reset promise covers query work that was active when reset began. It
resolves after those fresh requests succeed, rejects with the original error
for one failed request, or rejects with an `AggregateError` when several fail.
It does not wait for stream emissions or for Hesperia's later DOM and effect
activation. A page parked in the history cache keeps its reset observation but
does not keep its query active. If it is restored after a reset, stale content
stays retired while its consumed sources fetch fresh data.

## Query progress projections

Aeolia carries progress as the fourth generic in
`QueryDefinition<I, T, K, P>` and the second generic in `QueryStore<T, P>`.
Hesperia infers `P` from the query definition's required
`reportProgress(value: P)` fetch option. A finite query keeps the default
`P = never` and does not expose `project()`. The `hesperia/aeolia` subpath
exports `QueryProgressProject<P>`, `QueryProgressView<T>`, and
`QueryProgressStatus` for named type references.

Call `query.project()` to read the latest accepted progress value. Pass Aeolia's
existing accumulation or reducer policy to build a bounded history or a summary.
This example assumes the query reports values with a string `stage` field:

```ts
const latest = query.project();
const history = query.project({ kind: "accumulate", max: 3 });
const summary = query.project({
  kind: "reduce",
  initial: "",
  step: (text, progress) => `${text}${progress.stage}`,
});
```

`project()` returns a read-only, non-awaitable view with `value()`, `pending()`,
`error()`, and `status()`. The latest value has type `P | undefined`. An
accumulator starts with a fresh empty array and returns a readonly array. A
reducer starts with its declared `initial` value and calls its synchronous
`step` for each accepted progress value. Accumulation requires a finite,
positive integer `max`. Overflow fails the local projection by default;
`onOverflow: "drop-oldest"` keeps the newest `max` values.

`pending()` is true while an execution waits for its first progress value. It
becomes false after a value arrives or the execution ends. `status()` returns
`idle`, `pending`, `streaming`, `complete`, `interrupted`, or `failed`. A
projection error affects only that projection. It does not fail the shared
query or another projection. The status becomes `complete` only after the final
query result passes its existing validation and fetch path.

A projection created during an execution seeds its policy once with the current
assembled value. It does not replay earlier progress. When the query starts a
new execution, the projection resets to its initial value. Joining the current
execution does not reset it. A query view waiting for input validation exposes
its policy initial value with `pending() === true`; validation failure settles
that view without acquiring a query.

Progress reads do not start or refresh a request, write the ordinary query
value, advance freshness, or settle `ready` and `await query`. The ordinary
query value and readiness keep their existing completed-result rules. The
GraphQL adapter has a separate experimental incremental profile. See
[GraphQL operations](../packages/graphql/docs/graphql.md).

## Live observation issues

`QueryView.observationIssue()` reads the issue associated with the view's native
query and validation profile. `ValidationQueryView` exposes the same accessor.
The accessor returns `undefined` before native acquisition and for queries that
do not use a live-observation provider. Views of the same native query and
profile read the same issue. Hesperia keeps it on the shared query and profile,
not in a per-view history. The accessor returns readonly issue records.

Observation issues have two forms:

- `schema`: `issues` contains the selected output schema's original issues for
  a complete candidate that failed validation.
- `processing`: `phase` is `mapping` or `validation`. `cause` preserves the
  original thrown value, including `undefined`.

An observation issue is separate from the query's ordinary request `status()`
and `error()`. It does not turn a finite request into a failed request. When a
candidate is rejected or processing fails, the query keeps its last valid value.
Processing failures also use the existing diagnostic path.

An incomplete notification does not publish a value or clear an issue. It does
supersede older asynchronous observations, so an earlier candidate cannot later
publish or clear the issue. A complete candidate clears the issue only after
mapping and output-schema validation succeed. The value update and issue clear
take effect together. A successful transformed `undefined` is still a
published value. Ordinary finite query success does not clear an observation
issue.

Parking a view, stopping the provider's watch, or detaching a view does not
clear the shared issue. A restored view or a later view of the same native
query and profile can still read it. Native reset, actual native context
replacement, native query collection, and graph disposal discard the issue.
A reader subscribed only to the issue sees it clear on reset. When recovery
attaches a new Watch to a view, its accessor follows that Watch.
Root binding replacement fences that root's old views. Other compatible roots
can retain the shared native context. A provider start or termination failure leaves the existing
issue unchanged and reports its cause through the diagnostic path.

The provider selects which queries receive live observations. For the
GraphQL-specific setup, see [GraphQL operations](../packages/graphql/docs/graphql.md).

A required transfer stages a real native observation lease and Hesperia
Resource membership with the native Store adoption. Claims in one candidate
that target the same graph, native Store identity, and registered query pass
the same pending lease through the native claims. Separate candidates prepare
independent pending leases. The transfer installs the Resource and membership
in one publication, then attaches Owner lifecycle handling and starts the
registered provider after that cut. An existing Resource is reused only with
its exact compatible native lease, preserving its current watch. The native claim’s `retired` Promise tracks claim registration cleanup; the
Hesperia Resource’s `closeCompletion` tracks the original provider and
processing cleanup. The required native image does not carry private issue
values. If a non-undefined source issue has no provably compatible actual
receiver lease, the whole transfer is refused before publication.

## Mutation tasks

Hesperia adapts an Aeolia contract to owner-bound views. Query and stream
members keep their input at construction because that input identifies the
shared resource. A mutation member has a different lifetime: calling the
member creates a dormant task controller, and each `run` supplies the payload
for that invocation.

```ts
const save = api.profile.save();

const first = save.run({ name: "Ada" });
const second = save.run({ name: "Grace" });
```

The second invocation becomes the current run and cancels the first through
its owner-bound signal. A late result from the first operation cannot replace
the second run's `value`, `status`, or `error`. Constructing the controller
does not call the backend, which lets components create task handles during
their body without dispatching work. Dispatch is rejected if `run` is called
while a component body is executing.

The optional second argument to `run` carries the underlying Aeolia mutation
options for that invocation. In particular, `abortSignal` is combined with
the task-run and owner signals, so caller cancellation rejects that run and
does not become the task's ordinary failure value. Other Aeolia options are
forwarded unchanged.

When a graph reset cancels a pending adapted mutation, its run handle rejects
with an `AbortError`, while the controller reports `cancelled`, has no pending
work or error, and keeps its last successful value. Starting another run
clears that retained value as the new invocation becomes pending. The
controller remains tied to its creating owner; resetting its graph does not
cancel a generic task created with `client.task` by the same owner.

```ts
const caller = new AbortController();
const run = save.run({ name: "Ada" }, { abortSignal: caller.signal });
caller.abort();
```

The controller exposes `run`, `value`, `pending`, `error`, and `status`. The
per-run handle returned by `run` is directly awaitable and also provides its
`id`, `signal`, and `cancel` method. Disposing the owning component cancels
its current run and revokes the controller's reads.

### Generic client tasks

`client.task` infers its input from the operation returned by the factory. A
zero-argument operation has `void` input, so you can call `run()` or pass
`undefined`. An optional parameter, such as `input?: string`, and a parameter
with a default value, such as `input = "all"`, also allow `run()` without an
argument. A required parameter keeps its type and stays required on `run`, even
when its type includes `undefined`: call `run(undefined)` for
`input: string | undefined`.

Let the callback's parameter annotation supply the input type when you want
this inference. Explicit type arguments, such as `client.task<string, number>`,
declare a required input instead.

Create task controllers in the component body, then start their work from an
event handler or an effect. Each `run` calls the factory again with a fresh
`signal` and uses the new operation it returns. Do not call `run` while the
component body executes.

```tsx
import * as client from "hesperia/client";

function TaskButtons() {
  const refresh = client.task(({ signal }) => async (scope?: string) => {
    const path =
      scope === undefined ? "/api/refresh" : `/api/refresh?scope=${encodeURIComponent(scope)}`;
    const response = await fetch(path, { signal });
    if (!response.ok) throw new Error("Refresh failed");
  });
  const save = client.task(({ signal }) => async (input: { name: string }) => {
    const response = await fetch("/api/profile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
      signal,
    });
    if (!response.ok) throw new Error("Save failed");
  });

  return (
    <section>
      <button
        on:click={() => {
          void refresh.run();
        }}
      >
        Refresh all
      </button>
      <button
        on:click={() => {
          void refresh.run("profile");
        }}
      >
        Refresh profile
      </button>
      <button
        on:click={() => {
          void save.run({ name: "Ada" });
        }}
      >
        Save profile
      </button>
      <output>
        {refresh.status()}:{save.status()}
      </output>
    </section>
  );
}
```

## Feeds

A feed is a live owner-bound view over a shared Aeolia stream. Its `value`,
`pending`, `error`, and `status` accessors report the source or its configured
projection. A feed is dormant while a component is being prepared: its status
is `"empty"`, and reading `source` is invalid. The feed activates after the
owner commits, which is when it obtains the source and attaches a projection.
Reads made by rendered content during preparation observe that activation and
subsequent emissions without rerunning the component body.

The current `withAeolia` stream member exposes a latest-value view. Call
`feed.project(policy)` when a component needs an independent accumulated or
reduced value from that same shared stream:

```tsx
function Activity() {
  const events = api.activity.events("all");
  const recent = events.project({
    kind: "accumulate",
    max: 100,
    onOverflow: "drop-oldest",
  });
  const count = events.project({
    kind: "reduce",
    initial: 0,
    step: (total, event) => total + (event.kind === "view" ? 1 : 0),
  });

  return (
    <output>
      {recent.value().length} recent events, {count.value()} views
    </output>
  );
}
```

Each call returns a separate view with its own projection state. The latest
view and every projection consume the same keyed source, so equal emissions
still reach every projection while the backend opens only one shared stream.
The source stays cold until the component owner commits. Accumulation starts
with an empty readonly array. Reduction starts with its `initial` value.

`onOverflow` defaults to `"fail"`; an accumulated view enters `failed` and
keeps its last successful value when the next emission would exceed `max`.
Use `onOverflow: "drop-oldest"` to keep the most recent `max` events. A reducer that throws
also fails only its own view, and its error is exposed through that view's
`error()` accessor.

The returned projected view has the same `value`, `pending`, `error`, and `status`
accessors and `source` getter as the latest view. You can create several projections
from the original stream handle. Projected views do not expose another `.project`
method.

When the router parks a page in its history cache, Hesperia suspends that
page's feed listeners and keeps each current projected value. Restoring the
page reconnects the listeners and resumes each projection without running the
component body again. A graph reset clears accumulated history and restores
each reducer's authored `initial` value, including while the page is parked.
Live projections build on that fresh state after reset. Reset also clears
projection errors, but failed or completed projections remain terminal and
ignore later stream emissions. A source factory lets the
restored view reacquire the keyed source after Aeolia collects an unobserved
session. Releasing the owner
removes the feed listeners and drops the views' source references. The shared
stream's continued lifetime and collection are governed by Aeolia's stream
policy: other owners can keep it alive, and the source may be collected after
its listeners leave.

A positioned stream source can provide
`source.acquireReader({ input, checkpoint, signal })` for required automatic
resumption. The hook returns the original genuine `Promise`. It must fulfill
with a nonthenable object that has its own data property named `reader`.
Hesperia keeps the `Reader` opaque and never awaits it. It passes the same
decoded checkpoint to Native restoration.

If a required automatic resumption needs a reader and the hook is absent,
Hesperia fails before it opens the source. Ordinary live use and manual-reader
restoration do not need the hook.

Before materialization, Hesperia attaches the actual restored `StreamStore` and
selected Native projections to the existing Feed controllers. The `Feed.source`
getter stays unavailable until the actual `Owner` commits. Then it returns the
same `StreamStore` and session. Each projected view subscribes to its exact
seeded Native projection.

See [History page cache](routing-cache.md) for the page-level retention limit,
FIFO eviction, task behavior, and shared-layout rules.
