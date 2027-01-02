import { afterEach, expect, spyOn, test } from "bun:test";
import * as compiler from "@hesperia/compiler/tooling";
import { originalPositionFor, TraceMap, type SourceMapInput } from "@jridgewell/trace-mapping";
import { createHash } from "node:crypto";
import {
  buildRouteGuards,
  checkRouteRuntimeCapabilities,
  routeFilesFromManifest,
} from "../../packages/tooling/src/route-build.ts";
import { createStaticEntriesArtifacts } from "../../packages/tooling/src/route-load-artifact.ts";
import { resolveRoutePlan } from "../../packages/tooling/src/route-plan.ts";
import { restoreStaticIdentityGraphV1 } from "@hesperia/hosting/internal";
import {
  canonicalStaticVariantIdentityTextV2,
  canonicalStaticVariantIdentityTextV3,
} from "../../packages/hosting/src/static-identity.ts";
import {
  captureStaticIdentityGraphV1,
  collectStaticInstancesV1,
  resolveStaticInstanceV1,
  type CompiledSsgRouteV1,
  type StaticDeclaredDimensionsV1,
  type StaticDeclaredMappingsV1,
  type StaticRowFieldV1,
  type StaticRowShapeV1,
  type StaticVariantScopeV3,
} from "../../packages/tooling/src/static-instances.ts";
import type { RouteNode } from "hesperia/routing";
import { scanRouteFiles } from "../../packages/compiler/src/scanner.ts";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const fixtureRoots: string[] = [];

const routeProgramRoot = join(import.meta.dir, "fixtures/applications/route-build");

afterEach(async () => {
  for (const root of fixtureRoots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function routeFixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "hesperia-route-build-"));

  fixtureRoots.push(root);

  const packageRoot = join(root, "node_modules/hesperia");

  await mkdir(packageRoot, { recursive: true });

  await writeFile(
    join(packageRoot, "package.json"),
    JSON.stringify({
      name: "hesperia",
      exports: {
        "./routing": {
          browser: "./routing.js",
          import: "./routing.js",
          default: "./routing.js",
        },
      },
    }),
  );

  await writeFile(
    join(packageRoot, "routing.js"),
    "export const route = value => value; export const redirect = path => ({ redirect: path });\n",
  );

  return root;
}

async function routeRuntimeFixture(
  resolverClass = compiler.ModuleResolver,
  runtimeExtension: "js" | "ts" = "js",
) {
  const root = await routeFixture();
  const runtimeName = `runtime.${runtimeExtension}`;
  const runtimeFilename = join(root, runtimeName);
  const leafFilename = join(root, "leaf.js");
  const routeFilename = join(root, "src/routes/+route.ts");
  const runtimeSource = 'import { allow } from "./leaf.js"; export const run = () => allow();';
  const modules = [
    { filename: runtimeFilename, source: runtimeSource },
    { filename: leafFilename, source: "export const allow = () => true;" },
    {
      filename: routeFilename,
      source:
        'import { route } from "hesperia/routing"; const guard = () => true; export default route({ guard });',
    },
  ];
  const routingFilename = Bun.resolveSync(
    "hesperia/routing",
    join(import.meta.dir, "../../packages/tooling/src"),
  );
  const resolution = new resolverClass(
    root,
    new Map(modules.map((item) => [item.filename, item.source])),
    "production",
  );
  const runtimeEntry = resolution.resolve(routeFilename, `../../${runtimeName}`);

  if (runtimeEntry.kind !== "resolved") throw new Error(runtimeEntry.message);

  return {
    root,
    modules,
    runtimeFilename,
    leafFilename,
    routeFilename,
    routingFilename,
    resolution,
    runtimeEntry,
  };
}

test("route Runtime reuses one transitive check with an unchanged routing capture", async () => {
  const {
    root,
    modules,
    runtimeFilename,
    leafFilename,
    routeFilename,
    routingFilename,
    resolution,
    runtimeEntry,
  } = await routeRuntimeFixture();
  const routing = resolution.captureCompilerEntry(routingFilename);
  const analyze = spyOn(compiler, "analyzeBrowserCapabilities");

  try {
    const checked = checkRouteRuntimeCapabilities(root, modules, resolution, runtimeEntry);
    const leaf = resolution.capturedRequestEdge(runtimeFilename, "./leaf.js");

    expect(checked.diagnostics).toEqual([]);

    expect(checked.receipt).toBeDefined();

    expect(leaf).toMatchObject({ outcome: "resolved", resolvedFilename: leafFilename });

    const input = { modules, routeFiles: [routeFilename] };
    const options = { root, resolution, runtimeEntry, runtimeCapabilityReceipt: checked.receipt! };
    const result = await buildRouteGuards(input, options);

    expect(analyze.mock.calls.map(([, , , entries]) => entries)).toEqual([
      [runtimeEntry.filename],
      [routeFilename],
    ]);

    expect(result.diagnostics).toEqual([]);

    expect(result.guards).toHaveLength(1);

    expect(resolution.capturedRequestEdge(runtimeFilename, "./leaf.js")).toBe(leaf);

    expect(resolution.capturedSources).toContain(routing);

    const withoutReceipt = await buildRouteGuards(input, options);

    expect(analyze.mock.calls.map(([, , , entries]) => entries)).toEqual([
      [runtimeEntry.filename],
      [routeFilename],
      [runtimeEntry.filename],
      [routeFilename],
    ]);

    expect(withoutReceipt.diagnostics).toEqual(result.diagnostics);

    expect(withoutReceipt.guards.map(({ code }) => code)).toEqual(
      result.guards.map(({ code }) => code),
    );
  } finally {
    analyze.mockRestore();
  }
});

test("route Runtime refuses captured TypeScript without an emitted guard dependency", async () => {
  const {
    root,
    modules,
    runtimeFilename,
    leafFilename,
    routeFilename,
    routingFilename,
    resolution,
    runtimeEntry,
  } = await routeRuntimeFixture(compiler.ModuleResolver, "ts");

  resolution.captureCompilerEntry(routingFilename);

  const analyze = spyOn(compiler, "analyzeBrowserCapabilities");

  try {
    expect(runtimeEntry.filename).toBe(runtimeFilename);

    const checked = checkRouteRuntimeCapabilities(root, modules, resolution, runtimeEntry);

    expect(checked.diagnostics).toEqual([]);

    expect(checked.receipt).toBeDefined();

    expect(resolution.capturedRequestEdge(runtimeFilename, "./leaf.js")).toMatchObject({
      outcome: "resolved",
      resolvedFilename: leafFilename,
    });

    const result = await buildRouteGuards(
      { modules, routeFiles: [routeFilename] },
      { root, resolution, runtimeEntry, runtimeCapabilityReceipt: checked.receipt! },
    );

    expect(analyze.mock.calls.map(([, , , entries]) => entries)).toEqual([
      [runtimeEntry.filename],
      [routeFilename],
    ]);

    expect(result.guards).toEqual([]);

    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: "HES-ROUTE-BUILD",
        filename: routeFilename,
        message: expect.stringContaining("Could not bundle route guard:"),
        severity: "error",
      }),
    ]);
  } finally {
    analyze.mockRestore();
  }
});

