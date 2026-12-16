# Native framework adapters

These entry points connect a loaded Hosting resource to framework request handling on Node or Bun. Your application supplies Fastify, Nest, H3, or Elysia where the adapter supports it.

Fastify and Nest use their Node servers. H3 uses an unlistened Node server or the Hosting-owned Bun listener. Elysia uses its stock Bun listener.

Create the resource with `readTargetedBuild` and `createTargetedHost`, then require `resource.kind === "server"`. Use the same resource for the adapter and its captured application. The existing Node/fetch runtime and route-plan checks still apply.

## Encoding failures after a disconnect

A browser can disconnect while the server is encoding a progressive response. If the encoder then fails, the Node and Bun adapters publish the original error once on the `hesperia.server.late-encoding` diagnostics channel. Your application can forward it to a logger or tracing system.

```ts
import { channel } from "node:diagnostics_channel";

const lateEncoding = channel("hesperia.server.late-encoding");
const report = (message: unknown) => {
  const { error } = message as { error: unknown };

  console.error("Progressive response encoding failed after disconnect", error);
};

lateEncoding.subscribe(report);
```

Register once at server startup. Call `lateEncoding.unsubscribe(report)` when the application stops collecting diagnostics. Keep the subscriber synchronous and handle errors inside it. On Workerd the generated request handler registers a separate `waitUntil` task for this failure. Cleanup still waits for the original work and reports its own failures separately.

## Fastify

`@hesperia/hosting/fastify/node` exports `createFastifyHost(resource, app)`. Call it on the root Fastify instance before `ready()` or `listen()`:

```ts
import Fastify from "fastify";
import { createFastifyHost } from "@hesperia/hosting/fastify/node";

const app = Fastify({ logger: true });
const hosting = createFastifyHost(resource, app);

app.post("/api/items", async (request) => ({ received: request.body }));

await app.listen({ host: "127.0.0.1", port: 3000 });

// Stop Fastify and join the Hosting resource's original cleanup.
await hosting.close();
```

The root `onRequest` hook runs before Fastify parses the body. A Hosting miss continues with the same native request and unread body. A claimed response uses `reply.hijack()` before the shared Node writer sends its original status, headers and enrolled body. Fastify's remaining route handler does not send another response. Errors before takeover enter Fastify's error path; failures after takeover remain part of response and close cleanup.

Fastify owns its native options, startup and shutdown. Use `app.listen()`; do not start the raw server separately. Both `app.close()` and `hosting.close()` run the framework hooks. The Hosting wrapper caches its own close promise and retains the original framework and Hosting cleanup outcomes.

## Nest with Express

`@hesperia/hosting/nest/express` exports `createNestExpressHost(resource, adapter)`. Supply the actual Express platform adapter that you will pass to Nest. Register the returned provider before creating the application, then attach the returned app before initialization or listening:

```ts
import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { ExpressAdapter } from "@nestjs/platform-express";
import { createNestExpressHost } from "@hesperia/hosting/nest/express";
import { AppModule } from "./app.module.js";

const adapter = new ExpressAdapter();
const hosting = createNestExpressHost(resource, adapter);

@Module({ imports: [AppModule], providers: [hosting.provider] })
class HostedAppModule {}

const app = await NestFactory.create(HostedAppModule, adapter);
hosting.attach(app);

app.enableShutdownHooks();
await app.listen(3000, "127.0.0.1");

await hosting.close();
```

The provider is a normal Nest value provider. The same lifecycle owner is used for registration, attachment and close. Nest has already created its HTTP server when `NestFactory.create` returns; `attach` verifies that app, adapter and server refer to those same objects.

Attach before `app.init()` or `app.listen()`. Hosting installs additive Express middleware before Nest's parser and route initialization. A miss calls the native continuation with the same request and response. Do not call `createExpressHostServer` on the Nest app: that factory owns a separate Node listener.

## Nest with Fastify

`@hesperia/hosting/nest/fastify` exports `createNestFastifyHost(resource, adapter)`. The provider and attachment sequence is the same, using an explicit Fastify platform:

```ts
import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { FastifyAdapter } from "@nestjs/platform-fastify";
import { createNestFastifyHost } from "@hesperia/hosting/nest/fastify";
import { AppModule } from "./app.module.js";

const adapter = new FastifyAdapter({ logger: true });
const hosting = createNestFastifyHost(resource, adapter);

@Module({ imports: [AppModule], providers: [hosting.provider] })
class HostedAppModule {}

const app = await NestFactory.create(HostedAppModule, adapter);
hosting.attach(app);

app.enableShutdownHooks();
await app.listen({ host: "127.0.0.1", port: 3000 });

await hosting.close();
```

