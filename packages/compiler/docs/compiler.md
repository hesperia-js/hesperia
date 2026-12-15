# Compiler behavior

Reader: a junior TypeScript engineer writing Hesperia components and imported helpers.

Hesperia compiles component source into code that creates and updates native DOM objects. It also checks the code reached through browser imports, so a helper cannot bring server-only operations into the browser indirectly. Type-only imports do not include executable code.

The compiler first removes TypeScript syntax while retaining JSX. It then records the meaning of the remaining expressions, bindings, and statements before generating JavaScript. Source locations are kept separately so diagnostics and source maps can point back to the authored TypeScript. Unsupported executable syntax is an error; the compiler does not copy it through unchecked.

For a bare import such as `import { parse } from "some-package"`, a browser build can use the package's `module` field when `package.json` omits `exports`. The entry must resolve to an existing ES module file inside the package, even through links. A CommonJS entry ending in `.cjs` or a type declaration cannot supply the browser code. Browser capability checks still apply. An explicit `exports` field takes precedence, including blocked entries. This fallback never selects `main` or resolves package subpaths. The first lookup fixes the selected file or its failure for that resolver and its generated forks. A fresh resolver sees files added or moved during the build.

Browser package resolution follows the active `browser`, `import`, build-mode, and `default` conditions. A project may replace one exact import name for browser builds in `hesperia.config.json`:

```json
{
  "resolutionOverrides": {
    "browser": {
      "some-package": "./src/browser-replacement.ts",
      "some-package/optional": "fallback-package",
      "./local-package.ts": "../src/browser-replacement.ts"
    }
  }
}
```

Keys are complete import names. A key for `some-package` does not match `some-package/optional`, and relative keys are matched with the same exact rule. Relative targets, including `../` targets, are resolved from the project configuration root; a bare target is resolved as a package using the same browser conditions. The selected module is captured once and then reused by TypeScript checking, capability analysis, route extraction, and the browser bundle. The replacement is checked as a new browser dependency, so importing a host capability through it still fails. The build record lists the exact overrides, selected source digests, and resolution edges.

TypeScript declarations and configuration files read during checking are also captured. The build record lists their content digests, so it identifies the types used for that build. Development mode watches those dependencies: an invalid declaration edit reports an error and keeps the last successful build; a valid repair publishes the new build and reloads the application. TypeScript's own pinned toolchain files are excluded from the project input list.

Compiler integrations can read `result.checkingInputs` from `checkProjectModules`. Each entry contains its absolute `filename`, captured `source` text, and SHA-256 `digest`. Entries follow first-read order and retain the snapshot's bytes after files change on disk. Configure replacement imports through `resolutionOverrides`; the `resolution` and `runtimeModule` options are internal tooling connections.

The compiler recognizes `AsyncBoundary` by its import from `hesperia`. You can rename it with `import { AsyncBoundary as Boundary } from "hesperia"` or use `<Hesperia.AsyncBoundary>` after `import * as Hesperia from "hesperia"`. Both forms require a JSX `fallback`. A local component with the same name keeps its own props, even when it shadows an import.

Conventional page, layout, loading, error, and not-found files identify their default export as a component even when it returns `null` or always throws. A separate function declaration, an arrow, a function expression, or a local alias can supply that export. An unrelated helper in the same file remains an ordinary function. Declaring component props through `Component.Props` also identifies a component without requiring a JSX return.

Ordinary helpers support native `for`, `for...of`, `for...in`, `while`, and `do...while`, including labeled `break` and `continue`. Initializers, conditions, updates, and destructuring defaults keep JavaScript's evaluation order. A `let` binding in a loop has a separate value for each iteration's closures; `var` retains its function-scoped binding.

Ordinary helpers can also be native generator functions. Calling a generator creates a paused iterator; its body does not run until `next()` advances it. `yield` pauses with one value and receives the next value passed to `next`, while `yield*` delegates to another iterable and preserves its completion value. Async generators use the same native rules with promises from `next()`. Generator functions remain ordinary helpers even when their body returns JSX; they are not component factories. The render compiler still rejects generator methods in classes.

Browser capability analysis can inspect class generator methods in imported dependencies. For a retained class, it checks parameter defaults and the operands of `yield` and `yield*` for host access. If the compiler cannot analyze a dependency, `HES-CAPABILITY-UNRESOLVED` includes the import path and the first compiler error. When a source location is available, the diagnostic points to the original dependency source.

