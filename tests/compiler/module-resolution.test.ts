import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { ModuleResolver } from "../../packages/compiler/src/module-resolution.ts";
import {
  NativeModuleResolver,
  type NativeResolutionPolicy,
} from "../../packages/compiler/src/native-module-resolution.ts";
import {
  resolveNativeTargetPolicy,
  resolveCloudflareNativeTargetPolicy,
} from "../../packages/hosting/src/native-target-policy.ts";

function temporaryProject(): string {
  const parent = resolve(import.meta.dir, "../../.hesperia");

  mkdirSync(parent, { recursive: true });

  return mkdtempSync(join(parent, "module-resolution-"));
}

function write(root: string, filename: string, contents: string): string {
  const path = join(root, filename);

  mkdirSync(dirname(path), { recursive: true });

  writeFileSync(path, contents);

  return path;
}

function writePackage(
  root: string,
  name: string,
  manifest: unknown,
  files: Record<string, string>,
) {
  const directory = join(root, "node_modules", name);

  mkdirSync(directory, { recursive: true });

  const packageFields = manifest && typeof manifest === "object" ? manifest : {};

  writeFileSync(join(directory, "package.json"), JSON.stringify({ name, ...packageFields }));

  for (const [filename, source] of Object.entries(files)) {
    const path = join(directory, filename);

    mkdirSync(dirname(path), { recursive: true });

    writeFileSync(path, source);
  }
}

function packageOriginFixture(root: string) {
  const issuerSource = 'import { value } from "shared"; export { value };';
  const otherImporterSource = "export {};";
  const issuer = write(root, "application/composition.ts", issuerSource);
  const otherImporter = write(root, "application/other.ts", otherImporterSource);
  const entrySource = "export const value = 1;";

  writePackage(root, "shared", { exports: "./index.js" }, { "index.js": entrySource });

  const entry = join(root, "node_modules/shared/index.js");
  const manifest = join(root, "node_modules/shared/package.json");
  const manifestSource = JSON.stringify({ name: "shared", exports: "./index.js" });
  const resolver = new ModuleResolver(
    root,
    new Map([
      [issuer, issuerSource],
      [otherImporter, otherImporterSource],
    ]),
    "production",
  );

  return {
    alias: "hesperia:runtime-alias/test",
    entry,
    entrySource,
    issuer,
    issuerSource,
    manifest,
    manifestSource,
    otherImporter,
    resolver,
  };
}

function sha256(source: string): string {
  return `sha256-${createHash("sha256").update(source).digest("hex")}`;
}

function resolverPolicy(
  policy: ReturnType<typeof resolveNativeTargetPolicy>,
): NativeResolutionPolicy {
  const { progressivePolicy: _progressivePolicy, ...resolver } = policy;

  return resolver as NativeResolutionPolicy;
}

const nativeTargets = [
  { version: 1, runtime: "node", profile: "fetch" },
  { version: 1, runtime: "bun", profile: "elysia" },
  { version: 1, runtime: "bun", profile: "hono" },
  { version: 1, runtime: "bun", profile: "h3" },
] as const;