test("route Runtime checks changed transitive source despite a prior receipt", async () => {
  const { root, modules, leafFilename, routeFilename, routingFilename, resolution, runtimeEntry } =
    await routeRuntimeFixture();

  resolution.captureCompilerEntry(routingFilename);

  const analyze = spyOn(compiler, "analyzeBrowserCapabilities");

  try {
    const checked = checkRouteRuntimeCapabilities(root, modules, resolution, runtimeEntry);

    expect(checked.diagnostics).toEqual([]);

    expect(checked.receipt).toBeDefined();

    const changed = modules.map((module) =>
      module.filename === leafFilename
        ? { ...module, source: "export const allow = () => process.cwd();" }
        : module,
    );
    const result = await buildRouteGuards(
      { modules: changed, routeFiles: [routeFilename] },
      { root, resolution, runtimeEntry, runtimeCapabilityReceipt: checked.receipt! },
    );

    expect(analyze.mock.calls.map(([, , , entries]) => entries)).toEqual([
      [runtimeEntry.filename],
      [runtimeEntry.filename],
    ]);

    expect(result.guards).toEqual([]);

    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: "HES-CAPABILITY",
        filename: leafFilename,
        severity: "error",
      }),
    ]);
  } finally {
    analyze.mockRestore();
  }
});

test("route Runtime takes the independent check when routing capture grows or the resolver is adapted", async () => {
  class AdaptedResolver extends compiler.ModuleResolver {}

  for (const resolverClass of [compiler.ModuleResolver, AdaptedResolver]) {
    const { root, modules, routeFilename, routingFilename, resolution, runtimeEntry } =
      await routeRuntimeFixture(resolverClass);
    const adapted = resolverClass === AdaptedResolver;

    if (adapted) resolution.captureCompilerEntry(routingFilename);

    const analyze = spyOn(compiler, "analyzeBrowserCapabilities");

    try {
      const checked = checkRouteRuntimeCapabilities(root, modules, resolution, runtimeEntry);

      expect(checked.diagnostics).toEqual([]);

      expect(checked.receipt !== undefined).toBe(!adapted);

      expect(resolution.capturedPathIdentity(routingFilename) !== undefined).toBe(adapted);

      const result = await buildRouteGuards(
        { modules, routeFiles: [routeFilename] },
        {
          root,
          resolution,
          runtimeEntry,
          ...(checked.receipt ? { runtimeCapabilityReceipt: checked.receipt } : {}),
        },
      );

      expect(analyze.mock.calls.map(([, , , entries]) => entries)).toEqual([
        [runtimeEntry.filename],
        [runtimeEntry.filename],
        [routeFilename],
      ]);

      expect(result.diagnostics).toEqual([]);

      expect(result.guards).toHaveLength(1);

      expect(resolution.capturedPathIdentity(routingFilename)).toBeDefined();
    } finally {
      analyze.mockRestore();
    }
  }
});

test("route Runtime checks a newly bound generated alias with unchanged request counts", async () => {
  const root = await routeFixture();
  const runtimeFilename = join(root, "runtime.js");
  const routeFilename = join(root, "src/routes/+route.ts");
  const routingFilename = Bun.resolveSync(
    "hesperia/routing",
    join(import.meta.dir, "../../packages/tooling/src"),
  );
  const modules = [
    {
      filename: runtimeFilename,
      source: 'import { allow } from "runtime-leaf"; export const run = () => allow();',
    },
    {
      filename: routeFilename,
      source:
        'import { route } from "hesperia/routing"; const guard = () => true; export default route({ guard });',
    },
  ];

  for (const name of ["runtime-leaf", "runtime-other"]) {
    const directory = join(root, "node_modules", name);

    await mkdir(directory, { recursive: true });

    await writeFile(
      join(directory, "package.json"),
      JSON.stringify({
        name,
        exports: { ".": "./index.js", "./same-source": "./index.js" },
      }),
    );

    await writeFile(join(directory, "index.js"), "export const allow = () => true;");
  }

  const resolution = new compiler.ModuleResolver(
    root,
    new Map(modules.map((item) => [item.filename, item.source])),
    "production",
  );
  const entry = resolution.resolve(routeFilename, "../../runtime.js");

  if (entry.kind !== "resolved") throw new Error(entry.message);

  expect(resolution.resolve(runtimeFilename, "runtime-other").kind).toBe("resolved");

  expect(resolution.resolve(runtimeFilename, "runtime-leaf/same-source").kind).toBe("resolved");

  resolution.captureCompilerEntry(routingFilename);

  const analyze = spyOn(compiler, "analyzeBrowserCapabilities");

  try {
    const checked = checkRouteRuntimeCapabilities(root, modules, resolution, entry);
    const edges = resolution.capturedEdges.length;
    const sources = resolution.capturedSources.length;

    expect(checked.diagnostics).toEqual([]);

    expect(checked.receipt).toBeDefined();

    expect(() =>
      resolution.bindGeneratedAliasToPackageRequest(
        runtimeFilename,
        "runtime-other",
        "runtime-leaf",
      ),
    ).toThrow("Generated alias has a conflicting cached request");

    resolution.bindGeneratedAliasToPackageRequest(
      runtimeFilename,
      "runtime-leaf/same-source",
      "runtime-leaf",
    );

    expect(resolution.capturedEdges).toHaveLength(edges);

    expect(resolution.capturedSources).toHaveLength(sources);

    const result = await buildRouteGuards(
      { modules, routeFiles: [routeFilename] },
      { root, resolution, runtimeEntry: entry, runtimeCapabilityReceipt: checked.receipt! },
    );

    expect(analyze.mock.calls.map(([, , , entries]) => entries)).toEqual([
      [entry.filename],
      [entry.filename],
      [routeFilename],
    ]);

    expect(result.diagnostics).toEqual([]);

    expect(result.guards).toHaveLength(1);
  } finally {
    analyze.mockRestore();
  }
});

