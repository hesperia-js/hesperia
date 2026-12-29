# Project configuration and plugins

Put compiler and build settings in `hesperia.config.ts` or `hesperia.config.json` at the application root. Use one file; having both is an error. JSON supports data-only settings. TypeScript also supports ordered plugin instances. An empty JSON file is invalid; `{}` selects the defaults.

`app.config.ts` has a different job: it configures the running application. Neither file is bundled into the browser merely because it exists.

```ts
// hesperia.config.ts
import { defineConfig } from "@hesperia/tooling";

export default defineConfig({
  allowUnsafeHTML: false,
  allowUnsafeEmbed: false,
  mountURL: "/",
  resolutionOverrides: { browser: {} },
  public: { SITE_NAME: "Example", FLAGS: { search: true } },
  plugins: [],
});
```

The defaults are `allowUnsafeHTML: false`, `allowUnsafeEmbed: false`, `mountURL: "/"`, `developmentRuntime: "bun"`, and an empty `resolutionOverrides.browser` map. Unknown settings fail validation. Browser resolution overrides match exact import names and are checked as browser code after replacement. See [getting started](https://github.com/hesperia-js/hesperia/blob/main/docs/getting-started.md) for an override example and [environment values](https://github.com/hesperia-js/hesperia/blob/main/packages/hesperia/docs/env.md) for environment loading and exposure rules.

## Development runtime

`developmentRuntime` declares the runtime that development preparation requests. It accepts `"bun"` or `"deployment"` in TypeScript and JSON configuration. Omission or TypeScript `undefined` resolves to `"bun"`.

The reader validates an own data property without invoking its getter or coercing its value. A runtime declaration alone does not choose or prove a compatible target and profile. Development preparation must resolve those inputs and reject unsupported combinations before host startup. For TypeScript configuration, source capture retains the configuration file bytes; evaluated module bytes and transitive imports remain unobserved.

## Production targets

Declare `target` in `hesperia.config.ts` or `hesperia.config.json` before a new
production build. For a browser/static build, use
`{ version: 1, runtime: "browser", profile: "static" }`. The build captures
filesystem pages, managed assets, and public files. Browser/static preview
returns a 404 for unmatched document requests.

Use `readBuild` and `createHost` from `@hesperia/hosting` to serve an existing
legacy browser build record.

## Native Bun/H3 target

Set the H3 target to capture a Bun server application:

```json
{ "target": { "version": 1, "runtime": "bun", "profile": "h3" } }
```

The target uses descriptor `hesperia.target/bun-h3/1`, revision 1, and the
`bun-captured-esm-v1` ABI. It selects the H3 request-time SSR plans. The H3
profile has no static-provider or SSG capability. On Node, use the existing
`{ version: 1, runtime: "node", profile: "fetch" }` target with
`createH3NodeHostServer`. The [native framework guide](../../hosting/docs/native-framework-adapters.md)
shows both H3 adapters.

Development uses `developmentRuntime: "bun"`, which is also the default. Tooling
captures H3 under the selected target's Bun ESM resolver and preserves
development-output compatibility. The generic Bun development listener remains
in use. It does not create an H3 app or exercise the H3 middleware request path.
To run that path, pass an H3 app's `fetch` handler to `createBunHostServer` with
`createH3BunNativeMiddleware`.

## Channel project defaults

Use `channels` to declare project fallbacks for channel sends:

```ts
export default defineConfig({
  channels: { sendTimeoutMs: 12000, maxPendingSends: 32 },
});
```

| Setting           | Built-in value       | Accepted values                                             |
| ----------------- | -------------------- | ----------------------------------------------------------- |
| `sendTimeoutMs`   | `10000` milliseconds | Finite positive numbers, including fractional milliseconds. |
| `maxPendingSends` | `64`                 | Positive safe integers.                                     |

Omitting `channels` or either field uses the corresponding built-in value. TypeScript `undefined` has the same effect. Supplied numeric values must satisfy the table. Within `channels`, unknown own string or symbol keys are invalid. The `channels` property and its settings must be own data properties; validation does not invoke getters.

The configuration reader returns a complete, frozen `channelDefaults` pair. It captures those values independently of the authored object and includes built-ins when no project configuration exists. Generated project policy carries the resolved pair to each compiled root. A channel declaration's defaults take precedence over project defaults, and an explicit send timeout takes precedence over the declaration. Standalone operations skip the project layer.

These settings describe the project policy data. They do not select a transport, register a channel or establish deployment support for channel dispatch.

## Invalidation budgets

Use `invalidation` to configure the four project-wide invalidation durations:

```ts
export default defineConfig({
  invalidation: {
    initialDeadlineMs: 30000,
    recoveryAttemptMs: 30000,
    recoveryAdmissionRetentionMs: 86400000,
    latestLookupGraceMs: 3600000,
  },
});
```

| Setting                        | Default in milliseconds | Accepted values                            |
| ------------------------------ | ----------------------- | ------------------------------------------ |
| `initialDeadlineMs`            | `30000`                 | Positive safe integers.                    |
| `recoveryAttemptMs`            | `30000`                 | Positive safe integers.                    |
| `recoveryAdmissionRetentionMs` | `86400000`              | Positive safe integers.                    |
| `latestLookupGraceMs`          | `3600000`               | Nonnegative safe integers, including zero. |

Omitting `invalidation` or any field uses the corresponding framework default. TypeScript `undefined` has the same effect. Unknown own string or symbol keys reject. The object and its fields must be own data properties; validation does not invoke their getters or coerce values.

The initial deadline starts at acceptance and covers that attempt's required work. A recovery attempt uses its own shared deadline. Recovery retention starts at the original invalidation's acceptance. Latest-result lookup ends at the later of original retention expiry or the latest settlement plus lookup grace. These settings have no page or call overrides. Reads, replay, joins, and recovery do not reset the original clocks.

Tooling copies and freezes the resolved values before unrelated configuration getters run. Native captures retain the authored overrides, resolved policy, configuration source observation, and the actual JSON preimage used for the build's base identity. TypeScript configuration still has unobserved evaluated module bytes and an uncaptured transitive import graph. Captured policy does not establish provider execution or completion.

## Regeneration settings

Project configuration and a StaticPage route can each supply `regeneration`:

```ts
export default defineConfig({
  regeneration: { deadlineMs: 60_000, publicationRetryLimit: 3 },
});
```

A StaticPage route can override either field independently:

```ts
import { route } from "hesperia/routing";

export default route({ regeneration: { publicationRetryLimit: 0 } });
```

`deadlineMs` must be a positive safe integer in milliseconds. `publicationRetryLimit`
counts additional publication attempts after the first and must be a nonnegative safe
integer. Zero disables retries. Each field independently inherits from the page, then
the project, then the framework. The framework values are 60,000 ms and three additional
attempts. Omitted fields and TypeScript `undefined` inherit. Unknown fields, symbols,
accessors, and invalid values reject. The group and its values must be own data properties.

The project and route readers capture authored settings. Resolving and binding them to a
provider revision, and executing the regeneration path, remain unimplemented.

## Static freshness settings

The project configuration accepts a freshness choice and a stale retention limit. This example uses a one-minute limit:

```ts
export default defineConfig({
  freshness: "retain",
  staleRetentionMs: 60_000,
});
```

`freshness` accepts `"revoke"` or `"retain"`. Omission selects `"revoke"`.
`staleRetentionMs`, when supplied, must be a positive safe integer in milliseconds.
TypeScript `undefined` has the same effect as omission for either setting.
There is no default retention duration. A `"retain"` choice requires an applicable
limit, which can come from the project or the page. You can provide a project limit
while using the `"revoke"` default; Tooling keeps
the limit for an operation that explicitly selects retention. Both settings must
be own data properties. The reader does not invoke their getters or coerce values.

The captured policy is available to the configured native policy path. Capturing
it does not establish a working invalidation producer or page-level policy
selection. The group policy contract calls for one freshness mode and a separate
applicable retention limit for each affected page. Group completion covers selector
activation and required provider purge; it does not establish that every matching
page has a retention limit. A matched page without a page or project limit requires
an actionable setup error, while a valid fresh generation can still succeed.
Binding those settings to the original operation and delivering that page error are
not yet implemented.

## Server data-binding supplier

`serverDataBinding` selects the server-only module that exports `dataBindingForRequest`:

```ts
export default defineConfig({
  serverDataBinding: "./src/server-data-binding.ts",
});
```

The setting is an optional, nonempty module specifier. Omission or `undefined` selects no supplier. The configuration reader captures an own data property without invoking accessors, preserves its string value and does not import the selected module. Empty or whitespace-only strings, embedded null characters and non-string values are invalid.

The declared server target's producer owns module resolution, private-closure capture and validation of the named export. The specifier and executable supplier stay outside generated browser configuration. A configuration value alone does not implement the request supplier path or make a production target available.

## Static page generation

Set the production target to Bun/Hono:

```json
{ "target": { "version": 1, "runtime": "bun", "profile": "hono" } }
```

An eligible `+route.ts` may declare an async `entries` callback. The finite path documented here covers a page's own callback when no ancestor route declares `entries`. Tooling captures and runs that callback once in the checked static build. Parent and child `entries` callback combinations remain unspecified here. Each callback returns a finite dense array of rows.

Each row has three separate records:

- `params` supplies the concrete path parameters for that route pattern.
- `search` supplies URL string values for the generated request. Repeated query values use string arrays.
- `inputs` supplies values that the page receives through the readonly `StaticPage.Props` type.

For example, a route at `src/routes/posts/[slug]/+route.ts` can return:

```ts
import { route } from "hesperia/routing";

export default route({
  render: {
    clientRender: "forbidden",
    ssr: "forbidden",
    stream: "forbidden",
    ssg: "required",
    hydration: "forbidden",
  },
  entries: async () => [
    {
      params: { slug: "welcome" },
      search: { tab: "intro" },
      inputs: { locale: "en" },
    },
  ],
});
```

The page receives path parameters and inputs through `StaticPage.Props`:

```tsx
import type { StaticPage } from "hesperia";

export default function Page(
  props: StaticPage.Props<"/posts/[slug]", { readonly locale: string }>,
) {
  return (
    <main>
      {props.params.slug}:{props.inputs.locale}
    </main>
  );
}
```

The `inputs` member is readonly in `StaticPage.Props`. This is a compile-time contract. Tooling carries the admitted input graph into the page and preserves its property descriptors, aliases, prototypes, and extensibility. Tooling does not freeze input records at runtime. Authored frozen or nonextensible roots retain those states.

`StaticPage.Props` has no query accessor. Search values form the generated URL; pass values the page needs through `inputs`. Optional `[[slug]]` parameters can be absent from a row. Rest parameters such as `[...parts]` use string arrays.

Multiple generated variants can share a pathname when their resolved inputs differ. A page's `inputs` declaration selects values from query parameters, request headers, or cookies; its schema, when present, validates and transforms the extracted values before variant selection. Route parameters and resolved inputs identify the selected variant. See [static page props](../../../docs/page-props.md#static-pages).

A declared callback may return `[]`. A bare `async () => []` is valid and preserves unresolved callback search and input dimensions. It produces no page record or static file for its route. `StaticPage.Props` and the callback return type provide separate type evidence. An annotation is not required to accept zero rows. When every selected page route declares `entries` and each callback returns `[]`, the build can retain its private qualification while publishing empty static page and file inventories.

For a page route with no `entries` callback on its route chain, Tooling creates one implicit empty row only when the route has no path parameters and native checking proves its search and input dimensions are closed and empty. An absent callback differs from an explicit callback that returns `[]` and does not by itself prove those dimensions.

Matched `load` callbacks run in root-to-leaf order for each generated instance. They receive the matched parameters and resolved inputs without a Fetch `Request`; successful ordinary results are available through `routeData`. A terminal `Response` retains its status, status text, headers, and body as the generated outcome. Literal route headers apply to generated documents in root-to-leaf order; terminal responses keep their own headers. Hosting merges the request header and cookie input dimensions into document `Vary`. An authored terminal response retains its own `Vary` and cache policy.

The standalone producer currently rejects a configured server Data binding; Data-associated generation and adoption remain to be implemented and qualified. This restriction concerns the Hesperia Data environment, not whether an ordinary loader result came from a database. The captured markup-resource population must be empty. Configured publication and Cloudflare static entries use separate paths.

Tooling returns generated output in a separate `staticFiles` map. Its keys use `pages/<variantId>.html`. Hosting metadata records each route, variant, pathname, file path, and exact body digest; a terminal response also retains its response metadata. `writeBuild` stores the bytes in the capture's static directory, and `@hesperia/hosting` `readTargetedBuild` reads the records and bytes back. A targeted static host selects the generated variant for an incoming request. For a hydrated static page, the generated resume carrier adopts the delivered document without rerunning its loaders.

## Application mount and generated assets

`mountURL` is the application's path prefix, such as `/dashboard`. It must be a pathname on the serving origin, without a query or fragment. The build saves its canonical value with the browser asset inventory. At the root mount, Hesperia serves its startup wrapper and generated assets under `/_hesperia/`; at `/dashboard`, that namespace is `/dashboard/_hesperia/`. Route navigation uses the same mount prefix. See [routing](https://github.com/hesperia-js/hesperia/blob/main/docs/routing.md) for the author-facing navigation behavior.

The `@hesperia/hosting` package exposes `createHost` for a Fetch-based server adapter. Pass the captured build's `hosting` record and `files` map, which must contain exactly the recorded `/assets/...` Blobs. A host selection can place the same captured build at another mount without recompiling it:

```ts
import { createHost } from "@hesperia/hosting";

const host = await createHost({ hosting, files }, { mountURL: "/dashboard" });
```

`createHost` checks the record, asset map, and digests before resolving; invalid input rejects without a usable host. After it resolves, `host.handle(request)` is synchronous. It returns a `Response` for claimed document and managed-asset requests, or `undefined` for unclaimed requests. The wrapper imports the captured startup asset and starts the application at the selected mount. The production build record and raw project files are not served as routes; generated source maps remain in the asset inventory.

Filesystem adapters can load a published production build through `readBuild`:

```ts
import { resolve } from "node:path";
import { createHost, readBuild } from "@hesperia/hosting";

const captured = await readBuild(resolve(".hesperia/build"));
const host = await createHost(captured, { mountURL: "/dashboard" });
```

`readBuild` needs only the build directory. It checks the production record, complete asset inventory, and byte digests, and rejects symlinks in the captured paths. An interrupted read retries only when the published record changed, with at most three attempts. An unchanged missing or modified asset rejects immediately. In-memory hosting does not load filesystem APIs.

These `createHost` and `readBuild` APIs describe the legacy captured browser format. Normal production preparation requires an explicit `target`; it does not infer a runtime from the build process. An unavailable target rejects before preparation changes captured output, and preview refuses legacy targetless builds with a rebuild instruction.

Targeted publication validates the prepared control, its canonical control Blob and the complete artifact inventories before writing output. It writes an isolated capture, then atomically replaces `.hesperia/build/hesperia-build.json`. Before replacement, it archives the previous published record beside that record's capture as `hesperia-build.json`. The archive contains the original completed record, with its paths still relative to the build root. A failed write removes only that attempt's owned staging and leaves the previous completed capture readable. A valid archive of a previously published capture can remain after a later replacement fails. A prepared capture that never became the completed record receives no publication receipt.

Production and development writers share exclusive admission through `.hesperia/build/.publication.lock`. A second writer rejects before observing publication history or writing staging. The admitted writer holds that file through replacement and cleanup, then verifies ownership before releasing it. An existing file is never removed based on its age. If a terminated writer leaves the file, confirm that its publication has stopped before removing that admission file and retrying. Development replacement archives the prior targeted production record and preserves published captures. A validated development record receives no publication receipt. Legacy production records that the retained reader cannot preserve block replacement with an explicit error.

Browser preview reads these receipts and checks each retained managed inventory and digest. A fresh preview can serve an older managed URL absent from the current inventory, even after the application sources disappear. Current managed keys, public files, document routing and startup wiring take precedence. Old public files and private server files are not exposed through retained lookup. Conflicting bytes or media types for the same retained URL reject preview. Captures without a publication receipt are ignored. This path does not retire captures or change `createHost`'s single-capture contract.

For an admitted `{ version: 1, runtime: "browser", profile: "static" }` target, the static distribution is the `static` sibling of the completed record's `assetDirectory`: `.hesperia/build/.captures/<capture-id>/static`. It contains `index.html`, `_hesperia/startup.js`, managed assets under `_hesperia/assets/`, and public files at their raw relative paths. It also includes validated managed files from earlier published captures when their keys are absent from the current inventory. Current files, including fixed routing metadata, retain precedence. Managed URL segments are decoded once for this static filesystem layout. The captured `assets` directory retains its literal encoded keys for source-free readback. A public file that collides with a generated destination or makes a file its ancestor rejects before publication.

The static artifact is bound to its saved mount. `_hesperia/assets/static-routing.json` carries that mount, the actual page patterns, exact public URL set and page/missing-path outcomes. A deployment adapter must apply those routing rules: matched pages receive the entry document with status 200; unknown document paths receive it with status 404; missing managed assets receive 404 without an HTML fallback. The physical `index.html` entry does not add an `/index.html` route. A directory and these source contracts do not establish profile availability; preparation and preview still require the owned implementation to be admitted.

Mounts and asset keys use the browser's WHATWG pathname representation. For example, `/@team/:scope+a` stays literal, while spaces, Unicode, and `^` use percent encoding. Mounts cannot contain query or fragment delimiters. Generated asset keys encode filename data such as `#` and `%`: a file named `image%20name.png` has the key `image%2520name.png`. The host looks up these encoded keys exactly, and build files use the same literal keys on disk. It never decodes them a second time. Traversal segments, once-decoded separators, malformed escapes, and control characters remain invalid. The host escapes HTML attributes when placing these URLs in the wrapper.

Custom HTTP methods require support from both the client transport and the serving runtime. Elysia accepts custom method routes and documents [`M-SEARCH` as an example](https://elysiajs.com/essential/route#custom-method). In network checks with Bun 1.4.2 and Elysia 1.4.30, `M-SEARCH` carried a JSON body to the handler. Bun's `Request` constructor changed `BREW` to `GET`, and its listener rejected raw `BREW` requests before the handler ran. These observations describe the pinned runtime versions; the Elysia adapter has no custom-method allowlist.

`allowUnsafeEmbed` permits an Embed instance to request sandbox relaxations beyond `allow-scripts`; the instance must explicitly list each requested permission. A nested imported component cannot change its host root's policy. Direct mounts without compiled project policy stay strict. The build carries this one boolean in private component metadata; the full project configuration and process environment are not exposed to the browser.

## Public files

Put files that the host should serve without importing them in `public/`. The development server captures their bytes at start and updates them when files change. A production build captures the same files. Hesperia serves each file at the same path under the selected application mount. An absent or empty `public/` directory adds no public-file inventory. Hesperia includes underscore-prefixed files such as `_status.bin`. These HTTP resources are separate from the compile-time `public` values exported through `hesperia/config/public`.

`public/assets/logo.bin` is available at `/assets/logo.bin` at the root mount. With `mountURL: "/shop"`, it is available at `/shop/assets/logo.bin`. The host returns captured bytes and the recorded content type for `GET` and `HEAD`. Public paths use URL escaping. For example, `public/café #%.txt` is available at `/caf%C3%A9%20%23%25.txt`. A literal `%20` in a filename becomes `%2520`; the host does not decode the filename twice.

Public paths share the application's mount. Generated browser assets stay under the managed `/_hesperia/` namespace. A public path that equals a literal static page route, `/_hesperia`, or one of its descendants fails the build before publication. A parameterized, optional, or rest route can match the same URL without creating a collision. After source files change or disappear, `readBuild` loads the captured public bytes from the build directory.

Source links may select files or directories inside the project root, including targets outside `public/`. A linked `public/` directory follows the same rule. Each public URL comes from the link's path under `public/`, so two links to one target retain separate URLs. Broken links, directory cycles, and targets outside the project root fail the build. There is no option to admit an outside target. The build captures the resolved file bytes; later source-link or target changes do not alter that capture. These source rules are separate from `readBuild`, which continues to reject links in captured deployment paths.

Before reading a public file, capture opens its resolved target, checks the opened regular file's filesystem identity, and resolves the authored path again under the same containment rules. It then reads once from that retained handle. Replacing the path between resolution and opening cannot substitute an outside file's bytes. The captured Blob and its digest use that same read; this check does not provide an atomic snapshot of concurrent in-place edits.

Every followed link target must stay within the project. For example, `public/report.bin` cannot follow an outside link that points back to an in-project file. Relative targets keep native symlink-relative semantics, including `..`: Windows normalizes relative target components before following intervening links, while Unix follows each component before applying a later `..`. Development tracks contained link hops and target entries as well as directory contents, so target edits, link retargeting, and creation of a missing contained target can trigger recovery. An invalid rebuild keeps serving the last successful capture.

The Fetch host and development server serve these URLs. The host API does not define browser-side navigation to public files, server rendering, or retention of previous published captures.

## Public values

Application modules import only explicitly named values:

```ts
import { SITE_NAME, FLAGS } from "hesperia/config/public";

console.log(SITE_NAME, FLAGS.search);
```

`check` and `build` generate the declarations in `hesperia.d.ts`. Values are fixed for one build; changing them requires another check/build and a browser reload. Public data can contain strings, numbers (including `NaN` and infinity), booleans, `null`, `undefined`, arrays, and nested plain objects. Functions, class instances, symbols, bigints, accessors, hidden properties, named array properties, and cycles are rejected. Export names must be valid, nonreserved JavaScript identifiers. The generated browser module contains these values only; it does not copy the process environment or the whole configuration object.

## Project checks and fixes

`hesperia check` runs the Hesperia Compiler, one linter, and Oxfmt. Oxlint is the default. To select ESLint, set `lint.engine` in `hesperia.config.json` or set the same field in the object exported by `hesperia.config.ts`.

```json
{
  "lint": { "engine": "eslint" }
}
```

Declare `eslint` in the application's `package.json` and install the project dependencies. Put a version of Node.js supported by the installed ESLint package on `PATH`. The command uses your ESLint config, including its parsers, plugins, and ignores. Invalid lint settings, missing tools, and native config errors fail the command. The check reports the versions of the tools it runs.

The lint set includes `app.tsx`, `app.config.ts`, `hesperia.config.ts`, and JavaScript and TypeScript files under `src`. It also includes their relative JavaScript and TypeScript imports, including modules outside `src`. Oxfmt also checks CSS under `src`, imported CSS, and supported root configuration and package files. The tools read their config and ignore files from the application root.

The command excludes `node_modules`, `.hesperia`, and the generated root `hesperia.d.ts` marked by Hesperia. A plain `check` preserves authored files. The Compiler may refresh the generated declaration.

`hesperia check --fix` runs Oxfmt and applies ordinary configured fixes from the selected linter. It rechecks the edited files with the same linter and Oxfmt, then runs the Compiler against the edited project. Compiler errors and remaining lint or format errors fail the command.

## Custom imports and plugin stages

TypeScript configuration can register plugin instances in execution order. A plugin may implement hooks for custom imports, source transforms, project analysis, and generated styles. Custom import types are explicit and may not replace Hesperia's built-in types or another plugin's type.

Plugins can declare `dependsOn` with configured plugin names that must appear earlier in the array. This validates the author's order; it does not reorder plugins. Each reference must identify exactly one configured plugin. Missing or ambiguous references, cycles, and dependencies listed later are errors. A plugin with an invalid dependency and plugins that depend on it are skipped; unrelated plugins keep their configured order. Repeating a dependency name has no additional effect.

```ts
import { defineConfig, type Plugin } from "@hesperia/tooling";

const base: Plugin = { name: "base" };
const theme: Plugin = { name: "theme", dependsOn: ["base"] };

export default defineConfig({ plugins: [base, theme] });
```

```ts
// hesperia.config.ts
import { defineConfig, type Plugin } from "@hesperia/tooling";

const palette: Plugin = {
  name: "palette",
  importTypes: {
    palette: async (input) => {
      const text = await input.file.blob.text();
      return {
        declaration: {
          code: "declare const palette: string; export default palette;",
          origin: input.importSpan,
        },
        browser: {
          code: `export default ${JSON.stringify(text)};`,
          origin: input.importSpan,
        },
      };
    },
  },
};

export default defineConfig({ plugins: [palette] });
```

```ts
import palette from "./palette.dat" with { type: "palette" };
```

The importer, import span, import type, and captured file Blob are supplied to each handler. The file bytes are captured once per project revision, while each import site gets its own interpretation. A handler returns a TypeScript declaration and checked browser code, each with an authored origin. Generated browser modules still pass browser capability checks, including the private environment boundary.

`projectSources` adds captured TypeScript roots for server-side project analysis. These roots are type-checked and available through `analyzeProject`, but are not transformed, discovered, or emitted as browser modules. `projectDeclarations` declares stable private IDs before source transforms; `analyzeProject` receives authored and transformed source views plus bounded TypeScript query methods, then may return browser bodies for those IDs. Every returned body is checked for valid JavaScript, declared ownership, imports, and browser capabilities before the build can emit it. Keep query handles inside the hook: they expire when it settles, while returned bodies and evidence cross only as serializable data.

### Resolve project declaration text

Use `PluginProjectDeclaration` for static `code`, or
`PluginResolvedProjectDeclaration` for a `resolveCode` callback. Keep the
declaration's `id`, authored `origin`, and optional source `map` in either
form. Set exactly one of `code` and `resolveCode`.

Use `resolveCode` when declaration text needs a relative import from its
assigned declaration file. Hesperia assigns the absolute `.d.ts` filename
before it calls the resolver:

```ts
import { dirname, isAbsolute, relative, resolve } from "node:path";

resolveCode: ({ root, filename }) => {
  const typesFile = resolve(root, "src/api-types.d.ts");
  const path = relative(dirname(filename), typesFile).replaceAll("\\", "/");
  const specifier = path.startsWith(".") || isAbsolute(path) ? path : `./${path}`;

  return `declare module "hesperia:plugin/example" {
    export type Api = import(${JSON.stringify(specifier)}).ApiTypes;
  }`;
};
```

Add this callback to your existing declaration and keep its authored `origin`
and optional `map`. `root` is the absolute project root. `filename` is the
actual absolute `.d.ts` path assigned under `.hesperia/plugin-project`. Derive
relative specifiers from it instead of hardcoding that generated directory or
its filename token. The callback receives a frozen plain object with only
these two fields.

Hesperia calls `resolveCode` synchronously once each time it collects project
declarations. The callback must return a string. Hesperia validates the
resolved code, origin, and optional source map using the same rules as static
declarations. It stores those values as plain snapshot data and does not retain
the callback. A thrown exception or non-string result becomes a named plugin
declaration error before TypeScript checking begins.

Within a collected project revision, Hesperia reuses the captured declaration
for checking and editor preparation. The callback never runs in browser code.
This does not establish editor support for an unrelated source file outside
that configured project snapshot.

`transformSource` receives the authored text and current stage text. It can return transformed code, a source map, diagnostics, watched files or directories, and data for its own `generateStyles` hook. Source transforms do not erase errors in the original TypeScript: checking includes the authored source. The compiler discovers component identities after transforms; `generateStyles` can attach application or component ownership to generated CSS. `transformCss` receives imported stylesheets without assigning one component owner; generated styles retain their declared owner. It can return another source map. Maps should relate generated positions to the immediate input stage so Hesperia can chain them back to authored files. These generic style artifacts are prepared by the build; runtime activation depends on the CSS ownership integration.

If the final source map shows a diagnostic range crossing into another file
or an unmapped region, Hesperia keeps the message and severity and omits
the highlight. This also applies when both ends map to the same file.

Source URLs and `<...>` placeholders retain their identities in final browser bundle maps. File sources resolve against their owning map's directory and `sourceRoot`, when supplied. Captured `sourcesContent` stays associated with the mapped source.

Plugin functions and their imports run in a Bun process rooted at the application. Command, build, and editor preparation pass captured data across a private process boundary; plugin closures stay in that project process. Development and editor revisions reload a changed TypeScript config without restarting the server. Changes to `.env` files still require restarting the command; see [environment values](https://github.com/hesperia-js/hesperia/blob/main/packages/hesperia/docs/env.md). Return watched file or directory inputs from a hook when another file controls its result, so development and editor revisions can rebuild when that input changes.

A missing watched directory produces a warning while development watches its nearest existing ancestor for that directory's creation. Unrelated writes under the ancestor do not trigger rebuilds. Once the directory exists, its own watcher observes subsequent changes.

### Optional CSS and StyleX plugins

CSS integrations are separate optional packages. Installing one does not enable it; add its factory to the ordered `plugins` array. Tailwind and ordinary PostCSS stages run for imported and generated CSS, while `stylex()` transforms recognized StyleX imports and produces one application-owned stylesheet. See [CSS integrations](https://github.com/hesperia-js/hesperia/blob/main/docs/css.md) for package setup, URL handling, watches, and map behavior.

```ts
// hesperia.config.ts
import { defineConfig } from "@hesperia/tooling";
import { postcss } from "@hesperia/postcss";
import { tailwind } from "@hesperia/tailwind";
import { stylex } from "@hesperia/stylex";
import nesting from "postcss-nesting";

export default defineConfig({
  plugins: [stylex(), tailwind({ base: "." }), postcss({ plugins: [nesting()] })],
});
```

The Tailwind `base` is resolved when the project-root configuration process creates the plugin. The default uses that process's working directory, which Hesperia sets to the application root, including when a tooling caller starts outside the application directory. PostCSS plugin configuration is explicit: Hesperia does not discover or load `postcss.config.*` files.
