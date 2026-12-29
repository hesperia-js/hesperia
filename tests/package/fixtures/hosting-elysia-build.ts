import { resolveNativeTargetPolicy } from "@hesperia/hosting/internal";
import { prepareBuild, writeBuild } from "@hesperia/tooling";

const [applicationRoot, delivery] = process.argv.slice(2);

if (!applicationRoot) throw new TypeError("Expected the Bun/Elysia application directory");

if (delivery !== "complete" && delivery !== "progressive")
  throw new TypeError("Expected complete or progressive delivery");

if (Bun.version !== "1.4.4") throw new TypeError("Expected Bun 1.4.4, found " + Bun.version);

function observeProducer() {
  try {
    const key = Symbol.for("hesperia.tooling.server-build.v1");

    if (Object.hasOwn(process, key)) return;

    Object.defineProperty(process, key, { value: delivery, configurable: true });

    return () => {
      try {
        Reflect.deleteProperty(process, key);
      } catch {
        // Preserve the producer result during diagnostic cleanup.
      }
    };
  } catch {
    return;
  }
}

const stopObserving = observeProducer();

try {
  process.stderr.write(`Elysia ${delivery}: prepareBuild started\n`);
  const prepared = await prepareBuild(applicationRoot);

  process.stderr.write(`Elysia ${delivery}: prepareBuild finished\n`);

  if (
    prepared.buildKind !== "production-server-v3" ||
    prepared.control.kind !== "server" ||
    prepared.control.productionTarget.descriptorIdentity !== "hesperia.target/bun-elysia/1" ||
    prepared.control.productionTarget.declaration.runtime !== "bun" ||
    prepared.control.productionTarget.declaration.profile !== "elysia"
  )
    throw new TypeError("The installed producer did not create a Bun/Elysia server build");

  const target = prepared.control.productionTarget.declaration;
  const nativePolicy = resolveNativeTargetPolicy(target);

  if (
    nativePolicy.binding.descriptorIdentity !== "hesperia.target/bun-elysia/1" ||
    nativePolicy.moduleABI !== "bun-captured-esm-v1"
  )
    throw new TypeError("The Bun/Elysia target did not resolve its owned native module ABI");

  const hasSelectedPage = prepared.hosting.serverPages.some(
    (page) =>
      page.projection.producer === "ssr" &&
      page.projection.activation === "hydrate" &&
      page.projection.delivery === delivery &&
      page.projection.hydrationMismatch === "client-remount",
  );

  if (!hasSelectedPage)
    throw new TypeError(
      "The Bun/Elysia build has no SSR hydration page for the requested delivery",
    );

  process.stderr.write(`Elysia ${delivery}: writeBuild started\n`);
  const buildDirectory = await writeBuild(applicationRoot, prepared);

  process.stderr.write(`Elysia ${delivery}: writeBuild finished\n`);

  process.stdout.write(
    JSON.stringify({
      buildDirectory,
      descriptorIdentity: prepared.control.productionTarget.descriptorIdentity,
      target,
      moduleABI: nativePolicy.moduleABI,
      pageCount: prepared.hosting.serverPages.length,
      delivery,
    }) + "\n",
  );
} finally {
  stopObserving?.();
}