test("flattens scanner-selected route files without evaluating route modules", () => {
  const manifest = scanRouteFiles("/project/src/routes", [
    "/project/src/routes/+route.ts",
    "/project/src/routes/admin/+route.ts",
    "/project/src/routes/admin/+page.tsx",
  ]);

  expect(routeFilesFromManifest(manifest)).toStrictEqual([
    resolve("/project/src/routes/+route.ts"),
    resolve("/project/src/routes/admin/+route.ts"),
  ]);
});

test("bundles isolated route guard graphs with distinct shared-helper selections", async () => {
  const root = await routeFixture();

  const moduleNames = [
    "src/routes/a/+route.ts",
    "src/routes/b/+route.ts",
    "src/routes/c/+route.ts",
    "src/routes/d/+route.ts",
    "src/shared.ts",
    "src/switch-helper.ts",
  ];

  const routeFiles = moduleNames.slice(0, 4).map((filename) => join(root, filename));

  const routeModules = await Promise.all(
    moduleNames.map(async (filename) => ({
      filename: join(root, filename),
      source: await readFile(join(routeProgramRoot, filename), "utf8"),
    })),
  );

  const result = await buildRouteGuards(
    {
      modules: routeModules,
      routeFiles,
    },

    { root },
  );

  expect(result.diagnostics).toStrictEqual([]);

  expect(result.guards).toHaveLength(4);

  expect(result.guards.every((guard) => guard.outputUrl.startsWith("/assets/routes/guard-"))).toBe(
    true,
  );

  expect(
    result.guards.every((guard) =>
      guard.code.includes(`//# sourceMappingURL=${guard.outputUrl.split("/").at(-1)}.map`),
    ),
  ).toBe(true);

  expect(result.guards[0]!.outputUrl).not.toBe(result.guards[1]!.outputUrl);

  expect(result.guards.every((guard) => !guard.code.includes("SERVER_"))).toBe(true);

  expect(result.guards.every((guard) => !JSON.stringify(guard.map).includes("SERVER_"))).toBe(true);

  expect(result.guards.every((guard) => guard.map.sourcesContent === undefined)).toBe(true);

  const modules = result.guards.map((guard) => importBundle(guard.code));

  expect((await modules[0]!)({ params: { id: "a" } })).toBe(true);

  expect((await modules[0]!)({ params: { id: "b" } })).toBe(false);

  expect((await modules[1]!)({ params: { id: "b" } })).toBe(true);

  expect((await modules[1]!)({ params: { id: "a" } })).toBe(false);

  expect((await modules[2]!)({ params: { id: "a" } })).toStrictEqual({ redirect: "/login" });

  expect((await modules[3]!)({ params: { id: "switch" } })).toBe(true);

  expect((await modules[3]!)({ params: { id: "other" } })).toBe(false);
});

test("published route bundle maps trace through Bun output to authored helper source", async () => {
  const route = `import { route } from "hesperia/routing";\r\nimport { guard } from "../shared.ts";\r\nconst excluded = "SERVER_ROUTE";\r\nexport default route({ guard, load: () => excluded });\r\n`;

  const shared = `type Context = { params: { id: string } };\r\nconst cat = "🐈";\r\nexport const guard = ({ params }: Context) => params.id === cat;\r\n`;

  const result = await buildRouteGuards(
    {
      modules: [
        { filename: "/project/src/routes/+route.ts", source: route },
        { filename: "/project/src/shared.ts", source: shared },
      ],
      routeFiles: ["/project/src/routes/+route.ts"],
    },
    { root: process.cwd() },
  );

  expect(result.diagnostics).toStrictEqual([]);

  const guard = result.guards[0]!;

  expect(guard.code).not.toContain("SERVER_ROUTE");

  expect(JSON.stringify(guard.map)).not.toContain("SERVER_ROUTE");

  const marker = guard.code.indexOf("params.id");

  const original = originalPositionFor(
    new TraceMap(guard.map as SourceMapInput),
    position(guard.code, marker),
  );

  expect(original.source).toBe("/project/src/shared.ts");

  expect({ line: original.line, column: original.column }).toStrictEqual(
    position(shared, shared.indexOf("params.id")),
  );
});

test("reports a real guard bundling failure with its route filename and no partial guards", async () => {
  const result = await buildRouteGuards(
    {
      modules: [
        {
          filename: "/project/src/routes/+route.ts",
          source: await readFile(join(routeProgramRoot, "src/routes/+route.ts"), "utf8"),
        },
      ],
      routeFiles: ["/project/src/routes/+route.ts"],
    },
    {
      root: process.cwd(),
      runtimeModule: "hesperia/package-that-does-not-exist",
    },
  );

  expect(result.guards).toStrictEqual([]);

  expect(result.diagnostics).toContainEqual(
    expect.objectContaining({
      code: "HES-ROUTE-BUILD",
      severity: "error",
      filename: "/project/src/routes/+route.ts",
      message: expect.stringContaining("Could not bundle route guard"),
    }),
  );
});

test("buildRouteGuards preserves checked entries presence for each selected route", async () => {
  const root = await routeFixture();
  const declaredFilename = join(root, "src/routes/declared/+route.ts");
  const absentFilename = join(root, "src/routes/absent/+route.ts");
  const declaredSource = [
    'import { route } from "hesperia/routing";',
    "export default route({ entries: async () => [{ params: {}, search: {}, inputs: {} }] });",
  ].join("\n");
  const absentSource = [
    'import { route } from "hesperia/routing";',
    "export default route({});",
  ].join("\n");

  const result = await buildRouteGuards(
    {
      modules: [
        { filename: declaredFilename, source: declaredSource },
        { filename: absentFilename, source: absentSource },
      ],
      routeFiles: [declaredFilename, absentFilename],
    },
    { root },
  );

  expect(result.diagnostics).toStrictEqual([]);
  expect(result.routeEntries.map((record) => record.routeFilename)).toStrictEqual([
    declaredFilename,
    absentFilename,
  ]);
  expect(result.routeEntries.map((record) => record.entries.declarations.length)).toStrictEqual([
    1, 0,
  ]);
  expect(result.routeEntries[0]!.entries.declarations[0]!.filename).toBe(declaredFilename);
});

