# Page inputs

Reader: a junior TypeScript engineer writing a Hesperia page.

`Page.Props` gives a page plain route parameters and a reactive view of the URL query. Hesperia derives route parameter names from the page's file path; the author declares the query names that the page reads.

For `src/routes/users/[uid]/+page.tsx`:

```tsx
import type { Page } from "hesperia";

export default function UserPage(props: Page.Props<{ queryParams: { tab?: string } }>) {
  const id = props.params.uid;
  return (
    <span>
      {id}:{props.queryParams().get("tab")}
    </span>
  );
}
```

Here `id` is a string. Accessing `props.params.userId` fails Hesperia checking because the route declares `uid`. Route parameters are immutable values for the page's lifetime; changing them creates a new page lifetime. Query changes can update the existing page through `queryParams()`.

## Route parameter shapes

| Directory segment | Matching URL segments | Property in `props.params` |
| ----------------- | --------------------- | -------------------------- |
| `[uid]`           | Exactly one           | `uid: string`              |
| `[[uid]]`         | Zero or one           | `uid?: string`             |
| `[...path]`       | One or more           | `path: readonly string[]`  |
| `[[...path]]`     | Zero or more          | `path?: readonly string[]` |

An absent optional parameter has no property in the parameter object; reading it yields `undefined`. Catch-all arrays retain separate decoded segments. An encoded slash inside one segment stays inside that array item. Both the parameter object and catch-all arrays are immutable.

## Query declarations

Query value declarations must be strings, with optional keys allowed. For example, `{ page?: string; sort?: string }` is accepted; `{ page?: number }` fails checking. The declaration constrains names accepted by `get`, `getAll`, and `has`. It does not validate or convert values received in a URL.

The read methods retain their browser meanings:

- `get("page")` returns the first value as `string | null`.
- `getAll("page")` returns all values as `string[]`.
- `has("page")` returns a boolean.

Thus `?page=2` contains the string `"2"`. An absent key yields `null` from `get`, including when its declaration is required. Authors must check and convert these values themselves. Iteration still includes every query entry, including undeclared names and repeated keys.

The query view is read-only. Change the URL through navigation; calling a mutating query method is a fault. Reading `queryParams()` inside rendered content or an effect registers its reactive dependency. Ordinary additional page props follow the [component prop rules](component-props.md).

## Explicit route patterns

Use the route-string form when you want to declare the pattern explicitly:

```tsx
import type { Page } from "hesperia";

export default function UserPage(props: Page.Props<"/users/[id]", { tab?: string }>) {
  return (
    <span>
      {props.params.id}:{props.queryParams().get("tab")}
    </span>
  );
}
```

Hesperia checking verifies that this pattern agrees with the scanner-selected
route. A different declared pattern is a compiler diagnostic. The current
file-inferred `Page.Props<{ queryParams: { tab?: string } }>` form remains
supported. Both forms preserve declared live query keys and separate exact
own/ancestor loader results.

## Loader results in error and not-found views

Declared `+error` views use the existing `Page.Props` route context and
`props.routeData[routeId]()` accessors. Each own/ancestor loader slot is optional
because rendering can stop before that loader succeeds. Check that the accessor
exists before calling it. A present accessor returning `undefined` is a successful
result; a missing accessor means no successful result is available. The compiler
keeps the exact result type for each route. Ordinary page and layout slots remain
required.

A declared `+not-found` view receives the parameters from its actual prefix match
and the successful results of the loaders from root through its declaring route.
It does not receive fabricated parameters or deeper route results. Results retain
their original shared references and accessor identity through server capture and
resume; resuming a selected view does not rerun the loaders.

## Generated declarations and checking

Hesperia writes route declarations to `hesperia.d.ts` at the application root during initialization, checking, builds, and editor refreshes. The starter includes that file in `tsconfig.json` and excludes it from version control. Existing applications should include it alongside their source files.

Treat this file as generated output. Hesperia updates it when route files change, leaves identical output untouched, and refuses to overwrite a file containing authored declarations. An invalid route tree leaves the last valid declaration on disk while checking reports the route error.

Use `hesperia check` and the Hesperia editor extension for page checking. They combine the generated declarations with each page's file location and verify an explicit pattern against the scanner. The explicit route-string form supplies its declared parameter and query types in TypeScript. Standalone TypeScript checking does not supply Hesperia's per-file loader context or verify the file's route; including `hesperia.d.ts` alone does not give raw `tsc` the same inference.

Generated filesystem startup uses its route table to supply page inputs.
The generated `hesperia.d.ts` file provides the route-specific declarations
used during checking; it is not a runtime route-table input. Use the [routing
guide](routing.md) for navigation behavior.

## Static pages

Use `StaticPage.Props<Pattern, Inputs>` for a page that receives one generated route instance:

