import { prepareBuild, writeBuild } from "@hesperia/tooling";

const [application] = process.argv.slice(2);

if (!application) throw new TypeError("Expected the Node/fetch application directory");

const prepared = await prepareBuild(application);

if (
  prepared.buildKind !== "production-server-v3" ||
  prepared.control.kind !== "server" ||
  prepared.control.productionTarget.descriptorIdentity !== "hesperia.target/node-fetch/1" ||
  prepared.control.productionTarget.declaration.runtime !== "node" ||
  prepared.control.productionTarget.declaration.profile !== "fetch"
)
  throw new TypeError("The installed producer did not create a completed Node/fetch server build");

if (
  !prepared.hosting.serverPages.some(
    (page) =>
      page.projection.producer === "ssr" &&
      page.projection.activation === "hydrate" &&
      page.projection.delivery === "complete" &&
      page.projection.hydrationMismatch === "client-remount",
  )
)
  throw new TypeError("The completed Node/fetch build has no complete SSR hydration page");

const buildDirectory = await writeBuild(application, prepared);

process.stdout.write(
  `${JSON.stringify({
    buildDirectory,
    descriptorIdentity: prepared.control.productionTarget.descriptorIdentity,
    target: prepared.control.productionTarget.declaration,
    pageCount: prepared.hosting.serverPages.length,
  })}\n`,
);