This integration uses that adapter's actual Fastify instance and raw server. Its additive `onRequest` hook preserves the native body parser on a miss and hijacks only a claimed Hosting response. It does not replace Nest instrumentation hooks or infer the HTTP platform from Nest's default.

## H3 on Node

Use `@hesperia/hosting/h3/node` to connect an H3 app to the Node/fetch resource.
The entry point exports
`createH3NodeHostServer(resource, app, options?)`. The factory registers
Hosting middleware at its current position in the H3 `use` chain. The optional
`options` argument uses `node:http.ServerOptions`. The factory returns the actual
unlistened plain Node HTTP server and the cached `close()` operation.

`resource` below is the loaded server resource described above:

```ts
import { H3 } from "h3";
import { createH3NodeHostServer } from "@hesperia/hosting/h3/node";

const app = new H3();
const hosting = createH3NodeHostServer(resource, app);
hosting.server.listen(3000);
```

Call the factory where Hosting should run in the H3 chain. Earlier H3
middleware can change the event's Headers and URL. The adapter reads those
current values, including the URL pathname and search, when it creates Hosting's
Request from the attached native pair. That attachment retains the actual
`IncomingMessage` and `ServerResponse` pair by identity. Loaders receive the
attachment-created Hosting Request, not H3's separate srvx `event.req` object.
The Hosting signal follows native-pair ownership. The adapter does not treat
H3's request signal as the same signal.

A Host miss advances H3 through its real `next()` result. A Host response returns
through H3's ordinary after-next middleware, response preparation, and
`onResponse`. The Node writer sends the final Response after the actual H3 fetch
invocation returns. The original Host response, its delivery identity, the final
Response and its body, and the pending invocation remain separately associated.
H3 middleware can replace or consume a response body, so the writer uses the
actual final Response body.

The actual native pair remains the authority for writes, cancellation,
response completion, and inbound cleanup. The adapter retains the original Host
response and its delivery identity. It associates H3's final Response and body
with the pending `app.fetch` invocation separately. Producer work, response-body
retirement, request-scope retirement, and native transport drain remain separate.
The cached `close()` joins the operation and its cleanup. H3 `onDispose` provides
lifecycle observation; it does not establish producer retirement or server drain.

Call `await hosting.close()` from the application's shutdown path. The cached
operation fences new Hosting requests and joins native delivery and resource
cleanup.

This factory creates a new plain Node HTTP server. It does not attach Hosting
to an already-listening server. HTTPS and HTTP/2 are outside this adapter.

## H3 on Bun

Use `@hesperia/hosting/h3/bun` to install
`createH3BunNativeMiddleware(resource)` in H3's `app.use` chain. Run the H3 fetch
handler through Hosting's actual Bun server:

```ts
import { H3 } from "h3";
import { createBunHostServer } from "@hesperia/hosting/bun";
import { createH3BunNativeMiddleware } from "@hesperia/hosting/h3/bun";

const app = new H3();
app.use(createH3BunNativeMiddleware(resource));
const hosting = await createBunHostServer(resource, {
  fetch: app.fetch,
  port: 3000,
});
```

Hosting passes its Bun callback's actual Request to H3. H3's `event.req` keeps
that same object. Hesperia matches the original request URL against the captured
mount configuration. H3's `event.url` is a separate parsed and canonicalized
routing view. Changing only `event.url.pathname` can change H3 routing on a Host
miss. It does not change `event.req.url` or the URL Hesperia uses for its Host
match and loader Request. On a miss, the middleware returns H3's real `next()`
result.
On a claim, it returns the projected Response. H3 completes its normal response
processing, and the outer Bun callback observes the final Response and body.
H3's `event.res` carries response metadata. The middleware returns a Response
through H3's normal path.

The original Host response and body remain separate from the final H3 response
and body. The adapter retains and awaits the original `server.stop(false)` operation
as native transport drain. The cached `close()` joins that drain and Hosting
resource cleanup. Producer work, body retirement, and request-scope retirement
remain separate. H3 `onDispose` observes H3 cleanup; it does not replace the
Hosting close operation or prove transport drain.

Call `await hosting.close()` from the application's shutdown path. It awaits
the native transport drain and Hosting resource cleanup. Calling
`hosting.server.stop(false)` directly bypasses that join.

This integration uses H3's `app.fetch` through Hosting's Bun listener. It does not
provide the optional srvx Bun `runtime.bun.server` or `waitUntil` values. The
integration owns its listener through `createBunHostServer` and does not attach
H3 to an existing Bun server.

## H3 package versions

Install `h3@2.0.8` when you use either H3 entry point. Install `srvx@1.0.6`
for the Node adapter, which imports `srvx/node` directly. These peers are
optional for applications that use other Hosting adapters. Other H3 and srvx
versions remain unqualified.