test("creates a distinct static entries importer bound to the authored route file", () => {
  const artifacts = createStaticEntriesArtifacts("/project", [
    {
      routeId: "/articles/[slug]",
      sourceFilename: "/project/src/routes/articles/[slug]/+route.ts",
      sourceDigest: "sha256-route-source",
      declarationSpan: { start: 4, end: 40 },
    },
  ]);

  expect(artifacts).toHaveLength(1);
  expect(artifacts[0]!.generatedExportName).toBe("entries");
  expect(artifacts[0]!.module.filename.replaceAll("\\\\", "/")).toContain(
    "/.hesperia/generated/static-entry-artifacts/static-entries-",
  );
  expect(artifacts[0]!.module.source).toContain("routeConfiguration.entries!");
  expect(artifacts[0]!.module.source).toContain("export const entries");
  expect(artifacts[0]!.module.source).not.toContain("routeConfiguration.load!");

  expect(() =>
    createStaticEntriesArtifacts("/project", [
      {
        routeId: "/articles/[slug]",
        sourceFilename: "/outside/+route.ts",
        sourceDigest: "sha256-route-source",
        declarationSpan: { start: 4, end: 40 },
      },
    ]),
  ).toThrow("outside the project root");
});

test("collects canonical static rows across required, optional, and rest route segments", () => {
  const routesRoot = "/project/src/routes";
  const blogFile = join(routesRoot, "blog/[slug]/[[...parts]]/+route.ts");
  const previewFile = join(routesRoot, "preview/[[name]]/+route.ts");
  const filesFile = join(routesRoot, "files/[...parts]/+route.ts");
  const manifest = scanRouteFiles(routesRoot, [blogFile, previewFile, filesFile]);
  const blog = manifest.routes.find((route) => route.files.route === blogFile)!;
  const preview = manifest.routes.find((route) => route.files.route === previewFile)!;
  const files = manifest.routes.find((route) => route.files.route === filesFile)!;
  const resolution = staticSsgResolution();

  const blogDimensions = dimensionsFor(
    blog,
    [{ name: "lang", required: true }],
    [{ name: "locale", required: false }],
  );
  const previewDimensions = dimensionsFor(preview, [], []);
  const filesDimensions = dimensionsFor(files, [], []);

  const compiled = [
    compiledSsgRoute(blog, blogDimensions, resolution, "captured"),
    compiledSsgRoute(preview, previewDimensions, resolution, "captured"),
    compiledSsgRoute(files, filesDimensions, resolution, "captured"),
  ];
  const blogRow = {
    params: { slug: "intro", parts: ["chapter one", "next"] },
    search: { lang: ["pt BR", "en"] },
    inputs: { locale: "pt-BR" },
  };
  let rowIteratorReads = 0;
  const blogRows = [blogRow];

  Object.defineProperty(blogRows, Symbol.iterator, {
    get() {
      rowIteratorReads++;
      throw new Error("The captured entries array iterator must not be read");
    },
  });
  const rows = new Map<string, readonly unknown[]>([
    [blog.id, blogRows],
    [preview.id, [{ params: {}, search: {}, inputs: {} }]],
    [files.id, [{ params: { parts: ["2026", "october"] }, search: {}, inputs: {} }]],
  ]);

  const instances = collectStaticInstancesV1({
    manifest,
    routes: compiled,
    rowsByRoute: rows,
    scope: {
      kind: "standalone",
      buildIdentity: "build-static-test",
      partition: { kind: "shared", partitionId: "partition-static-test" },
    },
    canonicalMount: "/app/",
  });

  expect(rowIteratorReads).toBe(0);
  expect(instances.map((instance) => instance.route.href)).toStrictEqual([
    "/app/blog/intro/chapter%20one/next?lang=pt+BR&lang=en",
    "/app/preview",
    "/app/files/2026/october",
  ]);
  expect(instances[0]!.route.params).toStrictEqual({
    slug: "intro",
    parts: ["chapter one", "next"],
  });
  expect(instances[0]!.route.querySearch).toBe("?lang=pt+BR&lang=en");
  expect(instances[0]!.inputs).toStrictEqual({ locale: "pt-BR" });
  expect(instances[0]!.destinationPath).toBe("/blog/intro/chapter%20one/next");
  const standaloneIdentityText = canonicalStaticVariantIdentityTextV2({
    route: {
      routeId: blog.id,
      pattern: blog.pattern,
      segments: blog.segments.map((segment): readonly [string, string] => [
        segment.kind,
        segment.value,
      ]),
      ancestorIds: instances[0]!.routeAncestorIds,
      routeTreeIdentity: instances[0]!.routeTreeIdentity,
      buildIdentity: instances[0]!.buildIdentity,
    },
    params: instances[0]!.route.params,
    inputs: instances[0]!.inputs,
    renderTarget: instances[0]!.variant.renderTarget,
    scope: instances[0]!.scope,
  });

  expect(instances[0]!.variant.variantId).toBe(
    createHash("sha256")
      .update("hesperia-static-variant-v2\\0")
      .update(standaloneIdentityText)
      .digest("hex"),
  );

  const repeated = resolveStaticInstanceV1({
    manifest,
    route: compiled[0]!,
    row: blogRow,
    scope: {
      kind: "standalone",
      buildIdentity: "build-static-test",
      partition: { kind: "shared", partitionId: "partition-static-test" },
    },
    canonicalMount: "/app",
  });

  expect(repeated.variant.variantId).toBe(instances[0]!.variant.variantId);

  const standalonePrivate = resolveStaticInstanceV1({
    manifest,
    route: compiled[0]!,
    row: blogRow,
    scope: {
      kind: "standalone",
      buildIdentity: "build-static-test",
      partition: { kind: "private", partitionId: "build-static-test" },
    },
    canonicalMount: "/app",
  });

  expect(standalonePrivate.scope).toStrictEqual({
    kind: "standalone",
    buildIdentity: "build-static-test",
    partition: { kind: "private", partitionId: "build-static-test" },
  });

  const sameResolvedInputs = resolveStaticInstanceV1({
    manifest,
    route: compiled[0]!,
    row: {
      ...blogRow,
      search: { lang: ["es", "fr"] },
    },
    scope: {
      kind: "standalone",
      buildIdentity: "build-static-test",
      partition: { kind: "shared", partitionId: "partition-static-test" },
    },
    canonicalMount: "/other",
  });

  expect(sameResolvedInputs.route.href).toBe(
    "/other/blog/intro/chapter%20one/next?lang=es&lang=fr",
  );
  expect(sameResolvedInputs.variant.variantId).toBe(instances[0]!.variant.variantId);

  const differentParams = resolveStaticInstanceV1({
    manifest,
    route: compiled[0]!,
    row: {
      ...blogRow,
      params: { slug: "changed", parts: ["chapter one", "next"] },
    },
    scope: {
      kind: "standalone",
      buildIdentity: "build-static-test",
      partition: { kind: "shared", partitionId: "partition-static-test" },
    },
    canonicalMount: "/app",
  });
  const differentInputs = resolveStaticInstanceV1({
    manifest,
    route: compiled[0]!,
    row: {
      ...blogRow,
      inputs: { locale: "en" },
    },
    scope: {
      kind: "standalone",
      buildIdentity: "build-static-test",
      partition: { kind: "shared", partitionId: "partition-static-test" },
    },
    canonicalMount: "/app",
  });

  expect(differentParams.variant.variantId).not.toBe(instances[0]!.variant.variantId);
  expect(differentInputs.variant.variantId).not.toBe(instances[0]!.variant.variantId);

  const configuredScope = {
    kind: "configured" as const,
    scopeKey: "configured-scope-static-test",
    configuration: {
      applicationId: "application-static-test",
      publicationId: "publication-static-test",
      partitionId: "configured-partition-static-test",
      publicationRevision: "revision-1",
    },
    partition: { partitionId: "configured-partition-static-test" },
  };
  const configuredInstance = resolveStaticInstanceV1({
    manifest,
    route: compiled[0]!,
    row: blogRow,
    scope: configuredScope,
    canonicalMount: "/app",
  });
  const configuredIdentityText = canonicalStaticVariantIdentityTextV3({
    route: {
      routeId: blog.id,
      pattern: blog.pattern,
      segments: blog.segments.map((segment): readonly [string, string] => [
        segment.kind,
        segment.value,
      ]),
      ancestorIds: configuredInstance.routeAncestorIds,
      routeTreeIdentity: configuredInstance.routeTreeIdentity,
      buildIdentity: configuredInstance.buildIdentity,
    },
    params: configuredInstance.route.params,
    inputs: configuredInstance.inputs,
    renderTarget: configuredInstance.variant.renderTarget,
    scope: configuredScope,
  });

  expect(configuredInstance.variant.variantId).toBe(
    createHash("sha256")
      .update("hesperia-static-variant-v3\\0")
      .update(configuredIdentityText)
      .digest("hex"),
  );
  const configuredDifferentRevision = resolveStaticInstanceV1({
    manifest,
    route: compiled[0]!,
    row: blogRow,
    scope: {
      ...configuredScope,
      configuration: { ...configuredScope.configuration, publicationRevision: "revision-2" },
    },
    canonicalMount: "/app",
  });
  const configuredDifferentPartition = resolveStaticInstanceV1({
    manifest,
    route: compiled[0]!,
    row: blogRow,
    scope: {
      ...configuredScope,
      configuration: {
        ...configuredScope.configuration,
        partitionId: "configured-partition-other",
      },
      partition: { partitionId: "configured-partition-other" },
    },
    canonicalMount: "/app",
  });
  const configuredDifferentScopeKey = resolveStaticInstanceV1({
    manifest,
    route: compiled[0]!,
    row: blogRow,
    scope: { ...configuredScope, scopeKey: "configured-scope-other" },
    canonicalMount: "/app",
  });

  expect(configuredInstance.variant.variantId).not.toBe(instances[0]!.variant.variantId);
  expect(configuredDifferentRevision.variant.variantId).not.toBe(
    configuredInstance.variant.variantId,
  );
  expect(configuredDifferentPartition.variant.variantId).not.toBe(
    configuredInstance.variant.variantId,
  );
  expect(configuredDifferentScopeKey.variant.variantId).not.toBe(
    configuredInstance.variant.variantId,
  );

  const oldConfiguredScope = {
    ...configuredScope,
    partition: { kind: "shared", partitionId: "configured-partition-static-test" },
  };

  expect(() =>
    resolveStaticInstanceV1({
      manifest,
      route: compiled[0]!,
      row: blogRow,
      scope: oldConfiguredScope as unknown as StaticVariantScopeV3,
      canonicalMount: "/app",
    }),
  ).toThrow("configured static partition contains an undeclared key kind");

  const emptyRest = resolveStaticInstanceV1({
    manifest,
    route: compiled[0]!,
    row: {
      params: { slug: "intro", parts: [] },
      search: { lang: ["pt BR", "en"] },
      inputs: { locale: "pt-BR" },
    },
    scope: {
      kind: "standalone",
      buildIdentity: "build-static-test",
      partition: { kind: "shared", partitionId: "partition-static-test" },
    },
    canonicalMount: "/app",
  });

  expect(emptyRest.route.href).toBe("/app/blog/intro?lang=pt+BR&lang=en");
  expect(emptyRest.route.params).toStrictEqual({ slug: "intro" });

  let mapGetterReads = 0;
  let indexGetterReads = 0;
  const unsafeParts = ["chapter"];

  Object.defineProperty(unsafeParts, "map", {
    get() {
      mapGetterReads++;
      return Array.prototype.map;
    },
  });
  Object.defineProperty(unsafeParts, "0", {
    get() {
      indexGetterReads++;
      return "chapter";
    },
  });

  expect(() =>
    resolveStaticInstanceV1({
      manifest,
      route: compiled[0]!,
      row: {
        params: { slug: "intro", parts: unsafeParts },
        search: { lang: ["pt BR", "en"] },
        inputs: { locale: "pt-BR" },
      },
      scope: {
        kind: "standalone",
        buildIdentity: "build-static-test",
        partition: { kind: "shared", partitionId: "partition-static-test" },
      },
      canonicalMount: "/app",
    }),
  ).toThrow("dense string values");
  expect({ mapGetterReads, indexGetterReads }).toStrictEqual({
    mapGetterReads: 0,
    indexGetterReads: 0,
  });
});

