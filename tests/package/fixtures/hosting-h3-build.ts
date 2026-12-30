import { writeSync } from "node:fs";
import { prepareBuild, writeBuild } from "@hesperia/tooling";

const [application, runtime] = process.argv.slice(2);

if (!application || (runtime !== "node" && runtime !== "bun"))
  throw new TypeError("Expected an application directory and the selected node or bun H3 profile");

const expectedIdentity =
  runtime === "node" ? "hesperia.target/node-fetch/1" : "hesperia.target/bun-h3/1";

function h3ProducerPhase(
  phase:
    | "prepare-start"
    | "prepare-returned"
    | "validation-start"
    | "validation-complete"
    | "write-start"
    | "write-returned",
): void {
  if (process.argv[4] !== "--observe-h3-producer") return;

  try {
    writeSync(2, `HESPERIA_H3_PRODUCER ${phase}\n`);
  } catch {
    // Diagnostics must not change the producer result.
  }
}

h3ProducerPhase("prepare-start");
const prepared = await prepareBuild(application);

h3ProducerPhase("prepare-returned");
h3ProducerPhase("validation-start");

if (prepared.buildKind !== "production-server-v3" || prepared.control.kind !== "server")
  throw new TypeError("The installed producer did not create a server build");

const target = prepared.control.productionTarget.declaration;
const targetMatches =
  runtime === "node"
    ? target.version === 1 && target.runtime === "node" && target.profile === "fetch"
    : target.version === 1 && target.runtime === "bun" && target.profile === "h3";

if (prepared.control.productionTarget.descriptorIdentity !== expectedIdentity || !targetMatches)
  throw new TypeError("The installed producer did not create the selected H3 server build");

if (
  !prepared.hosting.serverPages.some(
    (page) =>
      page.projection.producer === "ssr" &&
      page.projection.activation === "hydrate" &&
      page.projection.delivery === "complete" &&
      page.projection.hydrationMismatch === "client-remount",
  )
)
  throw new TypeError("The completed H3 build has no complete SSR hydration page");

h3ProducerPhase("validation-complete");
h3ProducerPhase("write-start");
const buildDirectory = await writeBuild(application, prepared);

h3ProducerPhase("write-returned");

process.stdout.write(
  JSON.stringify({
    buildDirectory,
    descriptorIdentity: prepared.control.productionTarget.descriptorIdentity,
    target: prepared.control.productionTarget.declaration,
    pageCount: prepared.hosting.serverPages.length,
  }) + "\n",
);
