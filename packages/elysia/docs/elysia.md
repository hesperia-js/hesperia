# Elysia HTTP routes and Eden clients

Reader: a TypeScript application author using Elysia, Eden, and Hesperia components.

The Elysia integration connects four parts of an application:

- **Elysia** defines the server's HTTP routes.
- **Eden** creates the typed Treaty client for those routes.
- **Aeolia** owns query and mutation state for calls made by components.
- **Hesperia** checks that the client refers to the configured server App, extracts browser-safe route facts, and gives each consuming component its own query views and mutation tasks.

The server module is analyzed for types. Hesperia does not execute it in the browser or import its runtime values into the client bundle. At runtime, `treaty<App>(url)` is an Eden proxy configured with a URL; the generic `App` parameter supplies types, while the URL supplies the request destination.

Use matching Hesperia alpha packages with Aeolia `1.0.0-alpha.2`. This adapter requires Elysia and Eden `2.0.0-rc.1`. Applications on Elysia 1 need to upgrade both packages before using this version.

## Select the server App

The Elysia starter serves a static browser build. Configure its plugin and production target in `hesperia.config.ts`. `serverModule` is resolved from the project root, and `appExport` names the Elysia App value to inspect.

```ts
import { elysia } from "@hesperia/elysia";
import { defineConfig } from "@hesperia/tooling";

export default defineConfig({
  mountURL: "/",
  developmentRuntime: "bun",
  target: { version: 1, runtime: "browser", profile: "static" },
  plugins: [
    elysia({
      serverModule: "./src/server.ts",
      appExport: "app",
      serverEffectsExport: "effects",
    }),
  ],
});
```

For example, the Elysia server can serve both application requests and API routes:

```ts
import { Elysia, t } from "elysia";
import { defineEdenEffect } from "@hesperia/elysia/effects";
import { handleHesperiaRequest } from "./server-internals.ts";

const notes: { id: number; text: string }[] = [];
let nextNoteId = 1;

export const app = new Elysia()
  .onRequest(({ request }) => handleHesperiaRequest(request))
  .get("/api/notes", () => notes)
  .post("/api/notes", { body: t.Object({ text: t.String({ minLength: 1 }) }) }, ({ body }) => {
    const note = { id: nextNoteId++, text: body.text };

    notes.push(note);

    return note;
  });

export type App = typeof app;

export const effects = [
  defineEdenEffect<App>()(
    { method: "POST", path: "/api/notes" },
    { method: "GET", path: "/api/notes" },
    () => ({}),
    "revalidate",
  ),
];
```