test("accepts distinct variants at one path and does not treat open shapes as empty", () => {
  const routesRoot = "/project/src/routes";
  const blogFile = join(routesRoot, "blog/[slug]/+route.ts");
  const aboutFile = join(routesRoot, "about/+route.ts");
  const manifest = scanRouteFiles(routesRoot, [blogFile, aboutFile]);
  const blog = manifest.routes.find((route) => route.files.route === blogFile)!;
  const about = manifest.routes.find((route) => route.files.route === aboutFile)!;
  const resolution = staticSsgResolution();
  const blogRoute = compiledSsgRoute(
    blog,
    dimensionsFor(blog, [{ name: "lang", required: true }], [{ name: "locale", required: true }]),
    resolution,
    "captured",
    {
      variations: [
        {
          inputName: "locale",
          source: { kind: "query", name: "lang" },
          required: true,
          defaultValue: { kind: "absent" },
        },
      ],
    },
  );
  const aboutRoute = compiledSsgRoute(
    about,
    {
      parameters: [],
      search: { kind: "open", reason: "unknown" },
      inputs: { kind: "closed", fields: [] },
    },
    resolution,
    "implicit-singleton",
  );

  const scope = {
    kind: "standalone" as const,
    buildIdentity: "build-static-test",
    partition: { kind: "shared" as const, partitionId: "partition-static-test" },
  };
  const englishRow = {
    params: { slug: "intro" },
    search: { lang: "en" },
    inputs: { locale: "en" },
  };
  const portugueseRow = {
    params: { slug: "intro" },
    search: { lang: "pt" },
    inputs: { locale: "pt" },
  };
  const samePathVariants = collectStaticInstancesV1({
    manifest,
    routes: [blogRoute],
    rowsByRoute: new Map([[blog.id, [englishRow, portugueseRow]]]),
    scope,
    canonicalMount: "/",
  });

  expect(samePathVariants.map((instance) => instance.destinationPath)).toStrictEqual([
    "/blog/intro",
    "/blog/intro",
  ]);
  expect(samePathVariants[0]!.variant.variantId).not.toBe(samePathVariants[1]!.variant.variantId);
  expect(samePathVariants.map((instance) => instance.route.href)).toStrictEqual([
    "/blog/intro?lang=en",
    "/blog/intro?lang=pt",
  ]);

  expect(() =>
    collectStaticInstancesV1({
      manifest,
      routes: [blogRoute],
      rowsByRoute: new Map([[blog.id, [englishRow, englishRow]]]),
      scope,
      canonicalMount: "/",
    }),
  ).toThrow("repeats canonical variant");

  expect(() =>
    collectStaticInstancesV1({
      manifest,
      routes: [blogRoute],
      rowsByRoute: new Map([[blog.id, [englishRow]]]),
      scope,
      canonicalMount: "/",
      reservedDestinations: ["/blog/intro"],
    }),
  ).toThrow("collides with a supplied reserved logical path");

  expect(() =>
    collectStaticInstancesV1({
      manifest,
      routes: [aboutRoute],
      rowsByRoute: new Map(),
      scope,
      canonicalMount: "/",
    }),
  ).toThrow("closed-empty search and input dimensions");
});

