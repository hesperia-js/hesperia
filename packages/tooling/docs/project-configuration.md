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

The defaults are `allowUnsafeHTML: false`, `allowUnsafeEmbed: false`, `mountURL: "/"`, and an empty `resolutionOverrides.browser` map. Unknown settings fail validation. Browser resolution overrides match exact import names and are checked as browser code after replacement. See [getting started](https://github.com/hesperia-js/hesperia/blob/main/docs/getting-started.md) for an override example and [environment values](https://github.com/hesperia-js/hesperia/blob/main/packages/hesperia/docs/env.md) for environment loading and exposure rules.

## Channel send defaults

Use `channels` in either project configuration file to set fallbacks for channel sends:

```json
{
  "channels": {
    "sendTimeoutMs": 10000,
    "maxPendingSends": 64
  }
}
```

- `sendTimeoutMs` is the overall timeout in milliseconds for an admitted send. It must be finite and positive. A setting on the individual send takes precedence, followed by the channel declaration, then the project fallback.
- `maxPendingSends` limits unfinished sends per shared channel operation. It must be a positive safe integer. The channel declaration takes precedence over the project fallback.

Omit either field to use its built-in value shown above. In `hesperia.config.ts`, declare `channels` and its settings as own data properties. Configuration loading rejects accessors without invoking their getters. The check and build commands reject invalid values and unknown fields. The browser build carries the validated pair in its compiled project policy.

## Production target

To produce a target-bound browser/static build, declare the target in the project configuration:

```json
{
  "target": { "version": 1, "runtime": "browser", "profile": "static" }
}
```

The production build captures the scanned page routes, managed assets, and public files for the browser/static host. It requires at least one filesystem page. Preview uses the captured routes to return a 404 for an unmatched document request. Every new production build requires an explicit `target`. Existing legacy browser build records can still be served through `readBuild` and `createHost`; this compatibility does not permit new targetless production builds. Development continues to use the browser development host.

Each Page needs five explicit render constraints inherited from its route declarations. For a browser/static build, a root `src/routes/+route.ts` can supply them:

```ts
import { route } from "hesperia/routing";

export default route({
  render: {
    clientRender: "required",
    ssr: "forbidden",
    stream: "forbidden",
    ssg: "forbidden",
    hydration: "forbidden",
  },
});
```

Descendant declarations can add constraints. A missing or conflicting field stops production admission. The browser/static target only provides complete client rendering and mounting, so it rejects a policy that requires server rendering, static generation, progressive delivery, or hydration. It also rejects request-time `load` and `headers` declarations.

For a custom server, load a target-bound build with `readTargetedBuild` and pass the result to `createTargetedHost` from `@hesperia/hosting`. Use the returned browser resource's `host` to handle requests, and close the resource after its response bodies have been consumed or canceled. The older `readBuild` and `createHost` path remains available for legacy build records; it does not accept this target-bound record. The generated Elysia starter now selects `browser/static` for the Hesperia frontend and serves it through the V4 browser resource. Its Elysia routes remain a separate custom API server; this does not declare a native Bun/Elysia production target.

Node/fetch, Bun/Elysia, Bun/Hono, and Workerd/module-worker declarations are recognized, but their target profiles are unavailable. Selecting one stops the build; the declaration does not enable server rendering.

## Server data-binding supplier

`serverDataBinding` records the module specifier for a server-only `dataBindingForRequest` supplier:

```ts
export default defineConfig({
  serverDataBinding: "./src/server-data-binding.ts",
});
```

The setting is an optional, nonempty module specifier. Omission or `undefined` selects no supplier. The configuration reader captures an own data property without invoking accessors and does not import the selected module. Empty or whitespace-only strings, embedded null characters, and non-string values are invalid.

The current build does not resolve or run this supplier. A future server producer must resolve the private module, validate its named export, and invoke it for requests. Setting this option does not make server rendering or a production target available.

## Application mount and generated assets

`mountURL` is the application's path prefix, such as `/dashboard`. It must be a pathname on the serving origin, without a query or fragment. The build saves its canonical value with the browser asset inventory. By default, Hesperia serves its startup wrapper and generated assets under `/_hesperia/` at the root mount and `/dashboard/_hesperia/` at `/dashboard`. Route navigation uses the same mount prefix. See the [routing guide](../../../docs/routing.md) for navigation behavior.

### Select a deployment's asset base

For a browser/static production target, pass `generatedAssets.baseURL` to `writeBuild` to publish with a different generated asset base. Use a directory pathname on the application origin or an absolute HTTP(S) directory URL. Publication reuses the compiled modules and emitted assets and generates new startup wiring for the selected base. The application mount, page URLs, and captured public-file URLs keep their own locations.

Supply `applicationOrigin` if an absolute asset base overlaps an application pathname and the host needs to tell the two origins apart. Use one HTTP(S) origin, such as `https://www.example.test`, including the port if needed. Supply the origin without credentials, path, query, or fragment. Admission rejects an actual generated resource that shares a public file or captured page URL on that origin. A separate asset origin can use the same pathname. A later publication cannot claim a URL still owned by a retained generated asset. Preview refuses an overlapping mount before serving requests. A legacy build has an HTML fallback for its whole mount outside the reserved asset namespace. When a retained URL falls within that fallback, select a disjoint mount or the browser/static target so publication can verify the actual routes.

```ts
import { prepareBuild, writeBuild } from "@hesperia/tooling/project-service";

const build = await prepareBuild(projectRoot);
await writeBuild(projectRoot, build, {
  applicationOrigin: "https://www.example.test",
  generatedAssets: { baseURL: "https://assets.example.test/releases/current/" },
});
```

The published deployment fixes this binding for the completed capture. Pass the result of `readTargetedBuild` to `createTargetedHost` without an override to use its saved binding. Preview uses its actual loopback origin when it needs an application-origin binding and leaves the saved deployment intact. A custom adapter must arrange delivery at the selected asset origin. [Hosting API](../../hosting/README.md#serve-a-target-bound-capture).

### Serve a legacy browser build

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

Legacy browser publication writes a complete capture, replaces the published record, and retires the prior capture. A failed compilation or capture write leaves the prior published build available. The Fetch host generates the document wrapper for the selected mount. Use a browser/static production target for a persisted deployment selection and a generated `index.html`.

Mounts and asset keys use the browser's WHATWG pathname representation. For example, `/@team/:scope+a` stays literal, while spaces, Unicode, and `^` use percent encoding. Mounts cannot contain query or fragment delimiters. Generated asset keys encode filename data such as `#` and `%`: a file named `image%20name.png` has the key `image%2520name.png`. The host looks up these encoded keys exactly, and build files use the same literal keys on disk. It never decodes them a second time. Traversal segments, once-decoded separators, malformed escapes, and control characters remain invalid. The host escapes HTML attributes when placing these URLs in the wrapper.

Custom HTTP methods require support from both the client transport and the serving runtime. Elysia accepts custom method routes and documents [`M-SEARCH` as an example](https://elysiajs.com/essential/route#custom-method). In network checks with Bun 1.4.2 and Elysia 1.4.30, `M-SEARCH` carried a JSON body to the handler. Bun's `Request` constructor changed `BREW` to `GET`, and its listener rejected raw `BREW` requests before the handler ran. These observations describe the pinned runtime versions; the Elysia adapter has no custom-method allowlist.

`allowUnsafeEmbed` permits an Embed instance to request sandbox relaxations beyond `allow-scripts`; the instance must explicitly list each requested permission. A nested imported component cannot change its host root's policy. Direct mounts without compiled project policy stay strict. The build carries this one boolean in private component metadata; the full project configuration and process environment are not exposed to the browser.

## Public files

Put files that the host should serve without importing them in `public/`. The development server captures their bytes at start and updates them when files change. A production build captures the same files. Hesperia serves each file at the same path under the selected application mount. An absent or empty `public/` directory adds no public-file inventory. Hesperia includes underscore-prefixed files such as `_status.bin`. These HTTP resources are separate from the compile-time `public` values exported through `hesperia/config/public`.

`public/assets/logo.bin` is available at `/assets/logo.bin` at the root mount. With `mountURL: "/shop"`, it is available at `/shop/assets/logo.bin`. The host returns captured bytes and the recorded content type for `GET` and `HEAD`. Public paths use URL escaping. For example, `public/café #%.txt` is available at `/caf%C3%A9%20%23%25.txt`. A literal `%20` in a filename becomes `%2520`; the host does not decode the filename twice.

Public paths share the application's mount. Generated browser assets use the reserved `/_hesperia/` namespace by default. A public path that equals a literal static page route, `/_hesperia`, or one of its descendants fails the build before publication. A parameterized, optional, or rest route can match the same public URL without creating a public-file collision. A custom asset base claims its generated files, and publication refuses a generated file that overlaps a public URL on the application origin. After source files change or disappear, `readBuild` loads the captured public bytes from the legacy build directory.

Source links may select files or directories inside the project root, including targets outside `public/`. A linked `public/` directory follows the same rule. Each public URL comes from the link's path under `public/`, so two links to one target retain separate URLs. Broken links, directory cycles, and targets outside the project root fail the build. There is no option to admit an outside target. The build captures the resolved file bytes; later source-link or target changes do not alter that capture. These source rules are separate from `readBuild`, which continues to reject links in captured deployment paths.

Before reading a public file, capture opens its resolved target, checks the opened regular file's filesystem identity, and resolves the authored path again under the same containment rules. It then reads once from that retained handle. Replacing the path between resolution and opening cannot substitute an outside file's bytes. The captured Blob and its digest use that same read; this check does not provide an atomic snapshot of concurrent in-place edits.

Every followed link target must stay within the project. For example, `public/report.bin` cannot follow an outside link that points back to an in-project file. Relative targets keep native symlink-relative semantics, including `..`: Windows normalizes relative target components before following intervening links, while Unix follows each component before applying a later `..`. Development tracks contained link hops and target entries as well as directory contents, so target edits, link retargeting, and creation of a missing contained target can trigger recovery. An invalid rebuild keeps serving the last successful capture.

The Fetch host and development server serve these URLs. Public files belong to the current capture. Browser/static preview can still serve retained versioned generated assets at their published URLs after a later build.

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
