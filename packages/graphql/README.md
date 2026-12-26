# @hesperia/graphql

Declare typed GraphQL queries, mutations and incoming subscriptions through Apollo's native
transport links. Aeolia owns their shared result state and declared optimistic
effects. Hesperia binds the resulting handles to each consuming component.

## Install

This adapter requires `aeolia@1.0.0-alpha.2`. Before installing, check that the
Hesperia runtime and GraphQL adapter on the `alpha` channel require that version.

```sh
bun add @hesperia/graphql@alpha @apollo/client@4.3.5 graphql@17.0.2 rxjs@7.8.2 aeolia@1.0.0-alpha.2
```

Use matching `hesperia`, `@hesperia/compiler`, and `@hesperia/tooling` alpha
packages. Import the adapter from `@hesperia/graphql/client` as shown below.

## Declare an imported API

```ts
import { gql, HttpLink } from "@apollo/client";
import type { TypedDocumentNode } from "@apollo/client";
import { createGraphQLClient } from "@hesperia/graphql/client";
import { createGraph, defineContract } from "aeolia";
import { withAeolia } from "hesperia/aeolia";

const document = gql`
  query Greeting($name: String!) {
    greeting(name: $name)
  }
` as TypedDocumentNode<{ greeting: string }, { name: string }>;

const graphql = createGraphQLClient({
  link: new HttpLink({ uri: "/graphql" }),
});
const greeting = graphql.query({
  name: "greeting",
  document,
  key: ({ name }) => name,
});
const contract = defineContract({ namespace: "example", operations: { greeting } });
const graph = createGraph({ contract });

export const api = withAeolia(graph, contract);
```

The server must expose the typed operation at that native link's URL. Acquiring
a handle in a compiled Hesperia component starts or joins the corresponding
Aeolia query:

```tsx
import { api } from "../api.ts";

export default function Greeting() {
  const greeting = api.greeting({ name: "Ada" });

  return <p>{greeting.value()?.data?.greeting ?? "Loading…"}</p>;
}
```

A query value is the available GraphQL execution envelope. It can contain both
data and field errors, or `data: null`. Mutation execution errors reject by
default and retain available response details on the ordinary Error's `result`.
Native failure details remain available through `cause`.

Incremental query delivery is an experimental source target behind the
`graphql17-v0.2` profile and awaits qualification. It requires a server that
implements that multipart format; queries remain finite-only when the option is
omitted. See [GraphQL operations](docs/graphql.md) for progress views and the
selected profile's limits.

See [GraphQL operations](docs/graphql.md) for error policies, explicit mutation
effects, incoming subscriptions, context/key ownership, cancellation and cleanup.

## License

See the project's [license notice](https://github.com/hesperia-js/hesperia/blob/main/LICENSE),
[MPL-2.0 text](https://github.com/hesperia-js/hesperia/blob/main/COPYING), and
[commercial license terms](https://github.com/hesperia-js/hesperia/blob/main/LICENSE-COMMERCIAL.md).