test("accepts a proved zero-dimensional page with scanner-absent +route", () => {
  const routesRoot = "/project/src/routes";
  const pageFile = join(routesRoot, "landing/+page.tsx");
  const manifest = scanRouteFiles(routesRoot, [pageFile]);
  const page = manifest.routes.find((candidate) => candidate.files.page === pageFile)!;
  const compiled = compiledSsgRoute(
    page,
    dimensionsFor(page, [], []),
    staticSsgResolution(),
    "implicit-singleton",
  );
  const instances = collectStaticInstancesV1({
    manifest,
    routes: [compiled],
    rowsByRoute: new Map(),
    scope: {
      kind: "standalone",
      buildIdentity: "build-static-test",
      partition: { kind: "shared", partitionId: "partition-static-test" },
    },
    canonicalMount: "/",
  });

  expect(page.files.route).toBeUndefined();
  expect(instances.map((instance) => instance.route.href)).toStrictEqual(["/landing"]);
});

test("rejects dot-segment mounts before URL parsing can normalize them", () => {
  const routesRoot = "/project/src/routes";
  const filename = join(routesRoot, "about/+route.ts");
  const manifest = scanRouteFiles(routesRoot, [filename]);
  const route = manifest.routes.find((candidate) => candidate.files.route === filename)!;
  const compiled = compiledSsgRoute(
    route,
    dimensionsFor(route, [], []),
    staticSsgResolution(),
    "implicit-singleton",
  );

  expect(() =>
    resolveStaticInstanceV1({
      manifest,
      route: compiled,
      row: { params: {}, search: {}, inputs: {} },
      scope: {
        kind: "standalone",
        buildIdentity: "build-static-test",
        partition: { kind: "shared", partitionId: "partition-static-test" },
      },
      canonicalMount: "/a/../app",
    }),
  ).toThrow("dot or separator segment");
});

test("keeps explicit empty enumeration distinct from a proved singleton", () => {
  const routesRoot = "/project/src/routes";
  const filename = join(routesRoot, "about/+route.ts");
  const manifest = scanRouteFiles(routesRoot, [filename]);
  const route = manifest.routes.find((candidate) => candidate.files.route === filename)!;
  const resolution = staticSsgResolution();
  const dimensions = dimensionsFor(route, [], []);
  const explicit = compiledSsgRoute(route, dimensions, resolution, "captured");
  const implicit = compiledSsgRoute(route, dimensions, resolution, "implicit-singleton");
  const scope = {
    kind: "standalone" as const,
    buildIdentity: "build-static-test",
    partition: { kind: "shared" as const, partitionId: "partition-static-test" },
  };

  expect(
    collectStaticInstancesV1({
      manifest,
      routes: [explicit],
      rowsByRoute: new Map([[route.id, []]]),
      scope,
      canonicalMount: "/",
    }),
  ).toStrictEqual([]);

  expect(
    collectStaticInstancesV1({
      manifest,
      routes: [implicit],
      rowsByRoute: new Map(),
      scope,
      canonicalMount: "/",
    }).map((instance) => instance.route.href),
  ).toStrictEqual(["/about"]);
});

test("uses only captured source mappings and applies their declared defaults", () => {
  const routesRoot = "/project/src/routes";
  const filename = join(routesRoot, "language/+route.ts");
  const manifest = scanRouteFiles(routesRoot, [filename]);
  const route = manifest.routes.find((candidate) => candidate.files.route === filename)!;
  const resolution = staticSsgResolution();
  const dimensions = dimensionsFor(
    route,
    [
      { name: "", required: true },
      { name: "lang", required: false },
    ],
    [
      { name: "", required: true },
      { name: "locale", required: false },
      { name: "tenant", required: false },
    ],
  );
  const mappings: StaticDeclaredMappingsV1 = {
    variations: [
      {
        inputName: "locale",
        source: { kind: "query", name: "lang" },
        required: true,
        defaultValue: { kind: "value", value: "en" },
      },
      {
        inputName: "",
        source: { kind: "query", name: "" },
        required: true,
        defaultValue: { kind: "absent" },
      },
      {
        inputName: "tenant",
        source: { kind: "header", name: "X-Tenant" },
        required: false,
        defaultValue: { kind: "absent" },
      },
    ],
  };
  const compiled = compiledSsgRoute(route, dimensions, resolution, "captured", mappings);
  const scope = {
    kind: "standalone" as const,
    buildIdentity: "build-static-test",
    partition: { kind: "shared" as const, partitionId: "partition-static-test" },
  };

  const defaulted = resolveStaticInstanceV1({
    manifest,
    route: compiled,
    row: { params: {}, search: { "": "value" }, inputs: { "": "value", tenant: "acme" } },
    scope,
    canonicalMount: "/",
  });

  expect(defaulted.route.href).toBe("/language?=value&lang=en");
  expect(defaulted.route.querySearch).toBe("?=value&lang=en");
  expect(defaulted.inputs).toStrictEqual({ "": "value", locale: "en", tenant: "acme" });

  expect(() =>
    resolveStaticInstanceV1({
      manifest,
      route: compiled,
      row: {
        params: {},
        search: { "": "value", lang: "pt" },
        inputs: { "": "value", locale: "en", tenant: "acme" },
      },
      scope,
      canonicalMount: "/",
    }),
  ).toThrow("disagree");

  const independentDimensions = dimensionsFor(
    route,
    [{ name: "locale", required: false }],
    [{ name: "locale", required: false }],
  );
  const independent = compiledSsgRoute(route, independentDimensions, resolution, "captured");
  const independentInstance = resolveStaticInstanceV1({
    manifest,
    route: independent,
    row: { params: {}, search: { locale: "en" }, inputs: { locale: "pt" } },
    scope,
    canonicalMount: "/",
  });

  expect(independentInstance.route.querySearch).toBe("?locale=en");
  expect(independentInstance.inputs).toStrictEqual({ locale: "pt" });
});

