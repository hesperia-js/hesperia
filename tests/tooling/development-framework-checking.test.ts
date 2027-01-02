import { expect, test } from "bun:test";
import { realpathSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { checkProjectModules } from "../../packages/compiler/src/checking.ts";
import { ModuleResolver } from "../../packages/compiler/src/module-resolution.ts";
import { resolveDevelopmentNativeTargetPolicy } from "../../packages/hosting/src/native-target-policy.ts";
import { developmentFrameworkCheckingFiles } from "../../packages/tooling/src/project.ts";
import {
  createDevelopmentFilesystemServerEntrySource,
  createFilesystemServerPlansSource,
} from "../../packages/tooling/src/server-composition.ts";

test("checks installed development bridge imports through the common framework declarations", async () => {
  const workspace = resolve(import.meta.dir, "../..");
  const root = join(import.meta.dir, "fixtures/applications/development-native-ssr");
  const framework = join(workspace, "packages/hesperia");
  const hosting = join(workspace, "packages/hosting");
  const aeolia = realpathSync(join(workspace, "node_modules/aeolia"));
  const runtime = join(framework, "dist/development/runtime");
  const roles = {
    runtime: realpathSync(join(runtime, "index.js")),
    owner: realpathSync(join(runtime, "owner.js")),
    nativeOwner: realpathSync(join(runtime, "native-owner.js")),
    scheduler: realpathSync(join(runtime, "scheduler.js")),
    aeolia: realpathSync(join(aeolia, "dist/index.js")),
    hosting: realpathSync(join(hosting, "dist/development/server-request.js")),
  };

  function source(filename: string) {
    return { filename, moduleURL: pathToFileURL(filename).href };
  }

  const manifests = [
    { filename: join(framework, "package.json"), packageName: "hesperia" },
    { filename: join(hosting, "package.json"), packageName: "@hesperia/hosting" },
    { filename: join(aeolia, "package.json"), packageName: "aeolia" },
  ];
  const checkingFiles = await developmentFrameworkCheckingFiles(roles, manifests);

  expect(checkingFiles.map(({ filename }) => basename(filename))).toEqual([
    "index.d.ts",
    "owner.d.ts",
    "native-owner.d.ts",
    "scheduler.d.ts",
    "server-request.d.ts",
  ]);

  const plans = createFilesystemServerPlansSource(root, []);
  const request = {
    filename: join(root, ".hesperia/generated/server-request.ts"),
    source: [
      'import type { createFilesystemServerEntry } from "@hesperia/hosting/internal";',
      "type Input = Parameters<typeof createFilesystemServerEntry>[0];",
      'export declare function createEntryInput(identity: string, plans: readonly unknown[]): Omit<Input, "nativeRuntime" | "closureBindings" | "moduleCustody" | "runRequestSessionLifetime">;',
    ].join("\n"),
  };
  const entry = createDevelopmentFilesystemServerEntrySource(
    root,
    request.filename,
    plans.filename,
    "development-framework-checking",
    {
      runtime: source(roles.runtime),
      owner: source(roles.owner),
      nativeOwner: source(roles.nativeOwner),
      scheduler: source(roles.scheduler),
      aeolia: source(roles.aeolia),
      hosting: source(roles.hosting),
    },
  );
  const bridge = entry.nativeOwnerBridge;

  if (!bridge) throw new Error("The development entry has no generated native bridge");

  const policy = resolveDevelopmentNativeTargetPolicy({
    version: 1,
    runtime: "bun",
    profile: "hono",
  });
  const modules = [{ filename: entry.filename, source: entry.source }, bridge, request, plans];
  const probe = {
    filename: join(root, ".hesperia/generated/bridge-type-probe.mts"),
    source: [
      'import { __hesperia_development_framework_v1 as framework } from "./__hesperia_native_owner_v1.mts";',
      "type IsAny<T> = 0 extends (1 & T) ? true : false;",
      'const bridge = framework.nativeOwner.createNativeModuleEntryBridge("probe");',
      "export const typed: IsAny<typeof bridge.createEntry> = false;",
    ].join("\n"),
  };

  async function check(consumer: typeof probe) {
    const inputs = [...modules, consumer];
    const resolution = new ModuleResolver(
      root,
      new Map(inputs.map(({ filename, source }) => [filename, source])),
      "development",
      {},
      new Map(),
      policy.conditions,
    );

    return checkProjectModules(inputs, { root, resolution, additionalFiles: checkingFiles });
  }

  expect((await check(probe)).diagnostics).toEqual([]);
  const denied = await check({
    ...probe,
    source: probe.source + "\nexport const missing = bridge.__hesperiaUnissuedMember;\n",
  });

  expect(denied.diagnostics.map(({ code }) => code)).toEqual(["TS2339"]);
});