H3's Workerd export does not qualify Hesperia's Workerd entrypoint. Hesperia's
module-worker path uses a separate package and preview resolver. Installed runtime
qualification remains unrun. The path does not prove native transport drain or
Durable Object request ownership.

## Elysia on Bun

`@hesperia/hosting/elysia/bun` exports `createElysiaBunHost(resource, app)`.
Install Elysia `2.0.0-rc.1` in the application and attach the adapter before
`app.listen()`. Load the resource from a captured `bun/elysia` build running on
Bun `1.4.4`.

```ts
import { Elysia } from "elysia";
import { createElysiaBunHost } from "@hesperia/hosting/elysia/bun";

const app = new Elysia().post("/api/items", ({ body }) => ({ received: body }));
const hosting = createElysiaBunHost(resource, app);

app.listen({ hostname: "127.0.0.1", port: 3000 });

await hosting.close();
```

The adapter uses Elysia's public Fetch wrapper and request hook. It keeps the
original Request and Runtime request use. On a Host response, it projects the
response and returns it through Elysia's public borrowed-response mapping. The
same native Fetch use observes the final mapped Response, while Runtime retains
the original Host response and body. On a miss, the request continues through
Elysia so its parser receives the body. Native routes outside the Hesperia mount
remain Elysia-owned.

Elysia owns its listener, server options, routes, and stop method. Start the
application with stock `app.listen()`. Direct `app.handle()` and `app.fetch()`
calls do not supply the native callback contract. The adapter's `server` getter
follows `app.server`, but Elysia clears that property when shutdown starts,
before native quiescence completes. The getter does not acknowledge retirement.

After Bun stops accepting requests and reaches quiescence, Elysia calls the
registered `onStop` hook. The adapter observes native drain there, then joins
the same Host close. The complete `app.stop()` operation stays outside that
drain so the hook does not wait on itself. `hosting.close()` caches its Promise
and retains the stop operation it starts plus Host cleanup. If an external
`app.stop()` rejects before `onStop`, the external caller owns that rejection.
Elysia has no separate public failure hook that lets Hosting observe the Promise.

The profile supports complete and progressive SSR with hydration. It does not
inherit Bun/Hono's static-generation plan. Progressive delivery keeps producer
and body work separate from native response completion. Call `hosting.close()`
to join cleanup after cancellation or failure.

This describes the selected source contract. Installed Elysia qualification
remains unrun. The selected cancellation case covers an abort before response
publication; it does not claim delayed cancellation after a progressive chunk.

## Nest shutdown ownership

Keep the lifecycle provider registered for the whole application lifetime. Its `beforeApplicationShutdown` hook fences Hosting and starts the original resource close without awaiting the native server drain. Nest then disposes its HTTP platform. The provider's `onApplicationShutdown` hook joins the same Hosting close after that native boundary. Awaiting server-dependent Hosting retirement in the earlier hook would prevent Nest from reaching its own HTTP close.

Call `hosting.close()` when the caller needs both framework and Hosting cleanup failures. It keeps the original framework close separate from the original Hosting close and returns the same cached wrapper promise on repeated calls. It never patches `app.close()`.

Direct `app.close()` follows Nest's native lifecycle error policy. In the selected Nest 12 profile, provider-hook rejections are logged by Nest rather than becoming an `app.close()` rejection. The provider still waits for Hosting cleanup; `hosting.close()` separately retains that original cleanup failure. Signal-based Nest shutdown requires `enableShutdownHooks()`; explicit `app.close()` runs the normal shutdown sequence without that option.

A response return, body EOF or closed socket does not prove Runtime retirement. Close joins the actual native request cleanup and the loaded Runtime's original request/body/scope retirement. If native close fails while a real request or server cleanup remains unresolved, that work remains owned; the adapter does not substitute a fulfilled completion result or force a successful close.

## Package and profile checks

Use each concrete package subpath shown above. Generic Hosting imports have no unconditional Fastify or Nest runtime dependency. The framework objects come from your application's installed packages.

The source qualification candidates are Node `22.23.2` with Fastify `5.12.4`,
Nest `12.0.3`, or Express `5.2.1`. The Node H3 profile uses H3 `2.0.8` and
srvx `1.0.6`. The Bun H3 profile uses H3 `2.0.8` on Bun `1.4.4`. Bun/Elysia
uses Elysia `2.0.0-rc.1` on Bun `1.4.4`. These versions identify specific
test combinations, not broad compatibility ranges. Profile admission and
source typing do not establish installed native qualification. Keep actual
runtime, package-resolution, request and response identity, and cleanup results
for each run.
