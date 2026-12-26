import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { ModuleResolver } from "../../packages/compiler/src/module-resolution.ts";
import {
  NativeModuleResolver,
  type NativeResolutionPolicy,
} from "../../packages/compiler/src/native-module-resolution.ts";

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

function nativePolicy(): NativeResolutionPolicy {
  return {
    version: 1,
    binding: {
      version: 1,
      declaration: { version: 1, runtime: "node", profile: "fetch" },
      descriptorIdentity: "hesperia.target/node-fetch/1",
      descriptorRevision: 1,
    },
    moduleABI: "node-captured-esm-v1",
    runtimeVersion: "22.23.2",
    conditions: ["node", "import", "default"],
    externalModules: ["node:fs"],
    provenance: "test caller",
  };
}

test("native resolution uses the caller's conditions and admits only declared externals", () => {
  const root = temporaryProject();

  try {
    const source = 'import "native-conditions";';
    const app = write(root, "app.ts", source);
    const policy = nativePolicy();

    writePackage(
      root,
      "native-conditions",
      { exports: { ".": { browser: "./browser.js", node: "./node.js" } } },
      {
        "browser.js": "export const target = 'browser';",
        "node.js": "export const target = 'node';",
      },
    );

    const resolver = new NativeModuleResolver(root, new Map([[app, source]]), "production", policy);

    expect(resolver.resolve(app, "native-conditions")).toMatchObject({
      kind: "resolved",
      source: "export const target = 'node';",
      provenance: { conditionPath: [".", "node"] },
    });
    expect(resolver.resolve(app, "node:fs")).toMatchObject({
      kind: "external",
      specifier: "node:fs",
      conditions: policy.conditions,
    });
    expect(resolver.resolve(app, "node:crypto")).toMatchObject({
      kind: "failure",
      code: "HOST_IMPORT",
    });
    expect(resolver.resolve(join(root, "missing.ts"), "node:fs")).toMatchObject({
      kind: "failure",
      code: "MODULE_NOT_FOUND",
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("native resolver forks captured entries without changing its parent decisions", () => {
  const root = temporaryProject();

  try {
    const appSource = 'import "native:entry";';
    const app = write(root, "app.ts", appSource);
    const entrySource = "export const entry = 1;";
    const entry = write(root, "entry.ts", entrySource);
    const generated = join(root, "generated.ts");
    const generatedSource = "export const generated = 2;";
    const future = join(root, "future.ts");
    const futureSource = 'import "node:fs";';
    const resolver = new NativeModuleResolver(
      root,
      new Map([[app, appSource]]),
      "production",
      nativePolicy(),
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
    expect(resolver.captureGeneratedSource(generated, generatedSource)).toMatchObject({
      filename: generated,
      source: generatedSource,
    });
    expect(resolver.resolveGeneratedEntry(app, "native:generated", generated)).toMatchObject({
      kind: "resolved",
      filename: generated,
      source: generatedSource,
    });
    expect(resolver.resolve(future, "node:fs")).toMatchObject({
      kind: "failure",
      code: "MODULE_NOT_FOUND",
      message: expect.stringContaining("no captured importer"),
    });

    const beforeFork = resolver.snapshot();
    const fork = resolver.forkWithGeneratedSources(
      new Map([[future, futureSource]]),
      new Map([["native:future", future]]),
    );

    expect(fork.resolve(app, "native:future")).toMatchObject({
      kind: "resolved",
      filename: future,
      source: futureSource,
    });
    expect(fork.resolve(future, "node:fs")).toMatchObject({
      kind: "external",
      specifier: "node:fs",
    });
    expect(fork.resolve(app, "native:entry")).toMatchObject({
      kind: "resolved",
      filename: entry,
      source: entrySource,
    });
    expect(fork.snapshot().sources.map((item) => item.filename)).toContain(future);
    expect(resolver.snapshot()).toEqual(beforeFork);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("native resolver refuses changed generated bytes and conflicting entry identities", () => {
  const root = temporaryProject();

  try {
    const appSource = "export const app = 1;";
    const app = write(root, "app.ts", appSource);
    const generated = join(root, "generated.ts");
    const resolver = new NativeModuleResolver(
      root,
      new Map([[app, appSource]]),
      "production",
      nativePolicy(),
    );

    resolver.captureGeneratedSource(generated, "export const value = 1;");

    expect(() => resolver.captureGeneratedSource(generated, "export const value = 2;")).toThrow(
      "Generated module identity changed after capture",
    );
    expect(() => resolver.snapshot()).toThrow("conflicting capture decisions");

    const other = new NativeModuleResolver(
      root,
      new Map([[app, appSource]]),
      "production",
      nativePolicy(),
    );

    other.captureGeneratedSource(generated, "export const value = 1;");
    expect(other.resolveGeneratedEntry(app, "native:generated", generated)).toMatchObject({
      kind: "resolved",
      filename: generated,
    });
    expect(
      other.resolveGeneratedEntry(app, "native:generated", join(root, "different.ts")),
    ).toMatchObject({
      kind: "failure",
      code: "MODULE_NOT_FOUND",
      message: expect.stringContaining("conflicts with its previously captured resolution"),
    });
    expect(() => other.snapshot()).toThrow("conflicting capture decisions");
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
      nativePolicy(),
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

      expect(result.source).toContain(`source = '${mode}'`);

      expect(result.provenance.conditionPath).toEqual([".", "browser", mode]);

      expect(result.provenance.conditions).toEqual(["browser", "default", mode, "import"].sort());

      expect(resolver.capturedEdges).toHaveLength(1);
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

test("bare packages without exports resolve their declared module within the package", () => {
  const root = temporaryProject();

  try {
    const app = write(root, "app.tsx", "export default 1;");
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
        { name, module },
        { "lib/index.js": `export const name = ${JSON.stringify(name)};` },
      );

    const resolver = new ModuleResolver(root, new Map([[app, "export default 1;"]]), "production");

    const node = new ModuleResolver(
      root,
      new Map([[app, "export default 1;"]]),
      "production",
      {},
      new Map(),
      ["node", "import", "default"],
    );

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