test("keeps passive input identity for explicit undefined, aliases, cycles, and supported containers", () => {
  const routesRoot = "/project/src/routes";
  const filename = join(routesRoot, "identity/+route.ts");
  const manifest = scanRouteFiles(routesRoot, [filename]);
  const route = manifest.routes.find((candidate) => candidate.files.route === filename)!;
  const dimensions = dimensionsFor(
    route,
    [],
    [
      { name: "optional", required: false },
      { name: "graph", required: false },
    ],
  );
  const compiled = compiledSsgRoute(route, dimensions, staticSsgResolution(), "captured");
  const scope = {
    kind: "standalone" as const,
    buildIdentity: "build-static-test",
    partition: { kind: "shared" as const, partitionId: "partition-static-test" },
  };
  const absentRow = { params: {}, search: {}, inputs: {} };
  const undefinedRow = { params: {}, search: {}, inputs: { optional: undefined } };
  const absent = resolveStaticInstanceV1({
    manifest,
    route: compiled,
    row: absentRow,
    scope,
    canonicalMount: "/",
  });
  const presentUndefined = resolveStaticInstanceV1({
    manifest,
    route: compiled,
    row: undefinedRow,
    scope,
    canonicalMount: "/",
  });

  expect(presentUndefined.inputs).toBe(undefinedRow.inputs);
  expect(presentUndefined.variant.variantId).not.toBe(absent.variant.variantId);

  const shared = {
    date: new Date(Number.NaN),
    map: new Map<unknown, unknown>([["positive", Number.POSITIVE_INFINITY]]),
    set: new Set<unknown>([-0, 9n]),
  };
  const aliased = { left: shared, right: shared } as Record<string, unknown>;

  aliased.self = aliased;
  const unaliased = {
    left: {
      date: new Date(Number.NaN),
      map: new Map<unknown, unknown>([["positive", Number.POSITIVE_INFINITY]]),
      set: new Set<unknown>([-0, 9n]),
    },
    right: {
      date: new Date(Number.NaN),
      map: new Map<unknown, unknown>([["positive", Number.POSITIVE_INFINITY]]),
      set: new Set<unknown>([-0, 9n]),
    },
  } as Record<string, unknown>;

  unaliased.self = unaliased;

  const aliasedInputs = { graph: aliased };

  expect(JSON.stringify(captureStaticIdentityGraphV1({ value: undefined }))).toBe(
    '[["reference",0],[["object",false,[[["value",["undefined"],true,true,true]],true]]]]',
  );

  expect(captureStaticIdentityGraphV1(aliasedInputs)).toStrictEqual([
    ["reference", 0],
    [
      ["object", false, [[["graph", ["reference", 1], true, true, true]], true]],
      [
        "object",
        false,
        [
          [
            ["left", ["reference", 2], true, true, true],
            ["right", ["reference", 2], true, true, true],
            ["self", ["reference", 1], true, true, true],
          ],
          true,
        ],
      ],
      [
        "object",
        false,
        [
          [
            ["date", ["reference", 3], true, true, true],
            ["map", ["reference", 4], true, true, true],
            ["set", ["reference", 5], true, true, true],
          ],
          true,
        ],
      ],
      ["date", ["number", "NaN"], [[], true]],
      [
        "map",
        [
          [
            ["string", "positive"],
            ["number", "Infinity"],
          ],
        ],
        [[], true],
      ],
      [
        "set",
        [
          ["number", 0],
          ["bigint", "9"],
        ],
        [[], true],
      ],
    ],
  ]);

  const constrained = { visible: undefined };

  Object.defineProperty(constrained, "hidden", {
    value: -0,
    enumerable: false,
    configurable: false,
    writable: false,
  });

  Object.setPrototypeOf(constrained, null);

  Object.preventExtensions(constrained);

  expect(captureStaticIdentityGraphV1(constrained)).toStrictEqual([
    ["reference", 0],
    [
      [
        "object",
        true,
        [
          [
            ["visible", ["undefined"], true, true, true],
            ["hidden", ["number", "-0"], false, false, false],
          ],
          false,
        ],
      ],
    ],
  ]);

  const restoredConstrained = restoreStaticIdentityGraphV1(
    captureStaticIdentityGraphV1(constrained),
  ) as typeof constrained;

  expect(Object.getPrototypeOf(restoredConstrained)).toBe(null);
  expect(Object.isExtensible(restoredConstrained)).toBe(false);
  expect(Object.getOwnPropertyDescriptors(restoredConstrained)).toStrictEqual(
    Object.getOwnPropertyDescriptors(constrained),
  );

  const detached = { value: "captured" };
  const detachedGraph = captureStaticIdentityGraphV1(detached);

  detached.value = "changed";
  const restoredDetached = restoreStaticIdentityGraphV1(detachedGraph) as typeof detached;

  expect(restoredDetached).not.toBe(detached);
  expect(restoredDetached.value).toBe("captured");

  const sparseArray: unknown[] = [];

  sparseArray.length = 3;

  Object.defineProperty(sparseArray, "1", {
    value: "middle",
    enumerable: false,
    configurable: false,
    writable: false,
  });
  Object.defineProperty(sparseArray, "length", { writable: false });
  Object.preventExtensions(sparseArray);
  const restoredArray = restoreStaticIdentityGraphV1(
    captureStaticIdentityGraphV1({ sparseArray }),
  ) as { readonly sparseArray: unknown[] };

  expect(restoredArray.sparseArray.length).toBe(3);
  expect(Object.hasOwn(restoredArray.sparseArray, "0")).toBe(false);
  expect(Object.getOwnPropertyDescriptor(restoredArray.sparseArray, "1")).toStrictEqual({
    value: "middle",
    enumerable: false,
    configurable: false,
    writable: false,
  });
  expect(Object.getOwnPropertyDescriptor(restoredArray.sparseArray, "length")?.writable).toBe(
    false,
  );
  expect(Object.isExtensible(restoredArray.sparseArray)).toBe(false);

  const restoredAliasedInputs = restoreStaticIdentityGraphV1(
    captureStaticIdentityGraphV1(aliasedInputs),
  ) as typeof aliasedInputs;

  expect(restoredAliasedInputs.graph.left).toBe(restoredAliasedInputs.graph.right);
  expect(restoredAliasedInputs.graph.self).toBe(restoredAliasedInputs.graph);
  const restoredShared = restoredAliasedInputs.graph.left as typeof shared;

  expect(restoredShared.date).toBeInstanceOf(Date);
  expect(Number.isNaN(restoredShared.date.getTime())).toBe(true);
  expect(Map.prototype.get.call(restoredShared.map, "positive")).toBe(Number.POSITIVE_INFINITY);
  expect([...restoredShared.set]).toStrictEqual([0, 9n]);

  expect(() => restoreStaticIdentityGraphV1([["reference", 0], []])).toThrow("invalid reference");

  const unaliasedInputs = { graph: unaliased };
  const aliasedInstance = resolveStaticInstanceV1({
    manifest,
    route: compiled,
    row: { params: {}, search: {}, inputs: aliasedInputs },
    scope,
    canonicalMount: "/",
  });
  const unaliasedInstance = resolveStaticInstanceV1({
    manifest,
    route: compiled,
    row: { params: {}, search: {}, inputs: unaliasedInputs },
    scope,
    canonicalMount: "/",
  });

  expect(aliasedInstance.inputs).toBe(aliasedInputs);
  expect(aliased.self).toBe(aliased);
  expect(Object.isFrozen(aliased)).toBe(false);
  expect(Object.isFrozen(shared)).toBe(false);
  expect(aliasedInstance.variant.variantId).not.toBe(unaliasedInstance.variant.variantId);

  expect(() =>
    resolveStaticInstanceV1({
      manifest,
      route: compiled,
      row: { params: {}, search: {}, inputs: { graph: new URL("https://example.invalid") } },
      scope,
      canonicalMount: "/",
    }),
  ).toThrow("supports arrays");
});