The Elysia starter generates `src/server-internals.ts`, including `handleHesperiaRequest`, and initializes its host from `src/server-entry.ts`. The import above refers to that generated support module. A hand-written server needs its own initialized Hesperia host and request handler; see [application hosting](https://github.com/hesperia-js/hesperia/blob/main/packages/tooling/docs/project-configuration.md#application-mount-and-generated-assets).

The `onRequest` hook sends document and asset requests to the Hesperia host. With Elysia and Eden `2.0.0-rc.1`, the notes routes keep their declared data types. Eden exposes the Fetch `Response` separately in the Treaty result’s `response` field. The `withAeolia` adapter returns `data` on success and propagates the Treaty error on failure.

## Native Bun/Elysia hosting

For a target-bound native SSR build, load the completed `bun/elysia` capture with
`readTargetedBuild` and `createTargetedHost`, then call
`createElysiaBunHost(resource, app)` from `@hesperia/hosting/elysia/bun` before
`app.listen()`. The native integration uses the actual Elysia server, original
Request, projected Host response and final framework response. It supports the
selected complete and progressive SSR hydration plans on Bun 1.4.4 with Elysia
2.0.0-rc.1. The [native framework guide](https://github.com/hesperia-js/hesperia/blob/main/packages/hosting/docs/native-framework-adapters.md)
shows setup and shutdown ownership.

The starter example above mounts its captured browser build through a Fetch
handler. Native SSR uses the adapter's request-use and module-retirement join.
Eden and Aeolia forward a client task's cancellation signal to its HTTP request;
server producer, body and module retirement remain owned by the native Hosting
resource. Await the native integration's close operation to join that cleanup.

## Create the browser client

In a browser module, import `withAeolia` from the browser-safe
`@hesperia/elysia/client` subpath. Pass the native Eden client alone to retain
its ordinary behavior. Supply a second `{ validation: ... }` argument to opt in
to route defaults or per-call schema replacements. Keep the `App` import
type-only so the server module is not loaded at runtime.

```ts
import { treaty } from "@elysia/eden";
import { withAeolia } from "@hesperia/elysia/client";
import type { App } from "./server.ts";

export const api = withAeolia(treaty<App>(globalThis.location.origin));
```

The configured server App and the `App` type used for `treaty<App>` must refer to the same checked export. Hesperia verifies that association during project analysis. The URL passed to `treaty` is a separate runtime value that determines where HTTP requests go. The type check cannot verify that the application deployed at that URL implements the selected App.

Configure shared Eden headers, fetch defaults, and hooks in `treaty(url, config)` before passing the client to `withAeolia`. The adapter keeps that native client and supplies the current task's cancellation signal for each request. Adapted calls expose route-specific body, query, and header fields; Eden's per-call `fetch` and `throwHttpError` options are not part of their request object. Task options belong in the separate options argument shown below.

## Validate route data

`withAeolia(client)` keeps the native client contract. To add validation, pass a
finite route-shaped tree of Standard Schema values as the second argument. Each
operation can select an `input` schema, an `output` schema, or both. Define the
schemas in browser-safe code and pass those instances directly to `withAeolia`.
Use matching Hesperia and Elysia adapter packages for validation. Ordinary
one-argument calls keep working when the runtime lacks the validation
capability. Runtimes that also lack lazy binding use the eager adapter.

The example assumes that `listInput`, `listOutput`, `userInput`, and
`userOutput` are Standard Schema values defined in the browser client module.
The selected App also declares `GET /users` and `GET /users/:id` routes.

```ts
import { treaty } from "@elysia/eden";
import { pathParameters, withAeolia } from "@hesperia/elysia/client";
import type { App } from "./server.ts";

const client = treaty<App>(globalThis.location.origin);

export const api = withAeolia(client, {
  validation: {
    users: {
      get: { input: listInput, output: listOutput },
      [pathParameters]: {
        get: { input: userInput, output: userOutput },
      },
    },
  },
});
```

Use literal route segments as tree keys. Use `[pathParameters]` for a contiguous
group of dynamic path segments, such as `/users/:id`. The configured Elysia App
provides the checked route facts for a nonempty defaults tree. Configure the
Elysia project plugin to associate the `App` type with the selected server
export. A standalone TypeScript check without that project association cannot
check a nonempty tree. The one-argument adapter and an empty
`{ validation: {} }` tree for per-call-only schemas do not need that additional
association.

At construction, Hesperia checks that every default matches a configured route.
It rejects unknown or ambiguous tree paths before creating the graph. Optional
path aliases share the defaults of their declared operation. Conflicting schema
pairs for aliases of one operation throw. Separate route declarations retain
separate defaults, even when their native request and response types match.

Compiled components currently reject a `constructor` property access on an
imported adapted API when the compiler cannot prove it is not a function
constructor.
For an App with a `constructor` route, pass defaults directly to `withAeolia`:
TypeScript can reject a standalone `ElysiaValidationTree` annotation because
ordinary objects inherit `constructor` from `Object.prototype`.

The `input` schema receives the operation's declared request value before
Hesperia applies its native normalization. GET and HEAD request values contain
query fields and explicit headers. Other methods can also contain a declared
body. Captured path parameters remain in the native Treaty context and are not
part of the schema input. The successful transformed value must fit the
operation's native request type. Eden then encodes that value as the request.
The `output` schema transforms successful Treaty `data` before Aeolia receives
it. Eden's separate Fetch `response` field is not passed to the schema.
For queries, the transformed request supplies both the normal query identity and
the Eden request. Each fresh call validates its input before it can acquire or
join query state. A refresh reuses the input already selected for that query.

Use per-call schemas in the existing query or mutation options position. The
request stays in the first argument:

```ts
const users = api.users.get(
  { query: { active: true } },
  { validation: { output: alternateUserList } },
);

const save = api.api.notes.post();
const run = save.run(
  { body: { text: "A new note" } },
  { validation: { input: alternateNoteInput } },
);
```

The per-call example assumes that `GET /users` accepts an `active` query field
and that the selected App declares the `/api/notes` routes shown earlier. It
also assumes that `alternateUserList` and `alternateNoteInput` are browser-safe
Standard Schema values. A supplied schema replaces that side for the call. A
missing side inherits its route default, if one exists. Passing `undefined` is
the same as omitting the override; it never disables a configured default. Use
`withAeolia(client, { validation: {} })` to enable per-call schemas without
defaults. The adapter removes `validation` from the copied Aeolia options while
preserving the other options.

The input schema determines the raw caller type. Its successful output must fit
the native request type. The output schema determines the query result type and
the result type of each individual mutation run. A configured mutation
controller's `value()` returns `unknown`, because different runs can select
different output schemas. Use the result of the specific `run()` call when you
need its validated output.

Schema profiles use the exact input and output schema instances. Calls with the
same pair can share query state within one adapted API instance when the normal
route and transformed request identity also match. That identity retains the
path parameters, query values, and explicit headers. Distinct schema instances
create separate query state even when the schemas have the same shape.

A validation-enabled query returns a stable `ValidationQueryView`. While input
validation or acquisition is pending, `key` and `source` are `undefined`. The
`ready` promise covers input validation, acquisition, and the acquired query's
readiness. A failed input validation leaves the view without a key or source;
awaiting that same view again does not rerun the schema. A new call validates
its input again. Before acquisition, `set()`, `update()`, and `revalidate()`
throw.

## Acquire and use operations in a component

Access routes through Eden's path builder. For `/api/notes`, the Treaty path is `api.api.notes`; a route component can acquire the query and mutation there:

```tsx
import { api } from "../client.ts";

function formatNotes(value: { id: number; text: string }[] | undefined) {
  if (value === undefined) return "Loading notes…";
  return value.map((note) => `${note.id}: ${note.text}`).join("\n");
}

export default function NotesPage() {
  const notes = api.api.notes.get();
  const createNote = api.api.notes.post();

  return (
    <main>
      <output>{formatNotes(notes.value())}</output>
      <button
        type="button"
        on:click={async () => {
          await createNote.run({ body: { text: "A new note" } });
        }}
      >
        Create note
      </button>
    </main>
  );
}
```

For a route such as `/users/:id`, Treaty uses a path builder for the captured parameter, then a request object for query values and explicit headers. This separate example assumes your App declares that GET route with a `sort` query field and an `x-tenant` header; those fields are absent from the notes server above:

```ts
const user = api.users({ id: "42" }).get({
  query: { sort: "latest" },
  headers: { "x-tenant": "acme" },
});
```

Calls through one exported `api` share its Aeolia graph. A query's identity includes its route, captured path parameters, query values, and explicit headers: equivalent calls share the same query state, while different request variants stay distinct. Hesperia projects that state to each consuming component owner.

Queries and mutations are acquired while the component owner is active. Acquiring a mutation does not send a request; `run(...)` dispatches it. Destroying the component cancels its task, and a later run on the same task supersedes its previous run. A cached page keeps its component owner: reactivity pauses, but an existing task may settle while the page is cached. Keep calls inside the component that owns their lifetime.

Mutation request fields follow the native route: use `body`, `query`, and `headers` for the HTTP request. Pass task options separately as the second argument. For example, `abortSignal` is an option, not a request field. The following example assumes a separate POST `/save` route accepting these fields; it is not a call to the notes server above. Acquire its task in the component body:

```ts
const save = api.save.post();
```

Then invoke it from an event handler or task:

```ts
const controller = new AbortController();

await save.run(
  {
    body: { name: "tea" },
    query: { source: "button" },
    headers: { "x-save": "save-fixed" },
  },
  { abortSignal: controller.signal },
);
```

For the notes example, `notes.value()` can be `undefined` while the query is pending. A successful GET returns an array of `{ id, text }` records. The POST task resolves to the single note it created.

## Query options

Use `queryOptions` from `hesperia/aeolia` for the query's Aeolia options. Keep the native request in the first position and options in the second:

```ts
import { queryOptions } from "hesperia/aeolia";

const notes = api.api.notes.get(
  undefined,
  queryOptions({ initial: [] as { id: number; text: string }[], revalidateAfterMs: 5_000 }),
);
```

Eden's optional query/header request object remains an input even when `.get()` accepts no argument. Supplying `undefined` explicitly keeps the query options in their own position. The constructor returns a frozen, shallowly readonly copy and preserves the option value types. See [query and mutation options](https://github.com/hesperia-js/hesperia/blob/main/docs/data.md#query-and-mutation-options) for no-input Aeolia operations and checked input/options overlap.

## Declare query effects

The notes server above exports an effects array, selected by `serverEffectsExport: "effects"`. Its POST-to-GET declaration refreshes the existing notes query after a successful native mutation. With that declaration configured, the component's event handler only dispatches the mutation. A mutation with no configured declaration can use an explicit `notes.revalidate()` call.

`defineEdenEffect<App>()` is an inert declaration helper from `@hesperia/elysia/effects`. Its first two arguments select a non-GET/HEAD mutation and a GET/HEAD query from the configured App. The selector receives the mutation's inferred `params`, `body`, `query`, and explicit `headers`, and returns the target query's inferred `params`, `query`, and explicit `headers`. Required fields follow the native schemas. Keep the selector synchronous and pure: Aeolia evaluates it before invocation and again when applying the effect after a successful response.

For example, a selector can map a POST body identifier to a GET path parameter:

```ts
defineEdenEffect<App>()(
  { method: "POST", path: "/notes/rename" },
  { method: "GET", path: "/notes/:id" },
  ({ body }) => ({ params: { id: body.id } }),
  "revalidate",
);
```

This separate example assumes the App declares those routes and a POST body with an `id` field. Captured path parameters, query values, and explicit headers select a particular query variant. An omitted optional path parameter remains omitted; another variant with that parameter present keeps its own state. `"revalidate"` requests fresh data for the selected query; `"invalidate"` marks its data stale under Aeolia's normal liveness rules. Failed native mutations do not apply the settled query effect.

Effects can also come from a browser module. Export another const array of `defineEdenEffect<App>()` declarations with a type-only App import, then configure both client fields:

```ts
elysia({
  serverModule: "./src/server.ts",
  appExport: "app",
  serverEffectsExport: "effects",
  clientEffectsModule: "./src/client-effects.ts",
  clientEffectsExport: "effects",
});
```

`serverEffectsExport` is optional. The two client fields must be supplied together. The compiler resolves each configured export statically and verifies its App against the configured server value.

For each mutation-to-query route pair:

- Within one side's array, aliases of the same selector function share its identity. Duplicate declarations with the same action are deduplicated; the same function with both actions retains both declarations.
- Different selector functions on the same side conflict, including functions with identical source text. The conflict rejects the configured set.
- Client declarations replace server declarations for the same route pair. A changed selector or action set produces a build warning and a browser `console.warn`.

Hesperia publishes the selected selectors and their used dependencies after checking browser capabilities. Unused server handlers, bindings, and effect declarations are omitted. A server selector's used browser-safe captures become part of the browser output, including captures reached through imported helpers. Keep server-only capabilities out of that dependency closure.

The current static declaration format supports const arrays and resolved aliases, and rejects array spreads. Selected declarations and dependencies must match their unchanged captured source; transformed selector code is rejected when the checked interpretation cannot be preserved. Dynamic dependency access that would require unresolved or unselected exports is also rejected. The compiler emits maps back to authored selector sources without copying those sources' contents into the map.

## Current limits

The project plugin supplies checked route facts, not server-side Standard
Schema instances. Hesperia does not extract Elysia runtime validators or
transfer schema objects from the server module through the plugin. Import a
browser-safe schema into client code and pass it explicitly to `withAeolia`.
The browser build includes that import as ordinary application code. Schema
object identity is local to that runtime; it is not a portable profile key.

Different schema pairs isolate query state. The adapter does not yet provide
mutation-effect fanout or optimistic prediction compatibility across profiles.
Do not assume that an effect for one schema profile updates another, or that a
default-shaped prediction fits a per-call output profile.

Use this adapter for ordinary HTTP query and mutation results. WebSocket and streaming operations require a later transport design. The compiler reports work-in-progress errors when a checked successful response branch contains a native `Generator`, `AsyncGenerator`, or `ReadableStream`, including type aliases and unions with ordinary response types. A generator that yields nothing and returns an ordinary completion value remains an ordinary data result. A stream returned only at an error status does not trigger the successful-response guard.

Ordinary opaque `Response` values remain permitted. The compiler does not infer streaming or server-sent events from response contents or headers. Successful compilation does not establish support for a streaming transport hidden behind an opaque response type.

Eden reserves the exact lowercase `subscribe` property throughout its checked path tree. The compiler rejects HTTP routes with a literal `subscribe` path segment, including nested and intermediate segments and methods other than GET. A custom HTTP `SUBSCRIBE` route is separately rejected because Eden dispatches `.subscribe()` as WebSocket transport. A parameter named `:subscribe` and a path such as `/subscription-status` do not have the reserved literal segment.

Custom HTTP methods require support from both Eden's client transport and the server runtime. In the pinned Elysia and Bun setup, the `M-SEARCH` example carries a JSON body through to the route handler. Bun's `Request` constructor changes `BREW` to `GET`, and its listener rejects raw `BREW` before the handler runs. See [project configuration](https://github.com/hesperia-js/hesperia/blob/main/packages/tooling/docs/project-configuration.md) for the tested runtime context.

The `create-hesperia` CLI defaults to the Elysia starter. Pass `--host elysia` to select it explicitly, or `--host none` to create the frontend starter without an Elysia host. When the flag is omitted in an interactive terminal, choose option 2 for no host.

The generated Elysia starter still opens on its counter page. It also provides the explicit server plugin configuration and a typed `src/client.ts` entry for route components to use; adding that client does not replace the starter page.

The starter's server loads `.hesperia/build` with `readBuild` from
`@hesperia/hosting`, then passes the captured record and Blob map to `createHost`.
The published browser build can be served without the application source tree.
See [project configuration](https://github.com/hesperia-js/hesperia/blob/main/packages/tooling/docs/project-configuration.md) for capture validation and
publication behavior.
