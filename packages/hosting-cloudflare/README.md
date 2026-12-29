# Cloudflare hosting adapter

The package exposes the fixed Durable Object from `@hesperia/hosting-cloudflare` and the named `ArtifactCache` WorkerEntrypoint from `@hesperia/hosting-cloudflare/worker`. These routes resolve only under the `workerd` condition.

To build the adapter from a source checkout, run this command from the package directory with Wrangler 4.156.0:

```sh
wrangler types worker-configuration.d.ts --config wrangler.runtime.jsonc --include-env=false --include-runtime=true
```

`wrangler.runtime.jsonc` supplies the Workerd compatibility date and flags. It is not an application deployment configuration.

Generate the application’s `Env` separately from its actual Worker configuration and bindings. The adapter does not define an application `Env`.