function staticSsgResolution() {
  return resolveRoutePlan(
    [
      {
        clientRender: { value: "forbidden", source: "route-build.test.ts" },
        ssr: { value: "forbidden", source: "route-build.test.ts" },
        stream: { value: "forbidden", source: "route-build.test.ts" },
        ssg: { value: "required", source: "route-build.test.ts" },
        hydration: { value: "forbidden", source: "route-build.test.ts" },
      },
    ],
    {
      version: 1,
      identity: "route-build-static-test",
      provenance: "route-build.test.ts",
      clientRender: false,
      supportedPlans: [
        {
          producer: "ssg",
          activation: "none",
          delivery: "complete",
          hydrationMismatch: "fatal",
        },
      ],
    },
  );
}

function dimensionsFor(
  route: RouteNode,
  searchFields: readonly { readonly name: string; readonly required: boolean }[],
  inputFields: readonly { readonly name: string; readonly required: boolean }[],
): StaticDeclaredDimensionsV1 {
  const typeFields = (
    fields: readonly { readonly name: string; readonly required: boolean }[],
  ): StaticRowShapeV1 => ({
    kind: "closed",
    fields: fields.map((field, index): StaticRowFieldV1 => ({
      ...field,
      typeOrigin: {
        kind: "property",
        filename: route.files.route!,
        span: { start: index + 1, end: index + 2 },
      },
    })),
  });

  return {
    parameters: route.segments.flatMap((segment) => {
      if (segment.kind === "static") return [];
      return [{ name: segment.value, kind: segment.kind }];
    }),
    search: typeFields(searchFields),
    inputs: typeFields(inputFields),
  };
}

function compiledSsgRoute(
  route: RouteNode,
  dimensions: StaticDeclaredDimensionsV1,
  planResolution: ReturnType<typeof staticSsgResolution>,
  entriesKind: "captured" | "implicit-singleton",
  mappings: StaticDeclaredMappingsV1 = { variations: [] },
): CompiledSsgRouteV1 {
  const routeFilename = route.files.route;
  const declaration =
    routeFilename === undefined
      ? { kind: "scanner-absent" as const, routeId: route.id }
      : {
          kind: "analyzed" as const,
          routeId: route.id,
          routeFilename,
          sourceDigest: "sha256-static-source",
          entries: {
            version: 1 as const,
            declarations:
              entriesKind === "captured"
                ? [{ filename: routeFilename, span: { start: 1, end: 10 } }]
                : [],
          },
        };
  const common = {
    version: 1 as const,
    routeId: route.id,
    route,
    routeTreeIdentity: "route-tree-static-test",
    buildIdentity: "build-static-test",
    planResolution,
    dimensions,
    mappings,
  };

  if (entriesKind === "captured") {
    if (declaration.kind !== "analyzed")
      throw new TypeError("A captured test route requires its own +route file");

    const span = declaration.entries.declarations[0]!.span;

    return {
      ...common,
      entries: {
        kind: "captured",
        declaration,
        capture: {
          version: 1,
          producingRouteId: route.id,
          routeFilename: declaration.routeFilename,
          sourceDigest: declaration.sourceDigest,
          declarationSpan: span,
          generatedArtifactPath:
            "/project/.hesperia/generated/static-entry-artifacts/static-entries.ts",
          exportName: "entries",
          resolvedFilename: declaration.routeFilename,
          resolvedSourceDigest: declaration.sourceDigest,
        },
      },
    };
  }

  return {
    ...common,
    entries: { kind: "implicit-singleton", declaration },
  };
}

async function importBundle(code: string): Promise<(value: unknown) => unknown> {
  const encoded = Buffer.from(code).toString("base64");

  const module = await import(`data:text/javascript;base64,${encoded}`);

  return module.default as (value: unknown) => unknown;
}

function position(source: string, offset: number): { line: number; column: number } {
  const prefix = source.slice(0, offset);

  return { line: prefix.split("\n").length, column: offset - prefix.lastIndexOf("\n") - 1 };
}
