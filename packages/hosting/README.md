# @hesperia/hosting

Host a captured browser build through a Fetch request handler or use a native
server adapter for a target-bound server capture. This package verifies build
inventories and digests, then serves its document wrapper, managed assets, and
captured public files at the selected mount path. Use `createTargetedHost` with
an explicit browser/static, Node/fetch, Bun/Hono, Bun/H3, or Bun/Elysia target.
Workerd module-worker targets use the separate Worker package and preview
path. The Elysia and Workerd source profiles do not establish package
adoption or runtime qualification.

For browser/static resources, `close()` fences new requests and waits for
admitted response bodies to complete or be canceled. Callers must consume or
cancel those bodies. Repeated calls return the same completion promise. Native
resource shutdown has additional ownership requirements described below.

## Install

Install the prerelease in your server application:

```sh
bun add @hesperia/hosting@alpha
```

Build the Hesperia application with `hesperia build`. Use `hesperia preview` to
serve its completed target-bound production capture. An application created by
[create-hesperia](https://github.com/hesperia-js/hesperia/blob/main/packages/create-hesperia/README.md)
provides this as `bun run build`.

## Serve a legacy browser capture

For an existing outer-version-1 browser capture, load `.hesperia/build` from the
application root and connect its handler to Bun:

```ts
import { resolve } from "node:path";
import { createHost, readBuild } from "@hesperia/hosting";

const captured = await readBuild(resolve(".hesperia/build"));
const host = await createHost(captured, { mountURL: "/dashboard" });

Bun.serve({
  port: 3000,
  fetch(request) {
    return host.handle(request) ?? new Response("Not found", { status: 404 });
  },
});
```

Open `http://localhost:3000/dashboard` in a browser. Omitting `mountURL` uses the
build's saved mount. `createHost` validates the complete captured input before it
resolves; the resulting `handle(request)` is synchronous and returns `undefined`
for requests the application does not claim, allowing another handler to run.

`readBuild` loads a completed production build without the source tree. It rejects
missing or changed assets and symlinks in captured paths. For in-memory adapters,
pass `createHost` a `CapturedBuild`: either a `CapturedBrowserBuild` with its
managed-asset map, or a `CapturedPublicBuild` with separate managed-asset and
public-file maps.

Builds with public files use the version 2 hosting record and keep public-file
bytes in a separate map from managed assets. `createHost` serves each public file
at its exact mount-relative URL for GET and HEAD requests, with its captured bytes
and media type. Public files under `/assets/...` remain distinct from managed
assets under `/_hesperia/assets/...`. A public-file miss continues through the
existing HTML document fallback or backend fallthrough
policy; methods other than GET and HEAD remain available to the backend handler.
Builds with no public files retain the version 1 record format.

## Select the generated-resource directory

Set `generatedAssets` when constructing a host to select the directory referenced
by generated scripts and the native module credential mode:

```ts
const selection = {
  mountURL: "/dashboard",
  generatedAssets: {
    baseURL: "https://assets.example.com/release/",
    moduleCredentials: "anonymous",
  },
} as const;
const host = await createHost(captured, selection);
```

`baseURL` accepts an origin-relative pathname or an absolute HTTP(S) URL. URL
serialization normalizes the directory and appends a missing final slash.
Omission uses the selected application mount followed by `/_hesperia/`.
Relative paths, protocol-relative URLs, user information, query strings, and
fragments are rejected. The host captures nested settings before reading the
build and resolves them before asynchronous byte verification.

The frozen `host.generatedAssets` binding records the directory and coupled
credential modes. `anonymous` is the default and uses `same-origin` credentials;
`use-credentials` uses `include`. Generated module script elements carry an
explicit `crossorigin` attribute, and the startup wrapper passes the same
binding to browser startup. Server entries receive that binding in their render
context. Authored stylesheets, images, fonts, CSS subresources, and fetch calls
retain their own controls.

The application mount, route URLs, public files, and `host.mount.assetPath`
keep their existing meanings. To serve the generated directory from a provider,
connect `createGeneratedAssetHost(captured, selection)` at that provider:

```ts
import { createGeneratedAssetHost } from "@hesperia/hosting";

const generated = await createGeneratedAssetHost(captured, selection);

// Use this handler on the selected asset origin.
function serveGenerated(request: Request): Response {
  return generated.handle(request) ?? new Response("Not found", { status: 404 });
}
```

This handler serves only the regenerated `startup.js` wrapper and exact verified
managed assets beneath `assets/`. It leaves unknown paths unclaimed, including
application routes, public files, and private server artifacts. GET and HEAD
serve known resources; other methods return 405 for those exact resources.
An absolute URL root also requires the request origin to match. Server captures
validate their full private inventory without evaluating the server entry.
The selected provider owns its actual CORS, cookie, and cache policy.
For origin-relative generated directories, host construction rejects an exact
collision between a generated resource and a captured public URL. An absolute
URL directory does not imply an application origin, so deployments must check
any origin-specific collision when that origin is known.

## Serve a target-bound capture

Use `readTargetedBuild` for a completed outer-version-3 or outer-version-4 production capture. It
validates the selected target control and matching capture directories, then
verifies every present managed, public, and private inventory byte without
evaluating an application entry. It returns the complete validated
control/inventory wrapper for `createTargetedHost`; V4 also retains its explicit
resolved deployment. It does not convert legacy
captures or select a host profile. `readBuild` continues to read
outer-version-1 browser captures, while `readServerBuild` owns outer-version-2
server captures. The targeted reader
rejects both legacy shapes and Workerd captures. Reading a target-bound capture
validates its bytes but does not imply that a host can run it. `createTargetedHost`
checks profile availability and every captured server-page projection before
loading a native server entry.

Use `hesperia preview` for a Workerd module-worker capture. It requires a
completed outer-version-4 deployment capture and uses the separate Worker
package and preview owner. `createTargetedHost` remains the in-process path for
browser, Node, and Bun targets.

An outer-version-4 capture contains an unchanged V3 `control`, a version-1
`deployment` with the canonical effective `mountPathname` and resolved
`generatedAssets`, and the directories required by the inner hosting version.
All present directories must belong to the same capture. Reading this record
validates the resolved binding directly without applying raw option defaults.
Outer-version-3 records retain their legacy shape and behavior; reading one does
not add a deployment or upgrade its format.

```ts
import { resolve } from "node:path";
import { createTargetedHost, readTargetedBuild } from "@hesperia/hosting";

const captured = await readTargetedBuild(resolve(".hesperia/build"));
const resource = await createTargetedHost(captured);

try {
  if (resource.kind !== "browser") throw new TypeError("Expected browser/static hosting");

  const response = resource.host.handle(
    new Request(`http://localhost${resource.host.mount.pathname}`),
  );

  if (response?.body) await response.body.cancel();
} finally {
  await resource.close();
}
```

`createTargetedHost` admits browser/static, Node/fetch, Bun/Hono, Bun/H3, and
Bun/Elysia profiles. For a native target, it checks profile availability and every captured page projection
before loading the entry. The normal public `prepareBuild` path resolves route
constraints against the exact profile plans listed below, and `createTargetedHost`
rejects each captured page projection that the selected profile does not support.
The example calls the host directly. When embedding it in a listener, the caller
owns stopping that listener and closing the resource. Its `close()` call fences
new host requests synchronously, then waits for admitted response bodies to be
consumed or canceled. Consume or cancel those bodies before awaiting the close promise;
repeated calls return the same completion promise.

With a V4 capture, omitted overrides, `{}`, or settings whose values are
`undefined` retain the persisted deployment. A mount-only override changes the
application mount while retaining the saved generated-resource root and
credentials. An explicit `generatedAssets` object selects the complete new
binding at the effective mount: `{ generatedAssets: {} }` restores that mount's
default directory and anonymous mode; specifying only `moduleCredentials`
also uses that mount's default directory. Stored root and mode values are not
merged into an explicit selection. The capture's compiled control and artifact
maps remain unchanged. `createGeneratedAssetHost` accepts the same V4 wrapper
and follows these override rules, allowing an asset provider to consume the saved
resolved binding directly.

This host serves a browser startup wrapper; it does not render components on the
server or produce a static-file deployment. See
[mounts and generated assets](https://github.com/hesperia-js/hesperia/blob/main/packages/tooling/docs/project-configuration.md#application-mount-and-generated-assets)
for the capture format and URL rules. The
[Elysia integration](https://github.com/hesperia-js/hesperia/blob/main/packages/elysia/docs/elysia.md)
adds application routes and typed clients around the same hosting API.

## Host a captured server entry

An adapter that owns a server entry executor can call
`createHost(capturedServerBuild, selection, executor)`. This overload verifies
the private server-file inventory, loads the selected entry once, and returns an
`AsyncServerApplicationHost`. Its `handle(request)` returns a promise for a
response or `undefined`. Managed assets and public files retain their existing
GET and HEAD precedence before document requests reach the entry.

The executor receives the captured entry path and export name together with the
verified server-file map. It must return the actual entry with the captured
build identity. A document outcome supplies complete HTML; the host adds HTML
content type and UTF-8 content length when the outcome omits them. A raw-response
outcome preserves the original `Response` for GET. HEAD waits for cancellation
of a discarded body before returning its metadata without a body.

This executor interface does not establish native module or response-body
retirement. Generic execution through `createHost` does not admit a native
profile. Use `createTargetedHost` and a native adapter for a native target. The
native loader retains evaluated staging and rejects close when physical
ownership is unproved.

Progressive page captures use page-plan version 2 and require a complete
`progressivePolicy`. Version 1 retains complete delivery. The reader rejects a
missing policy, crossed delivery/version pair, or policy that differs from the
selected native profile. A progressive page returns a `progressive-document`
outcome containing its actual producer-created `Response`; a complete page
returns its assembled document. The host rejects a mismatch between the captured
delivery plan and the page outcome. A terminal raw response remains a separate
request action.

The immutable native policy has identity `hesperia.progressive/native/1`, revision

1. Its engineering defaults are 64 total boundary occurrences, 262,144 encoded
   bytes per boundary terminal, 1,048,576 pending wire bytes, 128 pending wire events,
   1,048,576 UTF-8 bytes per canonical JSON frame, 4,096 parsed nodes per fulfilled
   region, and 131,072 UTF-8 text/comment bytes per region. Encoded terminals include
   capture and descendant declarations. Shell and control frames count toward the
   wire queue. The browser separately applies the queue-byte value to its estimate
   of unconsumed carriers. These are independent checks, not measured workload
   limits or a bound on peak rendering and encoder memory. There is no public quota
   override or request-time delivery-mode fallback.

## Server loader data requests

A generated application with a selected backend can request matched server-loader
data during browser navigation. The captured Host descriptor carries the actual
build identity, complete checked loader programs, and a captured data entry.
Browser rendering can use that entry with an empty SSR page inventory; the Host
does not fabricate a server page or render the destination document to obtain its
data. Startup binds the capability only when the Host and browser route programs
and identities match. A pure standalone browser build does not gain a backend.

The Host classifies `application/vnd.hesperia.route-data+json;version=1` before
HTML-only request gating, then runs the checked root-to-leaf loader program once
with the original Request in its actual request/session lifetime. The transfer
contains `version: 1` and an ordinary `ResumeGraph` whose root is the complete
ordered list of `{ producingRouteId, value }` results. Encoding that population
once preserves shared references and cycles across loaders, along with supported
ordinary values such as `undefined`, special numbers, `bigint`, records, arrays,
`Date`, `Map`, and `Set`. An ordinary object shaped like a native text operation,
such as `{ type: "text", value: "hello" }`, remains ordinary data. Actual
framework render references, `Query`, `Feed`, and `Store` objects are not loader
values. The route-data representation carries ordinary data only.

A valid framework not-found or loader-failure response carries its 404 or 500
outcome to the browser. The loader failure retains the successful prefix and the
public error projection. A loader's terminal native `Response` remains separate,
with its own headers, status, body, and HEAD cancellation behavior.

Data applies the existing literal `route.headers` program. The Host preserves
authored cache directives, `Vary`, `ETag`, and `Last-Modified`, then adds
`Accept` to `Vary` for HTML/data representation separation. When the route
headers omit `ETag`, the Host hashes the serialized data bytes. It sets
`Content-Length` from those bytes. Conditional GET and HEAD responses use the
selected validators; HEAD preserves GET representation headers and length, while
304 and 412 responses have no body or content length. Native Fetch keeps its
default HTTP cache behavior. Omitted cache directives stay absent. Hosting adds
no TTL cache or forced cache policy. Browser route admission does not replace server authorization or make a shared response safe for cross-user reuse.

The later-navigation implementation and its authored checks still require native
and browser qualification. Initial SSR/resume behavior does not establish that
qualification. Arbitrary terminal-body presentation remains unspecified.

## Native profile contract

The profile resolver exposes five descriptor-specific capability sets for normal
build plan selection. Each set contains the same two hydrated SSR plans with
`client-remount` as the mismatch action. The delivery field distinguishes the
complete and progressive plans.

| Explicit target                                                | Captured cohort                 | Supported SSR route plans                                                                   | Adapter or preview path                                    |
| -------------------------------------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `{ version: 1, runtime: "node", profile: "fetch" }`            | Node 22.23.2                    | `ssr / hydrate / complete / client-remount`; `ssr / hydrate / progressive / client-remount` | `createNodeHostServer` or `createH3NodeHostServer`         |
| `{ version: 1, runtime: "bun", profile: "hono" }`              | Bun 1.4.4                       | `ssr / hydrate / complete / client-remount`; `ssr / hydrate / progressive / client-remount` | `createBunHostServer` with `createHonoBunNativeMiddleware` |
| `{ version: 1, runtime: "bun", profile: "h3" }`                | Bun 1.4.4                       | `ssr / hydrate / complete / client-remount`; `ssr / hydrate / progressive / client-remount` | `createBunHostServer` with `createH3BunNativeMiddleware`   |
| `{ version: 1, runtime: "bun", profile: "elysia" }`            | Bun 1.4.4 and Elysia 2.0.0-rc.1 | `ssr / hydrate / complete / client-remount`; `ssr / hydrate / progressive / client-remount` | `createElysiaBunHost`                                      |
| `{ version: 1, runtime: "workerd", profile: "module-worker" }` | Workerd 1.20261024.1            | `ssr / hydrate / complete / client-remount`; `ssr / hydrate / progressive / client-remount` | Separate Worker package and `hesperia preview`             |

The Node and Bun versions in the table identify the captured resolver policy.
The production and development server Hosts recognize the actual Node or Bun
executor separately. They preserve the target's package conditions and external
module contract when the executor family or version differs. The selected
framework and adapter requirements still apply, including Elysia `2.0.0-rc.1`.
Actual dependency loading, package-path checks, closure admission, requests and
retirement must succeed under the chosen executor. The baseline test profiles
pin Node `22.23.2` and Bun `1.4.4`; other executor cases remain unqualified.

Workerd preview requires `workerd@1.20261024.1` and the matching platform
package to be installed already. The current launcher supports Windows x64 and
Linux x64. Its module cohort pins compatibility date `2026-10-24`, flags
`no_nodejs_compat_v2` and `nodejs_als`, and externals `node:async_hooks` and
`node:util/types`. The generated configuration has one Worker service and no
Durable Object binding.

The Worker adapter returns the prepared response after recording the platform
handoff. It retains both the original response/body retirement and the original
request-scope retirement through the actual `ExecutionContext.waitUntil`. The
Fetch handler returns the handoff response without awaiting those retirements.
Hesperia joins its request, render, response-body, provider, and cleanup work. It
does not observe Workerd transport drain. The profile does not cover Durable
Object request ownership.

The four profiles with native HTTP adapter factories are Node/fetch, Bun/Hono,
Bun/H3, and Bun/Elysia. Workerd uses the same plans through its separate Worker
path.

`createTargetedHost` checks profile availability and every captured page projection
before native loading. Normal `prepareBuild` resolves route constraints against
the selected profile's exact plans.

All five profiles allow browser rendering for the selected client-remount
behavior. The route resolver prefers progressive delivery when the stream
constraint is optional and the plans differ only by delivery. A required stream
selects the progressive plan. A forbidden stream selects the complete plan. A
different producer, activation, or mismatch action is not inferred; unresolved
candidate plans remain ambiguous.

The Bun/H3 target uses the distinct descriptor `hesperia.target/bun-h3/1`,
revision 1, with the `bun-captured-esm-v1` ABI. It supports request-time SSR
plans only. It has no static-provider or SSG capability. Sharing the Bun ESM
ABI does not select Elysia for H3 or give H3 Hono static-generation capability.

The Bun/Elysia target uses the distinct descriptor `hesperia.target/bun-elysia/1`,
revision 1, with the `bun-captured-esm-v1` ABI. It supports the complete and
progressive SSR hydration plans in the table. It does not inherit Bun/Hono's
static-generation plan.

The descriptor identity selects the profile. The production and development
Node/Bun server loaders validate the captured policy and complete ESM module
closure before importing the entry. The captured runtime version remains part
of that policy; it is not an equality requirement for the executing process.
Actual package resolution, native dependencies, module identity and ownership
checks remain in force, and their original failures propagate.

The unsealed Bun/Hono static loader still requires actual Bun `1.4.4`. Workerd
preview requires its pinned runtime and platform package, and a Workerd target
has no Bun development SSR capture path. Native gRPC retains its separate
exact-Node-version check when a channel call starts. Changing the target does
not select or launch another executable. The development CLI still runs under
Bun; a separate application-runtime selector and successful-executor reporting
are not implemented. The Workerd profile also allows browser rendering with the
selected client-remount behavior. These source profile facts do not establish
runtime qualification or Durable Object support.

H3 `2.0.8` also publishes a Workerd package entry. That entry does not establish
Hesperia's Workerd platform-handoff or entrypoint qualification. Hesperia's
Workerd target uses its separate verified Worker package and preview path
described above.

The current route and lifecycle limits remain in force:

- Matched server loaders run from root to leaf with the original Request. A loader
  failure before commitment selects the nearest eligible declared `+error` view
  with HTTP 500; a throwing error view continues outward to the built-in root
  fallback. Successful empty authored output handles the failure.
- An unmatched page request selects an applicable declared `+not-found` view with
  HTTP 404 and runs only its root-to-boundary loader chain. With no applicable
  view, contained hosting leaves the request to the backend and standalone
  hosting returns its default 404.
- Loading views use the nearest `+loading` module on the selected route chain.
- Resume rejects `qualified-behavior` callback closures without executable
  closure evidence.
- Entry drain rejects when no evaluated application retirement owner exists.
  `close()` must not report successful physical retirement without that owner.
- Bun/Hono uses a same-use forwarding response to retain the original response
  and observe the final framework response. A final body already locked by
  another consumer remains unowned, and detached work inside a stream source
  remains outside the adapter's proof.
- Bun/H3 passes its projected response through H3. The Hosting-owned Bun Fetch
  callback observes the final response and body while the original Host response
  and body remain separately owned.

These limits do not select another target or delivery mode. Source admission is
not evidence of a qualified native run.

## Native HTTP adapters

The `@hesperia/hosting/node` entry point provides
`createNodeHostServer(resource, options?)`. It returns an unlistened native
`node:http` server and a cached `close()` operation. Call `server.listen()` with
the application's bind configuration. Response bodies stream through the
original reader with Node writable backpressure. Close fences new requests and
joins body delivery or cancellation, inbound and outbound cleanup, server
shutdown, and the targeted resource.

The `@hesperia/hosting/h3/node` entry point exports
`createH3NodeHostServer(resource, app, options?)`. It registers middleware at
the current H3 `app.use` position and returns an unlistened plain Node HTTP
server. H3 runs its normal response processing before the Hosting writer sends
the final response. The [native framework guide](docs/native-framework-adapters.md)
covers request and shutdown ownership.

The `@hesperia/hosting/express/node` entry point provides
`createExpressHostServer(resource, app, options?)`. It adds Hosting middleware to
`app` where you call the factory, then returns an unlistened Node server with the
same cached `close()` operation. Call the factory before body parsers and backend
routes when Hosting should receive requests first. A Host miss calls Express's
`next()` with the original request and response. Hosting does not drain or destroy
an unread request body before handoff. After Express closes the response, the adapter
finishes inbound cleanup. Host failures enter Express's error middleware through
`next(error)`. The adapter accepts Express's callable application and `app.use`
interface; your application supplies Express itself. The adapter wraps non-`Error`
failures with an `Error` cause when it enters Express, while
`close()` retains the original failure value. Use the application only with the server returned
by the factory.

The `@hesperia/hosting/fastify/node`, `@hesperia/hosting/nest/express` and
`@hesperia/hosting/nest/fastify` entry points attach Hosting to the framework's
actual Node server. The [native framework guide](docs/native-framework-adapters.md)
shows registration, startup and shutdown. Nest requires its normal lifecycle
provider registration before application creation and attachment before
initialization.

The `@hesperia/hosting/elysia/bun` entry point provides
`createElysiaBunHost(resource, app)` for the actual Elysia 2 application. Attach
before `app.listen()`. The integration retains Elysia's stock listener and stop
method, uses its public Fetch/request hooks and borrowed-response mapping, and
returns a separate cached `close()` operation. The [native framework guide](docs/native-framework-adapters.md)
covers the post-quiescence join and supported native request path.

The `@hesperia/hosting/bun` entry point provides
`createBunHostServer(resource, options?)`. It starts a native `Bun.serve` server.
Omit `options.fetch` to dispatch Hosting directly, or supply the selected
framework's Fetch handler. The `@hesperia/hosting/hono/bun` entry point provides
`createHonoBunNativeMiddleware(resource)` for Hono's `app.use` chain. It passes
the original Hono request into Hosting. For a claimed response, it installs a
private forwarding response in Hono's context, then returns the response selected
by Hono's context setter. The Runtime retains the original Host response and
body, while the Bun Fetch callback observes Hono's final response and preserves
its status, headers, and separate `Set-Cookie` values. This does not merge route
headers. The middleware calls `next()` on a miss. Install it before middleware
that finalizes a response or replaces its body.

The `@hesperia/hosting/h3/bun` entry point exports
`createH3BunNativeMiddleware(resource)`. Install it in an H3 app, then pass
`app.fetch` to `createBunHostServer`. The real Bun Fetch callback observes H3's
final response and body. The [native framework guide](docs/native-framework-adapters.md)
covers request and shutdown ownership.

The Bun Fetch handler receives the original Request and actual native server as
its two arguments. For additional Hono bindings, pass them through the
application's `app.fetch(request, bindings)` call and include the native server
there.

Bun exposes a server-wide shutdown operation rather than a per-response normal
completion promise. Its adapter publishes response headers promptly and retains
actual server cleanup separately from original producer and body work. Call the
adapter's `close()` to join those lifetimes. Calling the native server's stop
method alone does not retire the targeted resource.

These adapters require a native server resource with its genuine loaded Runtime
request owner. The Node and Bun profiles above supply their listed build route
plans, but the runtime checks and source policy do not establish a qualified
native run. Entry close remains fail-closed without the application retirement owner.
A returned Response, body EOF, completed cancellation, or stopped listener
alone does not permit evaluated staging to be removed.

The H3 adapters use the optional peer `h3@2.0.8`. The Node adapter also
imports `srvx/node` directly through optional peer `srvx@1.0.6`. Those exact
versions define the selected source profile; other versions remain unqualified.

## License

See the [license notice](https://github.com/hesperia-js/hesperia/blob/main/LICENSE),
[MPL-2.0 text](https://github.com/hesperia-js/hesperia/blob/main/COPYING), and
[commercial terms](https://github.com/hesperia-js/hesperia/blob/main/LICENSE-COMMERCIAL.md).