```ts
export function total(values: readonly number[]) {
  let result = 0;
  for (const value of values) {
    result += value;
  }
  return result;
}
```

Loops inside a component execute as part of its body. They do not change the component's usual single-execution lifetime or turn local variables into signals. A binding read in immediate loop work is still a forbidden component-body read, including reads in conditions, updates, or defaults. Deferred event and effect callbacks retain their separate execution timing.

Ordinary async functions support native `for await...of`. Such a function can be declared inside a component and called later from an effect or event. Direct async iteration in a component body is not supported by the current component await driver and produces `HES-ASYNC-ITERATION` at the authored loop. Component bodies may await registered queries, child renders, and dynamic import Promises emitted by Hesperia. An enclosing async boundary is required.

Call an async helper from a deferred event or effect. The component body does not await the helper, so its loop stays ordinary async work.

Here, `AsyncIterable<string>` is a source that supplies strings asynchronously.
Clicking the button starts collecting them and updates the displayed values as
they arrive.

```tsx
import { type Component } from "hesperia";
import * as client from "hesperia/client";

function Values(props: Component.Props<{ values: AsyncIterable<string> }>) {
  const received = client.state<string[]>([]);
  const error = client.state("");

  async function collect() {
    try {
      for await (const value of props.values()) {
        received.update((current) => [...current, value]);
      }
    } catch (cause) {
      error.set(cause instanceof Error ? cause.message : String(cause));
    }
  }

  return (
    <section>
      <button on:click={() => void collect()}>Collect values</button>
      <output>{received().join(", ")}</output>
      <output>{error()}</output>
    </section>
  );
}
```

Native `try`, `catch`, and `finally` preserve JavaScript's handling of returns, thrown values, and loop exits. Catch bindings remain local to their catch clause, including destructured bindings and their defaults. Creating a callback inside one of these blocks does not execute its body. Immediate binding reads in a component still fail checking, while deferred event and effect callbacks can read bindings when they run.

Native `switch` statements preserve case order, fallthrough, and `break`. The case bodies share a lexical scope; the discriminant is evaluated in the enclosing scope. Array, object, and parameter rest patterns retain their native binding behavior. Destructuring a keyed row does not freeze it: rendered content and callbacks see that row's current values after an update.

Classes retain native inheritance, private names, fields, methods, and static blocks. Class creation evaluates the parent class expression, computed names, static fields, and static blocks. Instance fields and method bodies run later. Component-body binding checks respect that distinction, and browser dependency checking includes the methods and fields of retained classes.

Assignments, including compound and logical assignments, and spreads in arrays, function arguments, or constructor arguments preserve native evaluation order. Array holes remain holes; spreading an iterable uses its iterator. Regular expression and bigint literals produce native JavaScript values. Destructuring assignment and writes that replace an extracted keyed-list parameter are not implemented. Updating a property of the referenced object is distinct from replacing that parameter.

For browser dependencies, the compiler can follow computed keys in an object binding with an initializer. The key must resolve to a local constant or a named import initialized by `Symbol.for("literal")`. The check includes nested property reads and defaults. It still rejects computed parameter bindings.

The browser checker accepts empty statements such as a semicolon after a declaration. It also follows standalone destructuring assignments to existing variables. It accepts shorthand object properties and simple array targets paired with an array literal of the same length. Nested targets, assignment defaults, holes and spreads remain unsupported.

Comma expressions in ordinary JavaScript evaluate each operand from left to right and return the last value. For example, `(record(), value)` calls `record` before returning `value`. Earlier operands keep their side effects and signal reads. A call such as `(0, object.method)()` also keeps JavaScript's behavior: it calls the method without binding `this` to `object`.

Browser checking rejects references to native `eval` and the native `Function` constructor, including direct aliases and explicit access through `globalThis`, `window`, or `self`. It also follows proven aliases to those global objects, finite computed property names, and constant-name `Reflect.get` lookups; an unknown computed property on a proven global object fails closed. A finite property union that includes `constructor` remains unsafe unless the receiver is proven to use a safe own constructor or a known ordinary constructor.

Native constructor checks include the ECMAScript callable globals and standard callable namespace members listed by the installed TypeScript 7.0.2 `lib.es2025.*` definitions. The checker allows `typeof value.constructor`, `value.constructor.name` and `value.constructor.length` on an unknown receiver. It still checks the receiver, computed key and any preceding expressions. Returning an unknown constructor, assigning it to an alias or invoking it remains an error. Proven own constructors and known ordinary constructors such as `Object.prototype.constructor` remain readable. Locally defined functions with those names, including a function with an explicitly assigned custom `constructor`, remain ordinary functions. Reading native function metadata such as `Function.prototype` remains supported.