```tsx
import type { StaticPage } from "hesperia";

export default function PostPage(
  props: StaticPage.Props<"/posts/[slug]", { locale: "en" | "pt" }>,
) {
  const slug: string = props.params.slug;
  const locale: "en" | "pt" = props.inputs.locale;
  return (
    <span>
      {slug}:{locale}
    </span>
  );
}
```

`Pattern` names the filesystem route pattern. Hesperia checks page parameters against that route. `Inputs` describes the readonly values available on each generated instance. The compiler checks that the route's own entries can supply that contract and retains the authored type for on-demand static generation. Matched route loaders are available through `routeData` accessors when they have results.

A route can declare finite entries for its generated instances:

```ts
import { route } from "hesperia/routing";

export default route<"/posts/[slug]">({
  entries: async () => [
    {
      params: { slug: "welcome" },
      search: { tab: "intro" },
      inputs: { locale: "en" as const },
    },
  ],
});
```

`params`, `search`, and `inputs` describe separate parts of the generated route instance. Search values are URL strings; repeated values are arrays of strings. Static page props do not expose the live `queryParams()` accessor, so pass values the page needs through `inputs`.

For a standalone static request, the route's `inputs` declaration selects values
from the request query, headers, or cookies. If it declares a `$schema`, Hosting
validates and transforms the complete extracted record before selecting the
generated variant. Route parameters and the resolved input record identify the
variant; unrelated query values remain in the browser URL without creating a new
variant. The browser keeps its actual URL and fragment when it adopts the
delivered page.

Hosting adds declared header inputs to `Vary` and adds `Cookie` when an input
comes from a cookie. It merges those fields with authored `Vary` values and the
fields needed for representation selection. Literal route headers retain their
root-to-leaf precedence, including any authored `Cache-Control` policy.

Declaring `entries` does not select static generation. The compiler checks a requestless loader context only when the resolved route plan selects SSG; in that context `request` is `undefined` and `inputs` uses the static input contracts declared by the selected pages. Each entry row is checked against those contracts, while the loader retains the authored input union for on-demand generation. Ordinary request loaders keep `request: Request`. With no entries, no path dimensions, and no declared static page input keys, static generation can use one implicit instance with empty inputs. Declared entries callbacks still run for zero-dimension routes; optional input keys still count as declared dimensions.

## Tags for generated pages

Declare fixed tags on a route without adding a loader. A static loader can also declare tags from the data it loads:

```ts
import { route } from "hesperia/routing";

export default route({
  tags: ["products"],
  load: async ({ tags }) => {
    const response = await fetch("https://example.com/api/product");
    const product = (await response.json()) as { id: string; categoryId: string };

    return tags.result(product, [`product:${product.id}`, `category:${product.categoryId}`]);
  },
});
```

TypeScript preserves literal tags in the returned declaration. For example,
`route({ tags: ["products", "catalog"] })` exposes
`readonly ["products", "catalog"]`. Passing a mutable string array exposes a
readonly array through the declaration. The compiler still requires a literal
tag list in a route file.

With two type arguments, a configuration with a required loader must pass
request loader checks. Static inputs may have a field named `load`, such
as a string. The static page identity cannot contain a function.

Each matched route contributes its literal tags to the generated page. Each loader
owns a separate dynamic contribution. In the example, the page receives the
product as route data. The generated page keeps the literal `products` tag and
both dynamic tags from the returned result.

Call `tags.set(values)` or `tags.update(next)` during the synchronous part of
`load`. `set` replaces this loader's contribution. `update` receives a readonly
snapshot and replaces it with the array the callback returns. The handle closes
as soon as the call returns or throws, even when it returns a pending promise.
Writes after the first `await` and writes from detached callbacks throw.

If your loader used to call `set` or `update` after an `await`, compute the final
list in a local variable and return `tags.result(value, finalTags)`. The helper
copies the list immediately. Only the result returned by that invocation
replaces its contribution. Returning an empty list through `tags.result(value, [])`
clears it. Returning an ordinary value keeps any synchronous contribution.
Literal tags and other loaders' contributions survive either choice.

A returned `Response` still ends the loader chain, including when paired with
tags. An ordinary object with fields named `value` and `tags` is page data.

Tags must be nonempty strings. Hesperia keeps their exact spelling, including
case and whitespace, and collapses duplicates in the final set. Each operation
validates its complete input before changing the contribution. A generation
with no declarations has an empty tag set. Cancellation or supersession
revokes the loader's tag handle. Failed generation does not publish its tags.

Tag membership is explicit. Hesperia does not infer it from Aeolia reads or rendered markup, and browser activity does not alter the tags of an already generated output.

Standalone builds retain tags with each generated page record. A record without a `tags` field does not establish that its tag set was empty. Older Hosting readers that require the previous exact record fields reject records containing `tags`; use a reader that understands the field with builds that emit it.
