import { join } from "node:path";

const app = process.cwd();
const entry = join(app, "emitted/package/fixtures/grpc-browser.mjs");
const build = await Bun.build({
  entrypoints: [entry],
  target: "browser",
  format: "esm",
  root: app,
  metafile: true,
});

if (!build.success || !build.metafile || build.outputs.length !== 1)
  throw new AggregateError(build.logs, "Installed gRPC browser application failed to bundle");

process.stdout.write(
  JSON.stringify({ metafile: build.metafile, script: await build.outputs[0]!.text() }),
);