test.each([...nativeTargets])(
  "native package selection and generated forks use the declared policy: %j",
  (target) => {
    const root = temporaryProject();

    try {
      const source = 'import "native-conditions";';
      const app = write(root, "app.ts", source);

      writePackage(
        root,
        "native-conditions",
        {
          exports: {
            ".": {
              browser: "./browser.js",
              production: "./mode.js",
              bun: "./bun.js",
              node: "./node.js",
              import: "./import.js",
              default: "./default.js",
            },
            "./ordered": {
              import: "./import.js",
              node: "./node.js",
              bun: "./bun.js",
            },
          },
        },
        {
          "browser.js": "export const selected = 'browser';",
          "mode.js": "export const selected = 'mode';",
          "bun.js": "export const selected = 'bun';",
          "node.js": "export const selected = 'node';",
          "import.js": "export const selected = 'import';",
          "default.js": "export const selected = 'default';",
        },
      );

      const policy = resolverPolicy(resolveNativeTargetPolicy(target));
      const expectedDescriptor =
        target.runtime === "node"
          ? "hesperia.target/node-fetch/1"
          : `hesperia.target/bun-${target.profile}/1`;

      expect(policy.binding).toMatchObject({
        declaration: target,
        descriptorIdentity: expectedDescriptor,
        descriptorRevision: 1,
      });
      expect(policy.moduleABI).toBe(
        target.runtime === "node" ? "node-captured-esm-v1" : "bun-captured-esm-v1",
      );

      const resolver = new NativeModuleResolver(
        root,
        new Map([[app, source]]),
        "production",
        policy,
      );
      const selected = resolver.resolve(app, "native-conditions");

      expect(selected).toMatchObject({
        kind: "resolved",
        source: `export const selected = '${target.runtime}';`,
        provenance: { conditionPath: [".", target.runtime] },
      });

      const generated = join(root, ".hesperia/server-entry.js");
      const generatedId = "hesperia:server/test";

      expect(resolver.resolve(app, generatedId)).toMatchObject({ kind: "failure" });

      const parentSnapshot = resolver.snapshot();
      const fork = resolver.forkWithGeneratedSources(
        new Map([[generated, 'import "native-conditions"; import "native-conditions/ordered";']]),
        new Map([[generatedId, generated]]),
      );

      expect(fork.resolve(app, generatedId)).toMatchObject({
        kind: "resolved",
        filename: generated,
      });

      expect(fork.resolve(generated, "native-conditions")).toMatchObject({
        kind: "resolved",
        source: `export const selected = '${target.runtime}';`,
        provenance: { conditionPath: [".", target.runtime] },
      });

      expect(fork.resolve(generated, "native-conditions/ordered")).toMatchObject({
        kind: "resolved",
        source: "export const selected = 'import';",
        provenance: { conditionPath: ["./ordered", "import"] },
      });

      expect(fork.snapshot().conditions).toEqual(policy.conditions);

      expect(resolver.snapshot()).toEqual(parentSnapshot);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test.each([...nativeTargets])(
  "native externals retain policy facts and require an actual captured importer: %j",
  (target) => {
    const root = temporaryProject();

    try {
      const source = 'import "node:fs";';
      const app = write(root, "app.ts", source);
      const policy = resolverPolicy(resolveNativeTargetPolicy(target));
      const resolver = new NativeModuleResolver(
        root,
        new Map([[app, source]]),
        "production",
        policy,
      );
      const external = resolver.resolve(app, "node:fs");

      expect(external).toMatchObject({
        kind: "external",
        specifier: "node:fs",
        binding: policy.binding,
        moduleABI: policy.moduleABI,
        runtimeVersion: policy.runtimeVersion,
        conditions: policy.conditions,
        provenance: policy.provenance,
      });

      expect(external).not.toHaveProperty("filename");

      expect(external).not.toHaveProperty("source");

      expect(external).not.toHaveProperty("digest");

      expect(resolver.resolve(join(root, "uncaptured.ts"), "node:fs")).toMatchObject({
        kind: "failure",
        code: "MODULE_NOT_FOUND",
        message: expect.stringContaining("no captured importer"),
      });

      for (const specifier of ["fs", "node:worker_threads", "bun:sqlite"]) {
        expect(resolver.resolve(app, specifier)).toMatchObject({
          kind: "failure",
          code: "HOST_IMPORT",
        });
      }

      expect(resolver.resolve(app, "bun")).toMatchObject(
        target.runtime === "bun"
          ? { kind: "external", specifier: "bun" }
          : { kind: "failure", code: "PACKAGE_NOT_FOUND" },
      );

      const snapshot = resolver.snapshot();

      expect(snapshot.sources).toEqual([
        { filename: app, source, digest: expect.stringMatching(/^sha256-/) },
      ]);

      expect(snapshot.edges[0]).toMatchObject({
        observed: { from: app, specifier: "node:fs", outcome: "external" },
        result: external,
      });

      expect(snapshot.edges).toHaveLength(6);

      const restricted = new NativeModuleResolver(root, new Map([[app, source]]), "production", {
        ...policy,
        externalModules: ["node:fs"],
      });

      expect(restricted.resolve(app, "node:fs")).toMatchObject({
        kind: "external",
        conditions: policy.conditions,
      });
      expect(restricted.resolve(app, "node:crypto")).toMatchObject({
        kind: "failure",
        code: "HOST_IMPORT",
      });
      expect(resolver.resolve(app, "node:crypto")).toMatchObject({
        kind: "external",
        specifier: "node:crypto",
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test("Cloudflare builtin selection remains distinct from generic Workerd and browser imports", () => {
  const root = temporaryProject();

  try {
    const source = 'import { DurableObject } from "cloudflare:workers";';
    const app = write(root, "app.ts", source);
    const sources = new Map([[app, source]]);
    const target = { version: 1, runtime: "workerd", profile: "module-worker" } as const;
    const generic = resolverPolicy(resolveNativeTargetPolicy(target));
    const cloudflare = resolverPolicy(resolveCloudflareNativeTargetPolicy(target));
    const resolver = new NativeModuleResolver(root, sources, "production", cloudflare);
    const external = resolver.resolve(app, "cloudflare:workers");

    expect(external).toMatchObject({
      kind: "external",
      specifier: "cloudflare:workers",
      binding: cloudflare.binding,
      conditions: cloudflare.conditions,
    });
    expect(external).not.toHaveProperty("source");
    expect(external).not.toHaveProperty("filename");
    expect(resolver.resolve(join(root, "uncaptured.ts"), "cloudflare:workers")).toMatchObject({
      kind: "failure",
      code: "MODULE_NOT_FOUND",
    });
    expect(
      new ModuleResolver(root, sources, "production").resolve(app, "cloudflare:workers"),
    ).toMatchObject({
      kind: "failure",
      code: "HOST_IMPORT",
    });

    const genericResolver = new NativeModuleResolver(root, sources, "production", generic);

    expect(genericResolver.resolve(app, "cloudflare:workers")).toMatchObject({
      kind: "failure",
      code: "HOST_IMPORT",
    });

    for (const specifier of ["node:async_hooks", "node:util/types"])
      expect(genericResolver.resolve(app, specifier)).toMatchObject({
        kind: "external",
        specifier,
      });

    for (const policy of [generic, cloudflare]) {
      expect(
        () =>
          new NativeModuleResolver(
            root,
            sources,
            "production",
            policy,
            new Map([["cloudflare:workers", app]]),
          ),
      ).toThrow(/host capability|native external/u);
      expect(
        new NativeModuleResolver(root, sources, "production", policy).resolve(
          app,
          "cloudflare:other",
        ).kind,
      ).toBe("failure");
    }

    expect(
      () =>
        new NativeModuleResolver(root, sources, "production", {
          ...cloudflare,
          externalModules: [...cloudflare.externalModules, "cloudflare:other"],
        }),
    ).toThrow("fixed module-worker cohort");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("native snapshots retain first source, manifest and failure observations", () => {
  const root = temporaryProject();

  try {
    const source =
      'import "stable"; import "late"; import "native:entry"; import "hesperia:server/additional";';
    const entrySource = "export const entry = 1;";
    const entry = write(root, "entry.ts", entrySource);
    const app = write(root, "app.ts", source);

    writePackage(
      root,
      "stable",
      { exports: "./entry.js" },
      { "entry.js": "export const value = 1;" },
    );

    const resolver = new NativeModuleResolver(
      root,
      new Map([[app, source]]),
      "production",
      resolverPolicy(resolveNativeTargetPolicy(nativeTargets[0])),
    );

    expect(resolver.captureCompilerEntry(entry)).toMatchObject({
      filename: entry,
      source: entrySource,
    });
    expect(resolver.resolveCompilerEntry(app, "native:entry", entry)).toMatchObject({
      kind: "resolved",
      filename: entry,
      source: entrySource,
    });
    const first = resolver.resolve(app, "stable");
    const missing = resolver.resolve(app, "late");
    const importer = join(root, ".hesperia/additional-entry.js");
    const uncaptured = join(root, ".hesperia/still-uncaptured.js");
    const generatedId = "hesperia:server/additional";

    expect(resolver.resolve(importer, "stable")).toMatchObject({
      kind: "failure",
      message: expect.stringContaining("no captured importer"),
    });

    expect(resolver.resolve(importer, "node:fs")).toMatchObject({
      kind: "failure",
      code: "MODULE_NOT_FOUND",
      message: expect.stringContaining("no captured importer"),
    });

    const absentImporter = resolver.resolve(uncaptured, generatedId);
    const snapshot = resolver.snapshot();

    expect(first).toMatchObject({ kind: "resolved", source: "export const value = 1;" });

    expect(missing).toMatchObject({ kind: "failure", code: "PACKAGE_NOT_FOUND" });

    writePackage(
      root,
      "stable",
      { exports: "./replacement.js" },
      {
        "entry.js": "export const value = 2;",
        "replacement.js": "export const value = 3;",
      },
    );

    writePackage(
      root,
      "late",
      { exports: "./entry.js" },
      { "entry.js": "export const late = true;" },
    );

    const generatedSource = 'import "stable"; import "late"; import "node:fs";';
    const fork = resolver.forkWithGeneratedSources(
      new Map([[importer, generatedSource]]),
      new Map([[generatedId, importer]]),
    );

    expect(fork.snapshot().edges).toContainEqual({
      observed: {
        from: uncaptured,
        specifier: generatedId,
        outcome: "failed",
        failureCode: "MODULE_NOT_FOUND",
      },
      result: absentImporter,
    });

    expect(fork.resolve(app, generatedId)).toMatchObject({
      kind: "resolved",
      filename: importer,
      source: generatedSource,
    });
    expect(fork.snapshot().sources.map((item) => item.filename)).toContain(importer);
    expect(fork.resolve(importer, "node:fs")).toMatchObject({
      kind: "external",
      specifier: "node:fs",
    });
    expect(fork.resolve(app, "native:entry")).toMatchObject({
      kind: "resolved",
      filename: entry,
      source: entrySource,
    });
    expect(fork.resolve(importer, "stable")).toEqual(first);

    expect(fork.resolve(importer, "late")).toMatchObject({
      kind: "failure",
      code: "PACKAGE_NOT_FOUND",
    });

    expect(resolver.resolve(app, "stable")).toEqual(first);

    expect(resolver.resolve(app, "late")).toEqual(missing);

    expect(resolver.snapshot()).toEqual(snapshot);

    expect(snapshot.manifests).toContainEqual(
      expect.objectContaining({
        source: JSON.stringify({ name: "stable", exports: "./entry.js" }),
      }),
    );

    expect(Object.isFrozen(snapshot.sources[0])).toBe(true);

    expect(Object.isFrozen(snapshot.edges[0]?.result)).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("native generated entries cannot disguise host imports or export conflicting captures", () => {
  const root = temporaryProject();

  try {
    const source = "export {};";
    const app = write(root, "app.ts", source);
    const selected = write(root, "runtime.js", "export const runtime = 1;");
    const alternate = write(root, "alternate.js", "export const runtime = 2;");
    const policy = resolverPolicy(resolveNativeTargetPolicy(nativeTargets[0]));
    const resolver = new NativeModuleResolver(root, new Map([[app, source]]), "production", policy);

    expect(resolver.resolveCompilerEntry(app, "node:worker_threads", selected)).toMatchObject({
      kind: "failure",
      code: "HOST_IMPORT",
    });

    expect(resolver.capturedSources.map((entry) => entry.filename)).not.toContain(selected);

    for (const specifier of ["node:fs", "node:worker_threads", "fs", "bun:sqlite"]) {
      expect(() =>
        resolver.forkWithGeneratedSources(
          new Map([[selected, "export const runtime = 1;"]]),
          new Map([[specifier, selected]]),
        ),
      ).toThrow(TypeError);
    }

    expect(resolver.resolveCompilerEntry(app, "hesperia/runtime", selected)).toMatchObject({
      kind: "resolved",
      filename: selected,
      source: "export const runtime = 1;",
    });

    expect(resolver.resolveCompilerEntry(app, "hesperia/runtime", alternate)).toMatchObject({
      kind: "failure",
      message: expect.stringContaining("conflicts"),
    });

    expect(() => resolver.snapshot()).toThrow("conflicting capture decisions");

    expect(() => resolver.forkWithGeneratedSources(new Map(), new Map())).toThrow(
      "conflicting capture decisions",
    );

    const generatedResolver = new NativeModuleResolver(
      root,
      new Map([[app, source]]),
      "production",
      policy,
    );
    const generated = join(root, ".hesperia/generated.js");

    generatedResolver.captureGeneratedSource(generated, "export const value = 1;");

    expect(() =>
      generatedResolver.captureGeneratedSource(generated, "export const value = 2;"),
    ).toThrow("Generated module identity changed after capture");

    expect(() => generatedResolver.snapshot()).toThrow("conflicting capture decisions");

    const other = new NativeModuleResolver(root, new Map([[app, source]]), "production", policy);

    const generatedSource = "export const value = 1;";

    expect(other.captureGeneratedSource(generated, generatedSource)).toMatchObject({
      filename: generated,
      source: generatedSource,
    });
    expect(other.resolveGeneratedEntry(app, "native:generated", generated)).toMatchObject({
      kind: "resolved",
      filename: generated,
      source: generatedSource,
    });
    expect(
      other.resolveGeneratedEntry(app, "native:generated", join(root, "different.ts")),
    ).toMatchObject({
      kind: "failure",
      code: "MODULE_NOT_FOUND",
      message: expect.stringContaining("conflicts with its previously captured resolution"),
    });
    expect(() => other.snapshot()).toThrow("conflicting capture decisions");
    expect(() => other.forkWithGeneratedSources(new Map(), new Map())).toThrow(
      "conflicting capture decisions",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the browser resolver never remaps the host-only env entry", () => {
  const root = temporaryProject();

  try {
    const app = write(root, "app.tsx", "export default 1;");

    write(root, "safe.ts", "export const env = () => 'browser';");

    const resolver = new ModuleResolver(root, new Map(), "production", {
      "hesperia/env": "./safe.ts",
    });

    expect(resolver.resolve(app, "hesperia/env")).toMatchObject({
      kind: "failure",
      code: "HOST_IMPORT",
      message: expect.stringContaining("hesperia/env"),
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("linked imports and the compiler entry share one captured module identity", () => {
  const root = temporaryProject();

  try {
    const entry = write(root, "packages/shared/index.js", "export const state = {};");

    write(
      root,
      "packages/shared/package.json",
      JSON.stringify({ name: "shared", exports: "./index.js" }),
    );

    const app = write(root, "application/app.ts", "");
    const library = write(root, "library/index.js", "");

    for (const location of ["application", "library"]) {
      const modules = join(root, location, "node_modules");

      mkdirSync(modules, { recursive: true });

      symlinkSync(join(root, "packages/shared"), join(modules, "shared"), "junction");
    }

    const resolver = new ModuleResolver(root, new Map(), "development");
    const applicationImport = resolver.resolve(app, "shared");
    const native = new NativeModuleResolver(
      root,
      new Map([
        [app, ""],
        [library, ""],
      ]),
      "development",
      resolverPolicy(resolveNativeTargetPolicy(nativeTargets[0])),
    );
    const nativeImport = native.resolve(app, "shared");

    writeFileSync(entry, "throw new Error('must keep captured bytes');");

    const libraryImport = resolver.resolve(library, "shared");
    const runtimeImport = resolver.resolveCompilerEntry(app, "runtime", entry);

    expect(applicationImport.kind).toBe("resolved");

    expect(libraryImport.kind).toBe("resolved");

    expect(runtimeImport.kind).toBe("resolved");

    if (
      applicationImport.kind !== "resolved" ||
      libraryImport.kind !== "resolved" ||
      runtimeImport.kind !== "resolved"
    )
      return;

    expect(libraryImport.filename).toBe(applicationImport.filename);

    expect(runtimeImport.filename).toBe(applicationImport.filename);

    expect(libraryImport.source).toBe("export const state = {};");

    expect(runtimeImport.source).toBe(applicationImport.source);

    const selected = {
      kind: "resolved",
      filename: entry,
      source: "export const state = {};",
    };

    expect(nativeImport).toMatchObject(selected);
    expect(native.resolve(library, "shared")).toMatchObject(selected);
    expect(
      native.resolveCompilerEntry(
        app,
        "runtime",
        join(root, "library/node_modules/shared/index.js"),
      ),
    ).toMatchObject(selected);

    const virtual = join(root, ".hesperia/generated/entry.js");
    const fork = native.forkWithGeneratedSources(
      new Map([[virtual, "export {};"]]),
      new Map([["generated-entry", virtual]]),
    );

    expect(fork.resolveGeneratedEntry(app, "generated-entry", virtual)).toMatchObject({
      kind: "resolved",
      filename: virtual,
      source: "export {};",
    });
    expect(fork.resolve(app, "shared")).toMatchObject(selected);
    expect(fork.snapshot().sources.filter((source) => source.filename === entry)).toHaveLength(1);

    const packageEdge = resolver.capturedEdges.find(
      (edge) => edge.from === app && edge.specifier === "shared",
    );

    expect(packageEdge).toMatchObject({
      from: app,
      specifier: "shared",
      outcome: "resolved",
      resolvedFilename: join(root, "packages/shared/index.js"),
      resolvedDigest: `sha256-${createHash("sha256").update("export const state = {};").digest("hex")}`,
      conditionPath: [],
      provenance: {
        conditions: ["browser", "default", "development", "import"].sort(),
        conditionPath: [],
        packageName: "shared",
        packageSubpath: ".",
        packageManifest: join(root, "packages/shared/package.json"),
      },
    });

    const compilerEntryEdge = resolver.capturedEdges.find(
      (edge) => edge.from === app && edge.specifier === "runtime",
    );

    expect(compilerEntryEdge?.resolvedDigest).toBe(
      `sha256-${createHash("sha256").update("export const state = {};").digest("hex")}`,
    );

    expect(compilerEntryEdge?.provenance?.conditionPath).toEqual(["compiler-entry", "runtime"]);

    expect(compilerEntryEdge?.provenance?.packageName).toBeUndefined();

    expect(compilerEntryEdge?.provenance?.packageSubpath).toBeUndefined();

    expect(compilerEntryEdge?.provenance?.packageManifest).toBeUndefined();

    expect(resolver.capturedSources).toHaveLength(1);

    expect(
      resolver.capturedManifests.filter((manifest) => manifest.packageName === "shared"),
    ).toHaveLength(1);

    const lateRequest = "./node_modules/shared/late.js";
    const missing = resolver.resolve(app, lateRequest);

    expect(missing).toMatchObject({ kind: "failure", code: "MODULE_NOT_FOUND" });

    const lateSource = "export const late = 1;";
    const late = write(root, "packages/shared/late.js", lateSource);
    const sibling = write(root, "packages/shared/sibling.js", "export {};");

    expect(resolver.resolve(app, lateRequest)).toEqual(missing);
    expect(resolver.resolve(app, "./node_modules/shared/sibling.js")).toMatchObject({
      kind: "resolved",
      filename: sibling,
      source: "export {};",
    });

    const fresh = new ModuleResolver(root, new Map(), "development");

    expect(fresh.resolve(app, lateRequest)).toMatchObject({
      kind: "resolved",
      filename: late,
      source: lateSource,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("binds immutable package origins to generated aliases and preserves coherent forks", () => {
  const root = temporaryProject();

  try {
    const fixture = packageOriginFixture(root);

    fixture.resolver.bindGeneratedAliasToPackageRequest(fixture.issuer, "shared", fixture.alias);

    const origins = fixture.resolver.capturedGeneratedAliasOrigins;

    expect(origins).toEqual([
      {
        aliasSpecifier: fixture.alias,
        issuerFilename: fixture.issuer,
        issuerSourceDigest: sha256(fixture.issuerSource),
        requestSpecifier: "shared",
        resolvedFilename: fixture.entry,
        resolvedDigest: sha256(fixture.entrySource),
        effectiveConditions: ["browser", "default", "import", "production"],
        conditionPath: [],
        packageName: "shared",
        packageSubpath: ".",
        packageManifest: fixture.manifest,
        packageManifestDigest: sha256(fixture.manifestSource),
      },
    ]);

    expect(Object.isFrozen(origins)).toBe(true);

    expect(Object.isFrozen(origins[0])).toBe(true);

    expect(Object.isFrozen(origins[0]?.effectiveConditions)).toBe(true);

    expect(Object.isFrozen(origins[0]?.conditionPath)).toBe(true);

    fixture.resolver.bindGeneratedAliasToPackageRequest(fixture.issuer, "shared", fixture.alias);

    expect(fixture.resolver.capturedGeneratedAliasOrigins).toEqual(origins);

    const aliasResult = fixture.resolver.resolve(fixture.otherImporter, fixture.alias);

    expect(aliasResult).toMatchObject({
      kind: "resolved",
      filename: fixture.entry,
      source: fixture.entrySource,
    });

    const aliasEdge = fixture.resolver.capturedEdges.find(
      (item) => item.from === fixture.otherImporter && item.specifier === fixture.alias,
    );

    expect(aliasEdge?.provenance?.conditionPath).toEqual(["generated-entry", fixture.alias]);

    expect(aliasEdge?.provenance?.packageManifest).toBeUndefined();

    const fork = fixture.resolver.forkWithGeneratedSources(
      new Map(),
      new Map([[fixture.alias, fixture.entry]]),
    );

    expect(fork.capturedGeneratedAliasOrigins).toEqual(origins);

    expect(fork.resolve(fixture.otherImporter, fixture.alias)).toMatchObject({
      kind: "resolved",
      filename: fixture.entry,
      source: fixture.entrySource,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("accepts and canonicalizes an existing linked alias for the selected package source", () => {
  const root = temporaryProject();

  try {
    const fixture = packageOriginFixture(root);
    const linkedDirectory = join(root, "application/shared-link");

    symlinkSync(join(root, "node_modules/shared"), linkedDirectory, "junction");

    const linkedEntry = join(linkedDirectory, "index.js");
    const resolver = new ModuleResolver(
      root,
      new Map([
        [fixture.issuer, fixture.issuerSource],
        [fixture.otherImporter, "export {};"],
        [linkedEntry, fixture.entrySource],
      ]),
      "production",
      {},
      new Map([[fixture.alias, linkedEntry]]),
    );

    resolver.bindGeneratedAliasToPackageRequest(fixture.issuer, "shared", fixture.alias);

    expect(resolver.resolve(fixture.otherImporter, fixture.alias)).toMatchObject({
      kind: "resolved",
      filename: fixture.entry,
      source: fixture.entrySource,
    });

    expect(resolver.capturedGeneratedAliasOrigins).toMatchObject([
      {
        aliasSpecifier: fixture.alias,
        resolvedFilename: fixture.entry,
        resolvedDigest: sha256(fixture.entrySource),
      },
    ]);

    const lateRequest = "./shared-link/late.js";
    const missing = resolver.resolve(fixture.issuer, lateRequest);

    expect(missing).toMatchObject({ kind: "failure", code: "MODULE_NOT_FOUND" });

    const lateSource = "export const late = 1;";
    const late = write(root, "node_modules/shared/late.js", lateSource);

    expect(resolver.resolve(fixture.issuer, lateRequest)).toEqual(missing);

    const fresh = new ModuleResolver(root, new Map(), "production");

    expect(fresh.resolve(fixture.issuer, lateRequest)).toMatchObject({
      kind: "resolved",
      filename: late,
      source: lateSource,
      digest: sha256(lateSource),
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("retains the actual order of conditional package exports", () => {
  const root = temporaryProject();

  try {
    const issuerSource = 'import { value } from "conditioned";';
    const issuer = write(root, "application/composition.ts", issuerSource);
    const entrySource = "export const value = 1;";
    const manifestValue = {
      name: "conditioned",
      exports: {
        ".": {
          import: "./import.js",
          browser: "./browser.js",
          default: "./default.js",
        },
      },
    };
    const manifestSource = JSON.stringify(manifestValue);

    writePackage(
      root,
      "conditioned",
      { exports: manifestValue.exports },
      {
        "import.js": entrySource,
        "browser.js": "export const value = 2;",
        "default.js": "export const value = 3;",
      },
    );

    const entry = join(root, "node_modules/conditioned/import.js");
    const manifest = join(root, "node_modules/conditioned/package.json");
    const alias = "hesperia:runtime-alias/conditioned";
    const resolver = new ModuleResolver(root, new Map([[issuer, issuerSource]]), "production");

    resolver.bindGeneratedAliasToPackageRequest(issuer, "conditioned", alias);

    expect(resolver.capturedGeneratedAliasOrigins).toEqual([
      {
        aliasSpecifier: alias,
        issuerFilename: issuer,
        issuerSourceDigest: sha256(issuerSource),
        requestSpecifier: "conditioned",
        resolvedFilename: entry,
        resolvedDigest: sha256(entrySource),
        effectiveConditions: ["browser", "default", "import", "production"],
        conditionPath: [".", "import"],
        packageName: "conditioned",
        packageSubpath: ".",
        packageManifest: manifest,
        packageManifestDigest: sha256(manifestSource),
      },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("requires an issuer that was already captured by the resolver", () => {
  const root = temporaryProject();

  try {
    const issuer = write(root, "application/composition.ts", 'import "shared";');

    writePackage(root, "shared", { exports: "./index.js" }, { "index.js": "export {};" });

    const resolver = new ModuleResolver(root, new Map(), "production");

    expect(() =>
      resolver.bindGeneratedAliasToPackageRequest(issuer, "shared", "hesperia:runtime-alias/test"),
    ).toThrow("issuer was not already captured");

    expect(resolver.capturedSources).toEqual([]);

    expect(resolver.capturedManifests).toEqual([]);

    expect(resolver.capturedEdges).toEqual([]);

    expect(resolver.capturedGeneratedAliasOrigins).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("does not promote a cached compiler entry into package origin", () => {
  const root = temporaryProject();

  try {
    const fixture = packageOriginFixture(root);

    fixture.resolver.resolveCompilerEntry(fixture.issuer, "shared", fixture.entry);

    expect(() =>
      fixture.resolver.bindGeneratedAliasToPackageRequest(fixture.issuer, "shared", fixture.alias),
    ).toThrow("not an intact package selection");

    expect(fixture.resolver.capturedGeneratedAliasOrigins).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("refuses package origin after a cached resolution result is mutated", () => {
  const root = temporaryProject();

  try {
    const fixture = packageOriginFixture(root);
    const selected = fixture.resolver.resolve(fixture.issuer, "shared");

    expect(selected.kind).toBe("resolved");

    if (selected.kind !== "resolved") throw new Error("The package fixture did not resolve");

    expect(Reflect.set(selected, "source", "export const value = 2;")).toBe(true);

    expect(() =>
      fixture.resolver.bindGeneratedAliasToPackageRequest(fixture.issuer, "shared", fixture.alias),
    ).toThrow("no intact captured edge");

    expect(fixture.resolver.capturedGeneratedAliasOrigins).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("revalidates a bound origin after a cached resolution result is mutated", () => {
  const root = temporaryProject();

  try {
    const fixture = packageOriginFixture(root);
    const selected = fixture.resolver.resolve(fixture.issuer, "shared");

    expect(selected.kind).toBe("resolved");

    if (selected.kind !== "resolved") throw new Error("The package fixture did not resolve");

    fixture.resolver.bindGeneratedAliasToPackageRequest(fixture.issuer, "shared", fixture.alias);

    expect(fixture.resolver.capturedGeneratedAliasOrigins).toHaveLength(1);

    expect(Reflect.set(selected, "source", "export const value = 2;")).toBe(true);

    expect(() => fixture.resolver.capturedGeneratedAliasOrigins).toThrow("no intact captured edge");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("refuses conflicting alias mappings and earlier failed alias requests", () => {
  const root = temporaryProject();

  try {
    const fixture = packageOriginFixture(root);
    const conflictingFilename = write(root, "other-runtime.js", "export const value = 3;");
    const resolver = new ModuleResolver(
      root,
      new Map([
        [fixture.issuer, fixture.issuerSource],
        [fixture.otherImporter, "export {};"],
        [conflictingFilename, "export const value = 3;"],
      ]),
      "production",
      {},
      new Map([[fixture.alias, conflictingFilename]]),
    );

    expect(() =>
      resolver.bindGeneratedAliasToPackageRequest(fixture.issuer, "shared", fixture.alias),
    ).toThrow("does not select its captured package source");

    expect(resolver.capturedGeneratedAliasOrigins).toEqual([]);

    expect(resolver.resolve(fixture.otherImporter, fixture.alias)).toMatchObject({
      kind: "resolved",
      filename: conflictingFilename,
      source: "export const value = 3;",
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }

  const failedAliasRoot = temporaryProject();

  try {
    const fixture = packageOriginFixture(failedAliasRoot);
    const priorAlias = fixture.resolver.resolve(fixture.otherImporter, fixture.alias);

    expect(priorAlias.kind).toBe("failure");

    expect(() =>
      fixture.resolver.bindGeneratedAliasToPackageRequest(fixture.issuer, "shared", fixture.alias),
    ).toThrow("conflicting cached request");

    expect(fixture.resolver.capturedGeneratedAliasOrigins).toEqual([]);

    expect(
      fixture.resolver.capturedEdges.filter((item) => item.specifier === fixture.alias),
    ).toMatchObject([{ outcome: "failed" }]);
  } finally {
    rmSync(failedAliasRoot, { recursive: true, force: true });
  }
});

test("a generated fork cannot preserve an origin after replacing its package request", () => {
  const root = temporaryProject();

  try {
    const fixture = packageOriginFixture(root);

    fixture.resolver.bindGeneratedAliasToPackageRequest(fixture.issuer, "shared", fixture.alias);

    expect(() =>
      fixture.resolver.forkWithGeneratedSources(new Map(), new Map([["shared", fixture.entry]])),
    ).toThrow("invalidates the package origin request");

    expect(fixture.resolver.capturedGeneratedAliasOrigins).toHaveLength(1);

    expect(() =>
      fixture.resolver.forkWithGeneratedSources(
        new Map([[fixture.issuer, "export {};"]]),
        new Map(),
      ),
    ).toThrow("changes bytes owned by alias origin");

    expect(() =>
      fixture.resolver.forkWithGeneratedSources(
        new Map([[fixture.entry, "export const value = 2;"]]),
        new Map(),
      ),
    ).toThrow("changes bytes owned by alias origin");

    expect(() =>
      fixture.resolver.forkWithGeneratedSources(new Map([[fixture.manifest, "{}"]]), new Map()),
    ).toThrow("changes manifest bytes owned by alias origin");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("resolved file identity follows the host filesystem's case behavior", () => {
  const root = temporaryProject();

  try {
    const app = write(root, "app.tsx", "export default 1;");
    const upper = write(root, "Theme.tsx", 'export const marker = "Upper";');
    const lower =
      process.platform === "win32"
        ? join(root, "theme.tsx")
        : write(root, "theme.tsx", 'export const marker = "Lower";');
    const resolver = new ModuleResolver(root, new Map(), "production");
    const first = resolver.resolve(app, "./Theme.tsx");
    const second = resolver.resolve(app, "./theme.tsx");

    expect(first.kind).toBe("resolved");

    expect(second.kind).toBe("resolved");

    if (first.kind !== "resolved" || second.kind !== "resolved") return;

    expect(first.filename).toBe(upper);

    expect(first.source).toContain('marker = "Upper"');

    if (process.platform === "win32") {
      expect(second.filename).toBe(upper);

      expect(second.source).toBe(first.source);
    } else {
      expect(second.filename).toBe(lower);

      expect(second.source).toContain('marker = "Lower"');

      expect(resolver.capturedSources).toHaveLength(2);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test.each(["development", "production"] as const)(
  "selects the mode-specific browser export and records its condition path: %s",
  (mode) => {
    const root = temporaryProject();

    try {
      const app = write(root, "app.tsx", "export default 1;");

      writePackage(
        root,
        "conditions",
        {
          exports: {
            ".": {
              browser: {
                development: "./development.js",
                production: "./production.js",
              },
              import: "./import.js",
              default: "./default.js",
            },
          },
        },
        {
          "development.js": "export const source = 'development';",
          "production.js": "export const source = 'production';",
          "import.js": "export const source = 'import';",
          "default.js": "export const source = 'default';",
        },
      );

      const resolver = new ModuleResolver(
        root,
        new Map([[join(root, "app.tsx"), "export default 1;"]]),
        mode,
      );
      const result = resolver.resolve(app, "conditions");

      expect(result.kind).toBe("resolved");

      if (result.kind !== "resolved") return;

      const selectedSource = `export const source = '${mode}';`;
      const selectedFilename = join(root, "node_modules/conditions", `${mode}.js`);
      const selectedDigest = `sha256-${createHash("sha256").update(selectedSource).digest("hex")}`;
      const selectedConditionPath = [".", "browser", mode];
      const selectedConditions = ["browser", "default", mode, "import"].sort();

      expect(result.source).toBe(selectedSource);

      expect(result.provenance.conditionPath).toEqual(selectedConditionPath);

      expect(result.provenance.conditions).toEqual(selectedConditions);

      expect(resolver.capturedEdges).toEqual([
        {
          from: app,
          specifier: "conditions",
          outcome: "resolved",
          resolvedFilename: selectedFilename,
          resolvedDigest: selectedDigest,
          conditionPath: selectedConditionPath,
          provenance: {
            conditions: selectedConditions,
            conditionPath: selectedConditionPath,
            packageName: "conditions",
            packageSubpath: ".",
            packageManifest: join(root, "node_modules/conditions/package.json"),
          },
        },
      ]);

      const edge = resolver.capturedEdges[0]!;

      expect(Object.isFrozen(edge.provenance)).toBe(true);

      expect(Object.isFrozen(edge.provenance?.conditions)).toBe(true);

      expect(Object.isFrozen(edge.provenance?.conditionPath)).toBe(true);

      expect(resolver.capturedEdges).toHaveLength(1);

      expect(edge.provenance).not.toBe(result.provenance);

      expect(edge.provenance?.conditions).not.toBe(result.provenance.conditions);

      expect(edge.provenance?.conditionPath).not.toBe(result.provenance.conditionPath);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test("resolution does not treat a browser condition as a capability-safety claim", () => {
  const root = temporaryProject();

  try {
    const app = join(root, "app.tsx");

    writeFileSync(app, "export default 1;");

    writePackage(
      root,
      "unsafe-browser",
      { exports: { browser: "./browser.js", default: "./default.js" } },
      {
        "browser.js": "import fs from 'node:fs'; export const value = fs;",
        "default.js": "export const value = 'default';",
      },
    );

    const result = new ModuleResolver(
      root,
      new Map([[app, "export default 1;"]]),
      "production",
    ).resolve(app, "unsafe-browser");

    expect(result.kind).toBe("resolved");

    if (result.kind === "resolved") expect(result.source).toContain("node:fs");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Bun package capture distinguishes an import-free exporter from indirect and unowned requests", async () => {
  const root = temporaryProject();

  try {
    const cases = [
      ["local-export", 'module.exports = { value: "local" };', []],
      ["computed-loader", 'module.exports = globalThis["require"]("./hidden");', undefined],
      [
        "aliased-loader",
        'const receiver=globalThis;const key="re"+"quire";module.exports=receiver[key]("./hidden");',
        undefined,
      ],
      ["dynamic-loader", "module.exports = require(request);", undefined],
      ["comment-only", "/* module.exports */ exports.value = 1;", undefined],
      ["prototype-read", "const text = Function.prototype.toString; export { text };", []],
    ] as const;
    const appSource = cases.map(([name]) => "import " + JSON.stringify(name) + ";").join("\n");
    const app = write(root, "app.ts", appSource);
    const authoredSource = cases[0][1];
    const authored = write(root, "own.js", authoredSource);
    const inputs = new Map([
      [app, appSource],
      [authored, authoredSource],
    ]);

    for (const [name, source] of cases)
      writePackage(
        root,
        name,
        { exports: { ".": { node: "./entry.js", default: "./other.mjs" } } },
        { "entry.js": source, "other.mjs": "export default 1;", "hidden.js": "module.exports=1;" },
      );

    const policy = resolverPolicy(resolveNativeTargetPolicy(nativeTargets[2]));
    const checked = new ModuleResolver(
      root,
      inputs,
      "production",
      {},
      new Map(),
      policy.conditions,
    );

    await checked.prepareBunPackageEntries(policy.externalModules);
    const runtime = new NativeModuleResolver(
      root,
      inputs,
      "production",
      policy,
      new Map(),
      checked,
    );

    expect(runtime.capturedPackageRequires(authored, authoredSource)).toBeUndefined();

    for (const [name, source, calls] of cases) {
      const file = join(root, "node_modules", name, "entry.js");

      expect(runtime.capturedPackageRequires(file, source)).toBeUndefined();
      expect(runtime.resolve(app, name)).toMatchObject({
        kind: "resolved",
        filename: file,
        source,
      });
      expect(runtime.capturedPackageRequires(file, source)).toStrictEqual(calls);
      expect(runtime.capturedPackageRequires(file, source + " ")).toBeUndefined();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("bare packages without exports resolve their declared module within the package", async () => {
  const root = temporaryProject();

  try {
    const source =
      'import { name } from "graphql-tag"; export { name as again } from "graphql-tag"; export default name;';
    const app = write(root, "app.tsx", source);
    const inputs = new Map([[app, source]]);
    const packages = [
      ["graphql-tag", "./lib/index.js"],
      ["@wry/equality", "lib/index.js"],
      ["@wry/trie", "lib/index.js"],
      ["@wry/caches", "lib/index.js"],
      ["optimism", "lib/index.js"],
    ] as const;

    for (const [name, module] of packages)
      writePackage(
        root,
        name,
        { name, module, main: "main.cjs" },
        {
          "main.cjs": 'module.exports = { name: "wrong" };',
          "lib/index.js": `export const name = ${JSON.stringify(name)};`,
        },
      );

    const resolver = new ModuleResolver(root, inputs, "production");

    const node = new ModuleResolver(root, inputs, "production", {}, new Map(), [
      "node",
      "import",
      "default",
    ]);

    const policy = resolverPolicy(resolveNativeTargetPolicy(nativeTargets[2]));
    const checked = new ModuleResolver(
      root,
      inputs,
      "production",
      {},
      new Map(),
      policy.conditions,
    );

    await checked.prepareBunPackageEntries(policy.externalModules);
    await node.prepareBunPackageEntries(policy.externalModules);

    const native = new NativeModuleResolver(
      root,
      inputs,
      "production",
      policy,
      new Map(),
      checked,
    ).forkWithGeneratedSources(new Map(), new Map());
    const selected = {
      kind: "resolved",
      filename: join(root, "node_modules/graphql-tag/lib/index.js"),
      source: 'export const name = "graphql-tag";',
    };

    const bunEntry = {
      ...selected,
      provenance: { conditionPath: ["bun-build", "import-statement", "import-statement"] },
    };

    expect(checked.resolve(app, "graphql-tag")).toMatchObject(bunEntry);
    expect(native.resolve(app, "graphql-tag")).toMatchObject(bunEntry);

    const worker = new NativeModuleResolver(
      root,
      inputs,
      "production",
      resolverPolicy(
        resolveNativeTargetPolicy({ version: 1, runtime: "workerd", profile: "module-worker" }),
      ),
    );

    expect(worker.resolve(app, "graphql-tag")).toMatchObject({
      ...selected,
      provenance: { conditionPath: [] },
    });
    expect(native.resolve(app, "graphql-tag/lib/index.js")).toMatchObject({
      kind: "failure",
      code: "EXPORTS_NO_MATCH",
    });
    expect(native.resolve(app, "graphql-tag/")).toMatchObject({
      kind: "failure",
      code: "EXPORTS_NO_MATCH",
    });

    expect(node.resolve(app, "graphql-tag")).toMatchObject({
      kind: "failure",
      code: "EXPORTS_NO_MATCH",
    });

    for (const [name] of packages) {
      expect(resolver.resolve(app, name)).toMatchObject({
        kind: "resolved",
        filename: join(root, "node_modules", name, "lib/index.js"),
        provenance: { packageName: name, packageSubpath: ".", conditionPath: [] },
      });
      expect(resolver.resolve(app, name + "/")).toMatchObject({
        kind: "failure",
        code: "EXPORTS_NO_MATCH",
      });
      expect(resolver.resolve(app, `${name}/lib/index.js`)).toMatchObject({
        kind: "failure",
        code: "EXPORTS_NO_MATCH",
      });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("browser module files stay pinned across importers and generated forks", () => {
  const root = temporaryProject();

  try {
    const app = write(root, "app.ts", "");
    const other = write(root, "other.ts", "");
    const original = "export const marker = 148;";

    writePackage(root, "early", { module: "entry.js" }, { "entry.js": original });

    writePackage(root, "late", { module: "entry.js" }, {});

    const resolver = new ModuleResolver(root, new Map(), "production");
    const selected = resolver.resolve(app, "early");

    expect(selected).toMatchObject({ kind: "resolved", source: original });

    expect(resolver.resolve(app, "late")).toMatchObject({
      kind: "failure",
      code: "MODULE_NOT_FOUND",
      from: app,
    });

    const generated = join(root, ".hesperia/generated.ts");
    const fork = resolver.forkWithGeneratedSources(new Map([[generated, "export {};"]]), new Map());
    const destination = join(root, "node_modules/late/entry.js");

    renameSync(join(root, "node_modules/early/entry.js"), destination);

    for (const [snapshot, importer] of [
      [resolver, other],
      [fork, generated],
    ] as const) {
      expect(snapshot.resolve(importer, "early")).toStrictEqual(selected);

      expect(snapshot.resolve(importer, "late")).toMatchObject({
        kind: "failure",
        code: "MODULE_NOT_FOUND",
        from: importer,
        specifier: "late",
      });
    }

    const fresh = new ModuleResolver(root, new Map(), "production");

    expect(fresh.resolve(other, "early")).toMatchObject({
      kind: "failure",
      code: "MODULE_NOT_FOUND",
    });

    expect(fresh.resolve(other, "late")).toMatchObject({
      kind: "resolved",
      filename: destination,
      source: original,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("module fallback preserves project declaration selection and package self-reference rules", () => {
  const root = temporaryProject();

  try {
    writePackage(
      root,
      "typed-module",
      { module: "lib/index.js", types: "./lib/index.d.ts" },
      {
        "lib/index.js": "export const value = 1;",
        "lib/index.d.ts": "export declare const value: number;",
      },
    );
    const own = write(root, "own/src.js", "export default 1;");

    write(root, "own/package.json", JSON.stringify({ name: "own", module: "src.js" }));
    const resolver = new ModuleResolver(root, new Map([[own, "export default 1;"]]), "production");

    expect(resolver.resolveProjectTypesTarget("typed-module")).toMatchObject({
      kind: "resolved",
      filename: join(root, "node_modules/typed-module/lib/index.d.ts"),
    });
    expect(resolver.resolve(own, "own")).toMatchObject({
      kind: "failure",
      code: "PACKAGE_NOT_FOUND",
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("module fallback preserves explicit exports and rejects invalid or escaping targets", () => {
  const root = temporaryProject();

  try {
    const app = write(root, "app.tsx", "export default 1;");
    const files = { "lib/index.js": "export const value = 1;" };

    writePackage(root, "blocked-module", { exports: null, module: "lib/index.js" }, files);
    writePackage(root, "unmatched-module", { exports: {}, module: "lib/index.js" }, files);
    writePackage(root, "missing-module", { module: "lib/missing.js" }, files);
    writePackage(root, "non-string-module", { module: 1 }, files);
    writePackage(root, "escape-module", { module: "../outside.js" }, files);
    writePackage(root, "encoded-module", { module: "%2e%2e/outside.js" }, files);
    writePackage(root, "linked-module", { module: "linked/outside.js" }, {});
    writePackage(
      root,
      "commonjs-entry",
      { module: "entry.cjs" },
      { "entry.cjs": "module.exports = 1;" },
    );
    writePackage(
      root,
      "types-entry",
      { module: "entry.d.ts" },
      { "entry.d.ts": "export declare const value: number;" },
    );
    writePackage(
      root,
      "directory-entry",
      { module: "entry.js" },
      { "entry.js/index.js": "export const value = 1;" },
    );
    const outside = write(root, "outside/outside.js", "export const outside = true;");

    symlinkSync(dirname(outside), join(root, "node_modules/linked-module/linked"), "junction");
    const resolver = new ModuleResolver(root, new Map([[app, "export default 1;"]]), "production");

    expect(resolver.resolve(app, "blocked-module")).toMatchObject({
      kind: "failure",
      code: "EXPORTS_BLOCKED",
    });
    expect(resolver.resolve(app, "unmatched-module")).toMatchObject({
      kind: "failure",
      code: "EXPORTS_NO_MATCH",
    });
    expect(resolver.resolve(app, "missing-module")).toMatchObject({
      kind: "failure",
      code: "MODULE_NOT_FOUND",
    });
    expect(resolver.resolve(app, "non-string-module")).toMatchObject({
      kind: "failure",
      code: "EXPORTS_NO_MATCH",
    });

    for (const name of [
      "escape-module",
      "encoded-module",
      "linked-module",
      "commonjs-entry",
      "types-entry",
      "directory-entry",
    ])
      expect(resolver.resolve(app, name)).toMatchObject({
        kind: "failure",
        code: "INVALID_PACKAGE_TARGET",
      });

    expect(resolver.capturedSources.some((source) => source.filename === outside)).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an unmatched exports map fails without falling back to main", () => {
  const root = temporaryProject();

  try {
    const app = join(root, "app.tsx");

    writeFileSync(app, "export default 1;");

    writePackage(
      root,
      "no-browser",
      { exports: { node: "./node.js" }, main: "./main.js" },
      {
        "node.js": "export const value = 'node';",
        "main.js": "export const value = 'main';",
      },
    );

    const result = new ModuleResolver(
      root,
      new Map([[app, "export default 1;"]]),
      "production",
    ).resolve(app, "no-browser");

    expect(result).toMatchObject({ kind: "failure", code: "EXPORTS_NO_MATCH" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("conditional export sugar only applies to the package root", () => {
  const root = temporaryProject();

  try {
    const app = write(root, "app.tsx", "export default 1;");

    writePackage(
      root,
      "sugar",
      { exports: { browser: "./browser.js", default: "./default.js" } },
      {
        "browser.js": "export const value = 'browser';",
        "default.js": "export const value = 'default';",
      },
    );

    const resolver = new ModuleResolver(root, new Map([[app, "export default 1;"]]), "production");

    expect(resolver.resolve(app, "sugar")).toMatchObject({ kind: "resolved" });

    expect(resolver.resolve(app, "sugar/hidden")).toMatchObject({
      kind: "failure",
      code: "EXPORTS_NO_MATCH",
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("exact exports win over wildcard exports and longer wildcards win over shorter ones", () => {
  const root = temporaryProject();

  try {
    const app = write(root, "app.tsx", "export default 1;");

    writePackage(
      root,
      "patterns",
      {
        exports: {
          "./*": "./broad/*.js",
          "./feature": "./exact.js",
          "./feature/*": "./specific/*.js",
        },
      },
      {
        "broad/feature.js": "export const value = 'broad';",
        "exact.js": "export const value = 'exact';",
        "specific/item.js": "export const value = 'specific';",
      },
    );

    const resolver = new ModuleResolver(root, new Map([[app, "export default 1;"]]), "production");
    const exact = resolver.resolve(app, "patterns/feature");
    const specific = resolver.resolve(app, "patterns/feature/item");

    expect(exact.kind === "resolved" ? exact.source : "").toContain("exact");

    expect(specific.kind === "resolved" ? specific.source : "").toContain("specific");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a matched conditional null blocks later conditions while array null permits fallback", () => {
  const root = temporaryProject();

  try {
    const app = write(root, "app.tsx", "export default 1;");

    writePackage(
      root,
      "null-conditions",
      { exports: { browser: null, default: "./default.js" } },
      { "default.js": "export const value = 'default';" },
    );

    writePackage(
      root,
      "null-array",
      { exports: [null, "./fallback.js"] },
      { "fallback.js": "export const value = 'fallback';" },
    );

    const resolver = new ModuleResolver(root, new Map([[app, "export default 1;"]]), "production");

    expect(resolver.resolve(app, "null-conditions")).toMatchObject({
      kind: "failure",
      code: "EXPORTS_BLOCKED",
    });

    expect(resolver.resolve(app, "null-array")).toMatchObject({ kind: "resolved" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("malformed manifests are authoritative failures", () => {
  const root = temporaryProject();

  try {
    const app = write(root, "app.tsx", "export default 1;");
    const directory = join(root, "node_modules", "broken");

    mkdirSync(directory, { recursive: true });

    writeFileSync(join(directory, "package.json"), "{ invalid");

    const result = new ModuleResolver(
      root,
      new Map([[app, "export default 1;"]]),
      "production",
    ).resolve(app, "broken");

    expect(result).toMatchObject({ kind: "failure", code: "INVALID_PACKAGE" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("package target restrictions reject node_modules and dot segments but decode safe percent escapes", () => {
  const root = temporaryProject();

  try {
    const app = write(root, "app.tsx", "export default 1;");

    writePackage(
      root,
      "target-rules",
      {
        exports: {
          "./node": "./node_modules/file.js",
          "./dot": "././entry.js",
          "./space": "./foo%20bar.js",
        },
      },
      {
        "foo bar.js": "export const value = 'space';",
        "entry.js": "export const value = 'entry';",
      },
    );

    const resolver = new ModuleResolver(root, new Map([[app, "export default 1;"]]), "production");

    expect(resolver.resolve(app, "target-rules/node")).toMatchObject({
      kind: "failure",
      code: "INVALID_PACKAGE_TARGET",
    });

    expect(resolver.resolve(app, "target-rules/dot")).toMatchObject({
      kind: "failure",
      code: "INVALID_PACKAGE_TARGET",
    });

    const space = resolver.resolve(app, "target-rules/space");

    expect(space.kind === "resolved" ? space.source : "").toContain("space");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("integer condition keys are invalid package configuration", () => {
  const root = temporaryProject();

  try {
    const app = write(root, "app.tsx", "export default 1;");

    writePackage(
      root,
      "integer-condition",
      { exports: { "0": "./zero.js", default: "./default.js" } },
      {
        "zero.js": "export const value = 'zero';",
        "default.js": "export const value = 'default';",
      },
    );

    const result = new ModuleResolver(
      root,
      new Map([[app, "export default 1;"]]),
      "production",
    ).resolve(app, "integer-condition");

    expect(result).toMatchObject({ kind: "failure", code: "INVALID_PACKAGE" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("array resolution skips invalid targets but does not skip a valid missing target", () => {
  const root = temporaryProject();

  try {
    const app = join(root, "app.tsx");

    writeFileSync(app, "export default 1;");

    writePackage(
      root,
      "array-targets",
      { exports: ["../escape.js", "./missing.js", "./fallback.js"] },
      { "fallback.js": "export const value = 'fallback';" },
    );

    const result = new ModuleResolver(
      root,
      new Map([[app, "export default 1;"]]),
      "production",
    ).resolve(app, "array-targets");

    expect(result).toMatchObject({ kind: "failure", code: "MODULE_NOT_FOUND" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("captured dependency bytes remain stable after the file changes on disk", () => {
  const root = temporaryProject();

  try {
    const app = join(root, "app.tsx");

    writeFileSync(app, "export default 1;");

    writePackage(
      root,
      "stable",
      { exports: "./entry.js" },
      { "entry.js": "export const value = 'first';" },
    );

    const resolver = new ModuleResolver(root, new Map([[app, "export default 1;"]]), "production");
    const first = resolver.resolve(app, "stable");

    expect(first.kind).toBe("resolved");

    writeFileSync(
      join(root, "node_modules", "stable", "entry.js"),
      "export const value = 'second';",
    );

    const second = resolver.resolve(app, "stable");

    expect(second).toEqual(first);

    expect(
      resolver.capturedSources.find((item) =>
        item.filename.replaceAll("\\", "/").endsWith("stable/entry.js"),
      )?.source,
    ).toContain("first");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a failed self-reference does not fall through to a shadowing node_modules package", () => {
  const root = temporaryProject();

  try {
    const app = join(root, "app.tsx");

    writeFileSync(app, "export default 1;");

    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({ name: "shadowed", exports: { "./allowed": "./allowed.js" } }),
    );

    writeFileSync(join(root, "allowed.js"), "export const value = 'root';");

    writePackage(
      root,
      "shadowed",
      { exports: { "./missing": "./node_modules.js" } },
      { "node_modules.js": "export const value = 'shadow';" },
    );

    const result = new ModuleResolver(
      root,
      new Map([[app, "export default 1;"]]),
      "production",
    ).resolve(app, "shadowed/missing");

    expect(result).toMatchObject({ kind: "failure", code: "EXPORTS_NO_MATCH" });

    expect(result.kind === "resolved" ? result.filename : "").not.toContain("node_modules");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("missing manifest observations remain stable after a package appears on disk", () => {
  const root = temporaryProject();

  try {
    const app = write(root, "app.tsx", "export default 1;");
    const resolver = new ModuleResolver(root, new Map([[app, "export default 1;"]]), "production");
    const first = resolver.resolve(app, "late");

    expect(first).toMatchObject({ kind: "failure", code: "PACKAGE_NOT_FOUND" });

    writePackage(
      root,
      "late",
      { exports: "./entry.js" },
      { "entry.js": "export const value = 'late';" },
    );

    expect(resolver.resolve(app, "late")).toEqual(first);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a generated-source fork replaces only cached requests for newly supplied virtual IDs", () => {
  const root = temporaryProject();

  try {
    const app = write(root, "app.tsx", "export default 1;");
    const generatedId = "hesperia:plugin/test/answer";
    const bodyFilename = join(root, ".hesperia/plugin-project/answer.js");
    const resolver = new ModuleResolver(root, new Map([[app, "export default 1;"]]), "production");
    const cachedGeneratedFailure = resolver.resolve(app, generatedId);
    const cachedOrdinaryFailure = resolver.resolve(app, "still-missing");

    expect(cachedGeneratedFailure).toMatchObject({ kind: "failure" });

    expect(cachedOrdinaryFailure).toMatchObject({ kind: "failure" });

    const fork = resolver.forkWithGeneratedSources(
      new Map([[bodyFilename, "export const answer = 42;"]]),
      new Map([[generatedId, bodyFilename]]),
    );

    expect(fork.resolve(app, generatedId)).toMatchObject({
      kind: "resolved",
      filename: bodyFilename,
      source: "export const answer = 42;",
    });

    expect(fork.resolve(app, "still-missing")).toEqual(cachedOrdinaryFailure);

    expect(resolver.resolve(app, generatedId)).toEqual(cachedGeneratedFailure);

    expect(fork.capturedEdges.filter((item) => item.specifier === generatedId)).toMatchObject([
      { outcome: "resolved", resolvedFilename: bodyFilename },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("applies exact browser overrides to root-relative local modules", () => {
  const root = temporaryProject();

  try {
    const app = write(root, "app.tsx", 'import { value } from "some-package"; export { value };');
    const replacement = write(
      root,
      "src/browser-replacement.ts",
      "export const value = 'replacement';",
    );

    writePackage(
      root,
      "some-package",
      { exports: "./entry.js" },
      { "entry.js": "export const value = 'package';" },
    );

    const resolver = new ModuleResolver(root, new Map([[app, "export {};"]]), "production", {
      "some-package": "./src/browser-replacement.ts",
    });
    const selected = resolver.resolve(app, "some-package");

    expect(selected).toMatchObject({ kind: "resolved", filename: replacement });

    expect(selected.kind === "resolved" ? selected.source : "").toContain("replacement");

    expect(selected.kind === "resolved" ? selected.provenance.conditionPath : []).toEqual([
      "override",
      "some-package",
      "./src/browser-replacement.ts",
    ]);

    expect(resolver.resolve(app, "some-package/subpath")).toMatchObject({
      kind: "failure",
      code: "EXPORTS_NO_MATCH",
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("resolves bare override targets through browser package conditions without chaining overrides", () => {
  const root = temporaryProject();

  try {
    const app = write(root, "app.tsx", "export default 1;");

    writePackage(
      root,
      "source-package",
      { exports: { ".": { browser: "./browser.js", default: "./server.js" } } },
      {
        "browser.js": "export const value = 'browser';",
        "server.js": "export const value = 'server';",
      },
    );

    const resolver = new ModuleResolver(root, new Map([[app, "export {};"]]), "production", {
      "some-package": "source-package",
      "source-package": "./should-not-be-selected.ts",
    });
    const selected = resolver.resolve(app, "some-package");

    expect(selected).toMatchObject({
      kind: "resolved",
      filename: join(root, "node_modules/source-package/browser.js"),
    });

    expect(selected.kind === "resolved" ? selected.provenance.conditionPath : []).toEqual([
      "override",
      "some-package",
      "source-package",
      ".",
      "browser",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("does not treat inherited object properties as browser overrides", () => {
  const root = temporaryProject();

  try {
    const app = write(root, "app.tsx", "export default 1;");
    const resolver = new ModuleResolver(root, new Map([[app, "export {};"]]), "production", {});

    expect(resolver.resolve(app, "toString")).toMatchObject({
      kind: "failure",
      code: "PACKAGE_NOT_FOUND",
    });

    expect(resolver.resolve(app, "__proto__")).toMatchObject({
      kind: "failure",
      code: "PACKAGE_NOT_FOUND",
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a missing root-relative override never falls back to the generated directory", () => {
  const root = temporaryProject();

  try {
    const app = write(root, "app.tsx", "export default 1;");

    write(root, ".hesperia/src/replacement.ts", "export const value = 'wrong directory';");

    const resolver = new ModuleResolver(root, new Map([[app, "export default 1;"]]), "production", {
      "some-package": "./src/replacement.ts",
    });

    expect(resolver.resolve(app, "some-package")).toMatchObject({
      kind: "failure",
      code: "MODULE_NOT_FOUND",
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("applies exact relative import overrides and resolves targets from the project root", () => {
  const root = temporaryProject();
  const replacementName = `${basename(root)}-replacement.ts`;
  const replacement = join(dirname(root), replacementName);

  try {
    const app = write(
      root,
      "src/routes/+page.tsx",
      'import { value } from "./local.ts"; export { value };',
    );

    write(dirname(root), replacementName, "export const value = 'replacement';");

    const resolver = new ModuleResolver(root, new Map([[app, "export {};"]]), "production", {
      "./local.ts": `../${replacementName}`,
    });
    const selected = resolver.resolve(app, "./local.ts");

    expect(selected).toMatchObject({ kind: "resolved", filename: replacement });

    expect(selected.kind === "resolved" ? selected.source : "").toContain("replacement");
  } finally {
    rmSync(root, { recursive: true, force: true });

    rmSync(replacement, { force: true });
  }
});

test("resolves exact private imports from the nearest scope and ordered runtime conditions", () => {
  const root = temporaryProject();

  try {
    const outerManifest = {
      name: "outer",
      imports: { "#pick": "./outer.js", "#outer-only": "./outer-only.js" },
    };

    write(root, "package.json", JSON.stringify(outerManifest));
    write(root, "outer.js", "export const selected = 'outer';");
    write(root, "outer-only.js", "export const selected = 'outer-only';");

    const nestedManifest = {
      name: "nested",
      imports: {
        "#pick": {
          unknown: "./ignored.js",
          second: "./nested-second.js",
          first: "./nested-first.js",
          default: "./nested-default.js",
        },
        "#nested-condition": {
          first: { unknown: "./ignored.js" },
          second: "./nested-second.js",
          default: "./nested-default.js",
        },
        "#default": { default: "./default.js" },
        "#runtime": {
          types: "./types.d.ts",
          "types@>=5": "./versioned-types.d.ts",
          default: "./runtime.js",
        },
        "#encoded-runtime": "./runtime.%6A%73",
        "#runtime/contract": "./runtime-contract.js",
        "#unused/*": "./ignored.js",
      },
    };
    const nestedManifestPath = write(
      root,
      "application/package.json",
      JSON.stringify(nestedManifest),
    );
    const importer = write(
      root,
      "application/main.js",
      'import "#pick"; import "#nested-condition"; import "#default"; import "#runtime"; import "#encoded-runtime"; import "#runtime/contract"; import "#outer-only";',
    );
    const noMapManifest = { name: "no-map" };
    const noMapManifestPath = write(
      root,
      "application/no-map/package.json",
      JSON.stringify(noMapManifest),
    );
    const noMapImporter = write(root, "application/no-map/main.js", 'import "#outer-only";');

    const nestedSecond = "export const selected = 'nested-second';";
    const nestedDefault = "export const selected = 'nested-default';";
    const runtime = "export const selected = 'runtime';";
    const runtimeContract = "export const contract = true;";

    write(root, "application/nested-second.js", nestedSecond);

    write(root, "application/nested-first.js", "export const selected = 'nested-first';");

    write(root, "application/nested-default.js", nestedDefault);

    write(root, "application/default.js", nestedDefault);

    write(root, "application/runtime.js", runtime);

    write(root, "application/runtime-contract.js", runtimeContract);

    write(root, "application/types.d.ts", "export declare const selected: 'types';");

    write(root, "application/versioned-types.d.ts", "export declare const selected: 'versioned';");

    const resolver = new ModuleResolver(
      root,
      new Map([
        [
          importer,
          'import "#pick"; import "#nested-condition"; import "#default"; import "#runtime"; import "#encoded-runtime"; import "#runtime/contract"; import "#outer-only";',
        ],
        [noMapImporter, 'import "#outer-only";'],
      ]),
      "production",
      {},
      new Map(),
      ["first", "second", "types", "types@>=5"],
    );
    const picked = resolver.resolve(importer, "#pick");

    const nestedCondition = resolver.resolve(importer, "#nested-condition");

    const defaulted = resolver.resolve(importer, "#default");

    const runtimeSelected = resolver.resolve(importer, "#runtime");

    const encodedRuntimeSelected = resolver.resolve(importer, "#encoded-runtime");

    const runtimeContractSelected = resolver.resolve(importer, "#runtime/contract");

    const outerOnly = resolver.resolve(importer, "#outer-only");

    const noMapOuterOnly = resolver.resolve(noMapImporter, "#outer-only");

    expect(picked).toMatchObject({
      kind: "resolved",
      filename: join(root, "application/nested-second.js"),
      source: nestedSecond,
      provenance: { packageImport: "#pick", conditionPath: ["#pick", "second"] },
    });

    expect(defaulted).toMatchObject({
      kind: "resolved",
      filename: join(root, "application/default.js"),
      source: nestedDefault,
      provenance: { packageImport: "#default", conditionPath: ["#default", "default"] },
    });

    expect(nestedCondition).toMatchObject({
      kind: "resolved",
      filename: join(root, "application/nested-second.js"),
      source: nestedSecond,
      provenance: {
        packageImport: "#nested-condition",
        conditionPath: ["#nested-condition", "second"],
      },
    });

    expect(runtimeSelected).toMatchObject({
      kind: "resolved",
      filename: join(root, "application/runtime.js"),
      source: runtime,
      provenance: { packageImport: "#runtime", conditionPath: ["#runtime", "default"] },
    });

    expect(encodedRuntimeSelected).toMatchObject({
      kind: "resolved",
      filename: join(root, "application/runtime.js"),
      source: runtime,
      provenance: {
        packageImport: "#encoded-runtime",
        conditionPath: ["#encoded-runtime"],
      },
    });

    expect(runtimeContractSelected).toMatchObject({
      kind: "resolved",
      filename: join(root, "application/runtime-contract.js"),
      source: runtimeContract,
      provenance: { packageImport: "#runtime/contract", conditionPath: ["#runtime/contract"] },
    });

    expect(outerOnly).toMatchObject({ kind: "failure", code: "IMPORTS_NO_MATCH" });

    expect(noMapOuterOnly).toMatchObject({ kind: "failure", code: "IMPORTS_NO_MATCH" });

    const outerOnlyEdge = resolver.capturedEdges.find(
      (edge) => edge.from === importer && edge.specifier === "#outer-only",
    );
    const noMapEdge = resolver.capturedEdges.find(
      (edge) => edge.from === noMapImporter && edge.specifier === "#outer-only",
    );

    expect(outerOnlyEdge).toMatchObject({
      packageImportScope: {
        kind: "walked",
        terminal: { path: { requested: nestedManifestPath } },
      },
    });

    expect(noMapEdge).toMatchObject({
      packageImportScope: {
        kind: "walked",
        terminal: { kind: "manifest", path: { requested: noMapManifestPath } },
        selection: { kind: "none" },
      },
    });

    const pickEdge = resolver.capturedEdges.find((edge) => edge.specifier === "#pick");

    expect(pickEdge).toMatchObject({
      outcome: "resolved",
      packageImportScope: {
        kind: "walked",
        terminal: {
          kind: "manifest",
          path: { requested: nestedManifestPath },
          digest: sha256(JSON.stringify(nestedManifest)),
        },
        selection: {
          kind: "target",
          key: "#pick",
          conditionPath: ["#pick", "second"],
          targetPath: { requested: join(root, "application/nested-second.js") },
        },
      },
    });

    expect(resolver.capturedManifests).toContainEqual({
      filename: nestedManifestPath,
      source: JSON.stringify(nestedManifest),
      digest: sha256(JSON.stringify(nestedManifest)),
      packageName: "nested",
      exportsPresent: false,
      importsPresent: true,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("private imports retain exact refusal causes without falling through", () => {
  const root = temporaryProject();

  try {
    const importer = write(root, "app/main.js", 'import "#missing";');
    const manifest = {
      name: "finite-imports",
      imports: {
        "#missing": { custom: "./missing.js", default: "./available.js" },
        "#array": ["./available.js"],
        "#external": "other-package",
        "#query": "./available.js?raw",
        "#declaration": "./types.d.ts",
        "#blocked": null,
        "#types-only": { types: "./types.d.ts" },
        "#integer-condition": { "0": "./available.js" },
        "#primitive": 17,
        "#group/*": "./available.js",
      },
    };

    write(root, "app/package.json", JSON.stringify(manifest));
    const available = "export const value = 'available';";

    write(root, "app/available.js", available);
    write(root, "app/types.d.ts", "export declare const value: string;");

    const resolver = new ModuleResolver(
      root,
      new Map([[importer, 'import "#missing";']]),
      "production",
      {},
      new Map(),
      ["custom", "types"],
    );
    const missing = resolver.resolve(importer, "#missing");
    const array = resolver.resolve(importer, "#array");
    const external = resolver.resolve(importer, "#external");
    const queryTarget = resolver.resolve(importer, "#query");
    const declaration = resolver.resolve(importer, "#declaration");
    const blocked = resolver.resolve(importer, "#blocked");
    const typesOnly = resolver.resolve(importer, "#types-only");
    const integerCondition = resolver.resolve(importer, "#integer-condition");
    const primitive = resolver.resolve(importer, "#primitive");
    const matchingPattern = resolver.resolve(importer, "#group/item");
    const unrelatedPattern = resolver.resolve(importer, "#unrelated");

    expect(missing).toMatchObject({ kind: "failure", code: "MODULE_NOT_FOUND" });

    expect(array).toMatchObject({ kind: "failure", code: "PACKAGE_IMPORT_UNSUPPORTED" });

    expect(external).toMatchObject({ kind: "failure", code: "PACKAGE_IMPORT_UNSUPPORTED" });

    expect(queryTarget).toMatchObject({ kind: "failure", code: "INVALID_PACKAGE_TARGET" });

    expect(declaration).toMatchObject({ kind: "failure", code: "INVALID_PACKAGE_TARGET" });

    expect(resolver.capturedEdges.find((edge) => edge.specifier === "#declaration")).toMatchObject({
      packageImportScope: {
        kind: "walked",
        selection: { kind: "target", targetPath: null },
      },
    });

    expect(blocked).toMatchObject({ kind: "failure", code: "IMPORTS_BLOCKED" });

    expect(typesOnly).toMatchObject({ kind: "failure", code: "IMPORTS_NO_MATCH" });

    expect(integerCondition).toMatchObject({ kind: "failure", code: "INVALID_PACKAGE" });

    expect(primitive).toMatchObject({ kind: "failure", code: "INVALID_PACKAGE_TARGET" });

    expect(matchingPattern).toMatchObject({ kind: "failure", code: "PACKAGE_IMPORT_UNSUPPORTED" });

    expect(unrelatedPattern).toMatchObject({ kind: "failure", code: "IMPORTS_NO_MATCH" });

    expect(resolver.capturedEdges.find((edge) => edge.specifier === "#missing")).toMatchObject({
      outcome: "failed",
      failureCode: "MODULE_NOT_FOUND",
      packageImportScope: {
        kind: "walked",
        selection: {
          kind: "target",
          key: "#missing",
          conditionPath: ["#missing", "custom"],
          targetPath: { requested: join(root, "app/missing.js") },
        },
      },
    });

    expect(resolver.capturedEdges.find((edge) => edge.specifier === "#external")).toMatchObject({
      packageImportScope: {
        kind: "walked",
        selection: { kind: "target", targetPath: null },
      },
    });

    expect(resolver.capturedEdges.find((edge) => edge.specifier === "#types-only")).toMatchObject({
      packageImportScope: {
        kind: "walked",
        selection: { kind: "key", conditionPath: ["#types-only"] },
      },
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("private imports distinguish malformed, unreadable, absent-scope, and uncaptured issuers", () => {
  const root = temporaryProject();

  try {
    const malformedImporter = write(root, "malformed/main.js", 'import "#runtime";');
    const malformedManifest = write(root, "malformed/package.json", "{ invalid json");
    const nonObjectImporter = write(root, "non-object/main.js", 'import "#runtime";');
    const nonObjectManifest = write(root, "non-object/package.json", "null");
    const unreadableImporter = write(root, "unreadable/main.js", 'import "#runtime";');
    const noScopeImporter = write(
      root,
      "no-scope/node_modules/child/main.js",
      'import "#runtime";',
    );
    const uncapturedImporter = write(root, "uncaptured/main.js", 'import "#runtime";');

    mkdirSync(join(root, "unreadable/package.json"), { recursive: true });

    const resolver = new ModuleResolver(
      root,
      new Map([
        [malformedImporter, 'import "#runtime";'],
        [nonObjectImporter, 'import "#runtime";'],
        [unreadableImporter, 'import "#runtime";'],
        [noScopeImporter, 'import "#runtime";'],
      ]),
      "production",
    );
    const malformed = resolver.resolve(malformedImporter, "#runtime");
    const nonObject = resolver.resolve(nonObjectImporter, "#runtime");
    const unreadable = resolver.resolve(unreadableImporter, "#runtime");
    const noScope = resolver.resolve(noScopeImporter, "#runtime");
    const uncaptured = resolver.resolve(uncapturedImporter, "#runtime");

    expect(malformed).toMatchObject({ kind: "failure", code: "INVALID_PACKAGE" });

    expect(nonObject).toMatchObject({ kind: "failure", code: "INVALID_PACKAGE" });

    expect(unreadable).toMatchObject({ kind: "failure", code: "INVALID_PACKAGE" });

    expect(noScope).toMatchObject({ kind: "failure", code: "PACKAGE_NOT_FOUND" });

    expect(uncaptured).toMatchObject({ kind: "failure", code: "MODULE_NOT_FOUND" });

    expect(resolver.capturedManifests).toContainEqual({
      filename: malformedManifest,
      source: "{ invalid json",
      digest: sha256("{ invalid json"),
      exportsPresent: false,
      importsPresent: false,
    });

    const nonObjectCapture = resolver.capturedManifests.find(
      (manifest) => manifest.filename === nonObjectManifest,
    );

    expect(nonObjectCapture).toEqual({
      filename: nonObjectManifest,
      source: "null",
      digest: sha256("null"),
      exportsPresent: false,
      importsPresent: false,
    });

    expect(nonObjectCapture && Object.hasOwn(nonObjectCapture, "packageName")).toBe(false);

    expect(resolver.capturedEdges.find((edge) => edge.from === malformedImporter)).toMatchObject({
      packageImportScope: {
        kind: "walked",
        terminal: { kind: "manifest", path: { requested: malformedManifest } },
        selection: { kind: "none" },
      },
    });

    expect(resolver.capturedEdges.find((edge) => edge.from === unreadableImporter)).toMatchObject({
      packageImportScope: { kind: "walked", terminal: { kind: "unavailable-manifest" } },
    });

    expect(resolver.capturedEdges.find((edge) => edge.from === noScopeImporter)).toMatchObject({
      packageImportScope: { kind: "walked", terminal: { kind: "node_modules" } },
    });

    expect(resolver.capturedEdges.find((edge) => edge.from === uncapturedImporter)).toMatchObject({
      packageImportScope: { kind: "not-walked", reason: "uncaptured-issuer" },
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("private import refusal preserves first decisions against generated sources and entries", () => {
  const root = temporaryProject();

  try {
    const importer = write(root, "app/main.js", 'import "#present"; import "#missing";');
    const manifest = {
      name: "private-imports",
      imports: { "#present": "./present.js", "#missing": "./missing.js" },
    };
    const manifestSource = JSON.stringify(manifest);
    const manifestFilename = write(root, "app/package.json", manifestSource);
    const presentSource = "export const value = 'present';";
    const present = write(root, "app/present.js", presentSource);
    const missing = join(root, "app/missing.js");
    const resolver = new ModuleResolver(
      root,
      new Map([[importer, 'import "#present"; import "#missing";']]),
      "production",
    );
    const presentResult = resolver.resolve(importer, "#present");
    const missingResult = resolver.resolve(importer, "#missing");
    const beforeEdges = resolver.capturedEdges;
    const beforeSources = resolver.capturedSources;
    const beforeManifests = resolver.capturedManifests;

    expect(presentResult).toMatchObject({
      kind: "resolved",
      filename: present,
      source: presentSource,
    });

    expect(missingResult).toMatchObject({ kind: "failure", code: "MODULE_NOT_FOUND" });

    expect(() =>
      resolver.captureGeneratedSource(missing, "export const value = 'generated';"),
    ).toThrow("captured package-import path");

    expect(() =>
      resolver.forkWithGeneratedSources(
        new Map([[missing, "export const value = 'generated';"]]),
        new Map(),
      ),
    ).toThrow("captured package-import path");

    expect(() =>
      resolver.forkWithGeneratedSources(new Map(), new Map([["#present", present]])),
    ).toThrow("captured private import request #present");

    expect(resolver.resolveCompilerEntry(importer, "#present", present)).toMatchObject({
      kind: "failure",
      code: "PACKAGE_IMPORT_UNSUPPORTED",
    });

    expect(resolver.resolveGeneratedEntry(importer, "#present", present)).toMatchObject({
      kind: "failure",
      code: "PACKAGE_IMPORT_UNSUPPORTED",
    });

    expect(resolver.resolveCompilerEntry(importer, "#missing", missing)).toMatchObject({
      kind: "failure",
      code: "PACKAGE_IMPORT_UNSUPPORTED",
    });

    expect(resolver.resolveGeneratedEntry(importer, "#missing", missing)).toMatchObject({
      kind: "failure",
      code: "PACKAGE_IMPORT_UNSUPPORTED",
    });

    expect(resolver.capturedEdges).toEqual(beforeEdges);

    expect(resolver.capturedEdges.find((edge) => edge.specifier === "#present")).toMatchObject({
      outcome: "resolved",
      resolvedFilename: present,
      packageImportScope: { kind: "walked" },
    });

    expect(resolver.capturedEdges.find((edge) => edge.specifier === "#missing")).toMatchObject({
      outcome: "failed",
      failureCode: "MODULE_NOT_FOUND",
      packageImportScope: { kind: "walked" },
    });

    writeFileSync(
      join(root, "app/package.json"),
      JSON.stringify({
        name: "private-imports",
        imports: { "#present": "./replacement.js", "#missing": "./newly-created.js" },
      }),
    );

    writeFileSync(present, "export const value = 'changed';");

    writeFileSync(missing, "export const value = 'appeared';");

    const nextImporter = join(root, "app/next.js");
    const nextSource = 'import "#present"; import "#missing";';
    const fork = resolver.forkWithGeneratedSources(
      new Map([
        [nextImporter, nextSource],
        [manifestFilename, manifestSource],
      ]),
      new Map(),
    );
    const forkPresent = fork.resolve(nextImporter, "#present");
    const forkMissing = fork.resolve(nextImporter, "#missing");
    const capturedPresent = beforeSources.find((source) => source.filename === present);

    expect(forkPresent).toMatchObject({
      kind: "resolved",
      filename: present,
      source: presentSource,
    });

    expect(forkMissing).toMatchObject({ kind: "failure", code: "MODULE_NOT_FOUND" });

    expect(fork.capturedManifests).toEqual(beforeManifests);

    expect(fork.capturedSources).toContainEqual({
      filename: manifestFilename,
      source: manifestSource,
      digest: sha256(manifestSource),
    });

    expect(capturedPresent).toBeDefined();

    if (capturedPresent === undefined)
      throw new Error("The first private-import resolution must retain its captured source");

    expect(fork.capturedSources).toContainEqual(capturedPresent);

    expect(resolver.resolve(importer, "#present")).toEqual(presentResult);

    expect(resolver.resolve(importer, "#missing")).toEqual(missingResult);

    expect(resolver.capturedSources).toEqual(beforeSources);

    expect(resolver.capturedManifests).toEqual(beforeManifests);

    expect(resolver.capturedEdges).toEqual(beforeEdges);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a generated fork refuses a missing private target captured between source entries", () => {
  const root = temporaryProject();

  try {
    const importerSource = 'import "#missing";';
    const importer = write(root, "app/main.js", importerSource);
    const missing = join(root, "app/missing.js");

    write(
      root,
      "app/package.json",
      JSON.stringify({ name: "private-imports", imports: { "#missing": "./missing.js" } }),
    );

    const resolver = new ModuleResolver(root, new Map([[importer, importerSource]]), "production");
    const sources = new Map([
      [join(root, "app/generated.js"), "export {};"],
      [missing, "export const value = true;"],
    ]);
    const entries = sources.entries();
    const nextEntry = entries.next.bind(entries);

    entries.next = () => {
      const entry = nextEntry();

      if (!entry.done && entry.value[0] === missing) {
        expect(resolver.resolve(importer, "#missing")).toMatchObject({
          kind: "failure",
          code: "MODULE_NOT_FOUND",
        });
      }

      return entry;
    };
    sources[Symbol.iterator] = () => entries;

    expect(resolver.capturedEdges).toHaveLength(0);
    expect(() => resolver.forkWithGeneratedSources(sources, new Map())).toThrow(
      `Generated fork changes a captured package-import path ${missing}.`,
    );
    expect(resolver.capturedEdges).toMatchObject([
      {
        specifier: "#missing",
        outcome: "failed",
        failureCode: "MODULE_NOT_FOUND",
        packageImportScope: {
          kind: "walked",
          selection: { kind: "target", targetPath: { requested: missing } },
        },
      },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("native snapshots retain private-import edges and reject generated-entry impersonation", () => {
  const root = temporaryProject();

  try {
    const importer = write(root, "application/main.js", 'import "#runtime";');
    const manifest = {
      name: "native-private-imports",
      imports: { "#runtime": "./runtime.js" },
    };

    write(root, "application/package.json", JSON.stringify(manifest));
    const runtimeSource = "export const runtime = true;";
    const runtime = write(root, "application/runtime.js", runtimeSource);
    const resolver = new NativeModuleResolver(
      root,
      new Map([[importer, 'import "#runtime";']]),
      "production",
      resolverPolicy(resolveNativeTargetPolicy(nativeTargets[0])),
    );
    const selected = resolver.resolve(importer, "#runtime");
    const snapshot = resolver.snapshot();
    const nativeRequest = snapshot.edges.find((edge) => edge.observed.specifier === "#runtime");

    expect(snapshot.version).toBe(2);

    expect(selected).toMatchObject({ kind: "resolved", filename: runtime, source: runtimeSource });

    expect(nativeRequest).toMatchObject({
      observed: {
        from: importer,
        specifier: "#runtime",
        outcome: "resolved",
        resolvedFilename: runtime,
        resolvedDigest: sha256(runtimeSource),
        provenance: expect.objectContaining({
          packageImport: "#runtime",
          packageManifest: join(root, "application/package.json"),
          conditionPath: ["#runtime"],
        }),
        packageImportScope: expect.objectContaining({
          kind: "walked",
          selection: expect.objectContaining({
            kind: "target",
            key: "#runtime",
            conditionPath: ["#runtime"],
            targetPath: { requested: runtime, canonical: runtime },
          }),
        }),
      },
    });

    expect(
      selected.kind === "resolved" && Object.hasOwn(selected.provenance, "packageSubpath"),
    ).toBe(false);

    expect(resolver.resolveCompilerEntry(importer, "#runtime", runtime)).toMatchObject({
      kind: "failure",
      code: "PACKAGE_IMPORT_UNSUPPORTED",
    });

    expect(resolver.resolveGeneratedEntry(importer, "#runtime", runtime)).toMatchObject({
      kind: "failure",
      code: "PACKAGE_IMPORT_UNSUPPORTED",
    });

    expect(resolver.snapshot()).toEqual(snapshot);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("explicit browser overrides for private names remain separate from imports decisions", () => {
  const root = temporaryProject();

  try {
    const importer = write(root, "app.js", 'import "#entry";');

    write(
      root,
      "package.json",
      JSON.stringify({ name: "application", imports: { "#entry": "./private.js" } }),
    );
    write(root, "private.js", "export const value = 'private';");
    writePackage(
      root,
      "override-source",
      { exports: { ".": "./entry.js" } },
      {
        "entry.js": "export const value = 'override';",
      },
    );

    const resolver = new ModuleResolver(
      root,
      new Map([[importer, 'import "#entry";']]),
      "production",
      { "#entry": "override-source" },
    );
    const selected = resolver.resolve(importer, "#entry");
    const edge = resolver.capturedEdges.find((item) => item.specifier === "#entry");
    const beforeForkAttempt = resolver.capturedEdges;

    expect(selected).toMatchObject({
      kind: "resolved",
      source: "export const value = 'override';",
      provenance: {
        packageSubpath: ".",
        conditionPath: ["override", "#entry", "override-source", "."],
      },
    });

    expect(edge).toMatchObject({
      packageImportScope: { kind: "not-walked", reason: "explicit-override" },
    });

    expect(
      selected.kind === "resolved" && Object.hasOwn(selected.provenance, "packageImport"),
    ).toBe(false);

    expect(
      edge?.packageImportScope?.kind === "not-walked" &&
        (Object.hasOwn(edge.packageImportScope, "absent") ||
          Object.hasOwn(edge.packageImportScope, "terminal") ||
          Object.hasOwn(edge.packageImportScope, "selection")),
    ).toBe(false);

    expect(() =>
      resolver.forkWithGeneratedSources(new Map(), new Map([["#entry", join(root, "private.js")]])),
    ).toThrow("captured private import request #entry");

    expect(resolver.capturedEdges).toEqual(beforeForkAttempt);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("private import targets cannot escape through a canonical directory link", () => {
  const root = temporaryProject();

  try {
    const packageRoot = join(root, "application");
    const importer = write(root, "application/main.js", 'import "#escape";');
    const outside = write(root, "outside/entry.js", "export const value = 'outside';");
    const manifest = {
      name: "linked-imports",
      imports: { "#escape": "./linked/entry.js" },
    };

    write(root, "application/package.json", JSON.stringify(manifest));

    symlinkSync(dirname(outside), join(packageRoot, "linked"), "junction");

    const resolver = new ModuleResolver(
      root,
      new Map([[importer, 'import "#escape";']]),
      "production",
    );
    const result = resolver.resolve(importer, "#escape");

    expect(result).toMatchObject({ kind: "failure", code: "INVALID_PACKAGE_TARGET" });

    expect(resolver.capturedEdges.find((edge) => edge.specifier === "#escape")).toMatchObject({
      packageImportScope: {
        kind: "walked",
        selection: {
          kind: "target",
          targetPath: {
            requested: join(packageRoot, "linked/entry.js"),
            canonical: outside,
          },
        },
      },
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
