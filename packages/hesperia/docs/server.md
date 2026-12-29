# Server execution scope

Use `withScope` from `hesperia/server` when a Hesperia native server integration supplies a configured execution handle. The handle identifies one actual server execution and its loaded entry, module custody, and configured provider. `withScope` does not create an execution or choose a provider.

## Configure the provider

A native server integration can expose an execution only after it authenticates the actual loaded entry and module custody, then binds the provider configuration to its actual driver. The driver’s `configuration` property must be the same object as the configuration supplied to the integration. The runtime retains those exact identities when it issues the execution.

A provider configuration by itself does not bind a driver. A different entry, module custody, or driver does not satisfy the binding. Use only the execution handle supplied by the integration. Do not construct one, serialize one, or keep one for a later request.

## Keep asynchronous work inside the callback

`withScope` invokes its callback synchronously and returns the callback result unchanged. If the callback returns a promise or thenable, `withScope` returns that same value. Await inside the callback to keep its async continuation in the selected scope.

For asynchronous work, return the result from the callback and await it at the producer call site:

```ts
import { withScope } from "hesperia/server";

function handle(
  execution: Parameters<typeof withScope>[0],
  loadPage: () => Promise<string>,
): Promise<Response> {
  return withScope(execution, async () => {
    const page = await loadPage();
    return new Response(page);
  });
}
```

Nested calls use the execution passed to each call. After a nested callback finishes, its enclosing callback continues in the enclosing execution scope. Concurrent callbacks retain their own execution scope across awaits. Keep execution handles local to the callback instead of storing them in shared mutable state.

The code after an outer `await withScope(...)` continues in the caller scope. Only the callback and its async continuations run in the selected execution.

## Handle errors and retirement separately

The runtime rejects a copied, unknown, stale, or revoked handle synchronously. It also rejects a handle whose entry or module-custody association no longer matches its captured Runtime record. The callback does not run for a rejected handle.

A synchronous callback throw escapes unchanged. If the callback returns a rejected promise, `withScope` returns that same promise and the caller receives its rejection. Handle that rejection at the call site.

`withScope` does not create or close an execution. The native host’s fixed producer can return its operation object synchronously while that operation remains pending. The runtime keeps admission for new provider work open until the producer’s original operation settles. Returning the operation object, a callback result, or a response does not by itself settle that operation.

After the producer settles, physical retirement of admitted provider operations and resources follows its own native cleanup joins. The callback result and response do not replace those joins.