This enforcement is still being extended to indirect access paths; it is not yet a complete proof for arbitrary JavaScript reflection.

Dynamic imports can choose among targets the compiler can enumerate. The current analysis understands string literals, conditional branches, string concatenation, templates, and local `const` aliases. Every possible target undergoes browser dependency checking. An arbitrary runtime string or a mutable binding is rejected when the compiler cannot establish all its possible targets.

```ts
export function loadEditor(compact: boolean) {
  const name = compact ? "compact-editor" : "full-editor";
  return import("./" + name + ".ts");
}
```

Browser generation publishes the possible modules and preserves lazy execution: only the selected module runs when the import is called. Source and options expressions are evaluated once; a thrown operand rejects the returned promise. Repeated JavaScript module imports retain native module identity. Ordinary authored `.ts` and `.mts` helpers use the same canonical generation pipeline as `.tsx`, so their import transformations are included in the final browser build.

The compiler registers the original dynamic import Promise for component awaits
without assigning it to a component. A module-level variable can hold that Promise
for several components to await, each within its own lifetime. This does not make
arbitrary Promises valid component waits. See [asset imports](https://github.com/hesperia-js/hesperia/blob/main/docs/assets.md) for direct
and stored-Promise examples.

Extracted route guards can also import finite TypeScript targets lazily. The compiler includes those modules and their dependencies in the emitted graph, including module initialization, side-effect imports, and dependencies reached through `yield` or `yield*`. They still execute at the native import timing, and shared dependencies initialize once. Browser capability checking applies to that emitted graph before publication.

## Route tag projection

`analyzeRouteModule` reports `tagProjection` for a statically inspected route declaration. It returns `none` when the route has no `tags` field, `literal` for an array of nonempty string literals, and `unproved` for a tag declaration it cannot establish as literal. Literal values retain their exact spelling and first-seen order; duplicate values are removed. The result and its tag array are readonly.

This projection does not publish tags or run a static loader. Static generation, dynamic loader tags, and provider invalidation require separate integration.

## Static SVG facts

Use `analyzeModule` from `@hesperia/compiler/tooling` to inspect the optional `svgFacts` on a module analysis. Each SVG root has its own branches. Read `knownElementSites` within a branch and check `sourceExtent.complete` before treating its list as exhaustive. A spread, a component or dynamic content can leave part of the source unknown. The compiler never runs a component to count SVG elements. Repetition and browser rendering cost remain unknown.

The collector recognizes quoted strings, string literals in JSX braces and templates without substitutions. It leaves expressions such as `d={props.shape()}` unknown. Listeners such as `on:d` and `on:href` do not supply SVG data.

For SVG images in JSX and imported files, the collector follows [SVG 2 URL reference precedence](https://www.w3.org/TR/SVG2/linking.html#XLinkRefAttrs). It reads `xlink:href` only when the unqualified `href` is missing, regardless of attribute order. An empty `href` gives `absent`. A dynamic `href` or malformed data URL gives `unknown`, even with a literal fallback. The facts describe the source text. They do not predict what a browser will load. The importer still validates both attributes.

For each literal `path`, `segmentCount` counts drawing commands, including implicit lines after the first coordinate pair of a move. It excludes moves and closes. For example, `M0 0 4 0 4 4 Z` has two segments. A malformed or dynamic value has no count. An inline `image` can report `payloadOctets` for its decoded data URL body. A literal `#` starts a fragment that contributes no bytes. An escaped `%23` in the body contributes one byte. External references have no byte count and the collector makes no network requests. An unsupported encoding leaves the size unknown.

Tooling calls `collectMarkupSvgFacts` from the same compiler entry point after parsing and validating an imported SVG. The function accepts parsed nodes. It performs no admission checks. Check `availability` before reading the result. An unavailable analysis and an available analysis with no SVG roots have different meanings.

`editorInProjectProcess` from `@hesperia/tooling/project-service` can return `svgFacts` for the prepared revision. `hydratePluginEditor` keeps those records on the prepared editor result. Older worker replies may omit the field. Match a record to the current filename and source digest. A compiler span uses zero-based UTF-16 offsets into the compiler input, with an exclusive end. A plugin may have changed that input. Check the source or its mapping before locating a site in the original file. For imported SVG records with unavailable coordinates, use the filename alone.
