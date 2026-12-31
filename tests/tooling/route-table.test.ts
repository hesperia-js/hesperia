import { afterEach, expect, test } from "bun:test";
import { ModuleResolver as BrowserResolver } from "@hesperia/compiler/tooling";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  matchRoute,
  type RouteManifest,
  type RouteNode,
} from "../../packages/hesperia/src/routing/manifest.ts";
import {
  createRouteTable,
  prepareManagedRouteTable,
  readRouteTableReferenceSource,
} from "../../packages/tooling/src/route-table.ts";
import {
  checkedManagedRouteTableProjection,
  createManagedRouteTableSource,
} from "../../packages/compiler/src/compatible-plan.ts";
import {
  captureBrowserModuleBindings,
  openCheckingProject,
  readIssuedBrowserModuleBindings,
} from "../../packages/compiler/src/checking.ts";
import { ModuleResolver } from "../../packages/compiler/src/module-resolution.ts";
import { scanRouteFiles } from "../../packages/compiler/src/scanner.ts";
import {
  requestTypingEvidenceCapture,
  retainBrowserModuleBindings,
} from "../../packages/compiler/src/typing-inputs.ts";
import { planRouteStyles } from "../../packages/tooling/src/route-style-topology.ts";
import type { RouteTable } from "../../packages/hesperia/src/routing/route-table.ts";
import type { PersistedTargetedDeploymentV4 } from "../../packages/hosting/src/build-control.ts";
import { readTargetedBuild } from "../../packages/hosting/src/index.ts";
import { prepareBuild, writeBuild } from "../../packages/tooling/src/project.ts";
import { previewProject } from "../../packages/tooling/src/server.ts";
import { startProcessDiagnostics } from "./fixtures/drivers/process-diagnostics.mjs";
import { captureDriverStderr, observePreviewServer } from "./server-diagnostics.ts";

const temporaryRoots: string[] = [];

afterEach(async () => {
  for (const root of temporaryRoots.splice(0)) await rm(root, { recursive: true, force: true });
});

function capturedAssetPath(root: string, assetDirectory: string, assetURL: string): string {
  const prefix = "/assets/";

  if (!assetURL.startsWith(prefix)) throw new Error(`Unexpected captured asset path: ${assetURL}`);

  return join(
    root,
    ".hesperia/build",
    ...assetDirectory.split("/"),
    ...assetURL.slice(prefix.length).split("/"),
  );
}

test("managed route projections authenticate the final browser table before bundling", async () => {
  const parent = resolve(import.meta.dir, "../../.hesperia");

  await mkdir(parent, { recursive: true });

  const root = await mkdtemp(join(parent, "managed-route-emit-"));

  temporaryRoots.push(root);

  const directory = join(root, "src/routes");
  const page = join(directory, "+page.tsx");
  const source = "export default function Page(){return <main>Cart</main>}";

  await mkdir(directory, { recursive: true });
  await writeFile(page, source);

  const manifest = scanRouteFiles(directory, [page]);
  const styleMetadata = planRouteStyles(root, manifest);
  const outputFilename = join(root, ".hesperia/generated/route-table.js");
  const assetAttemptId = "0315fa09-6337-4415-9f5e-072a7667d235";
  const input = {
    root,
    manifest,
    styleMetadata,
    outputFilename,
    publicFilePaths: ["/cart-icon.svg"],
    managedDevelopment: { filename: outputFilename, assetAttemptId },
  };
  const prepare = () =>
    prepareManagedRouteTable(
      { root, manifest, styleMetadata },
      assetAttemptId,
      input.publicFilePaths,
      new BrowserResolver(root, new Map([[page, source]]), "development"),
      new Map(),
    );
  const original = prepare();
  const next = prepare();

  if (!original || !next) throw new Error("Missing browser route preparation");

  expect(readRouteTableReferenceSource(original.table)).toBeUndefined();

  const emitted = original.emit(input);

  expect(emitted).toBe(original.table);
  expect(readRouteTableReferenceSource(emitted)).toStrictEqual(
    readRouteTableReferenceSource(createRouteTable(input)),
  );
  expect(readRouteTableReferenceSource(emitted)?.sites.map((site) => site.role)).toStrictEqual([
    "route-filename",
    "route-import",
  ]);
  expect(() => original.emit(input)).toThrow("different browser build");
  expect(() => next.emit({ ...input, manifest: { ...manifest } })).toThrow(
    "different browser build",
  );
  expect(() => next.emit({ ...input, publicFilePaths: ["/new.svg"] })).toThrow(
    "differs from the checked",
  );
  expect(readRouteTableReferenceSource(next.table)).toBeUndefined();
  expect(next.emit(input)).toBe(next.table);
});

test("managed route projections authenticate the exact checking root and private imports", async () => {
  const parent = resolve(import.meta.dir, "../../.hesperia");

  await mkdir(parent, { recursive: true });

  const root = await mkdtemp(join(parent, "managed-route-check-"));

  temporaryRoots.push(root);

  const directory = join(root, "src/routes");
  const page = join(directory, "nested/+page.tsx");
  const loading = join(directory, "+loading.tsx");
  const modules = [
    { filename: page, source: "export default function Page(){return <main>Orders</main>}" },
    { filename: loading, source: "export default function Loading(){return <span>Loading</span>}" },
  ];

  await mkdir(join(directory, "nested"), { recursive: true });

  for (const item of modules) await writeFile(item.filename, item.source);

  const manifest = scanRouteFiles(directory, [loading, page]);
  const styleMetadata = planRouteStyles(root, manifest);
  const attempt = "0315fa09-6337-4415-9f5e-072a7667d235";
  const filename = join(root, ".hesperia/generated/route-table.js");
  const table = createRouteTable({
    root,
    manifest,
    styleMetadata,
    outputFilename: filename,
    managedDevelopment: { filename, assetAttemptId: attempt },
  });
  const reference = readRouteTableReferenceSource(table);
  const resolver = new ModuleResolver(
    root,
    new Map(modules.map((item) => [item.filename, item.source])),
    "development",
  );
  const setup = () =>
    createManagedRouteTableSource(
      { root, manifest, styleMetadata },
      attempt,
      [],
      resolver,
      new Map(),
    );
  const generated = setup();
  const other = setup();

  if (!reference || !generated || !other) throw new Error("Missing managed route-table owner");

  expect(generated.table.code).toBe(reference.source);
  expect([...generated.table.modules]).toStrictEqual([...table.modules]);
  expect(other.table.code).toBe(generated.table.code);
  expect(other.resolver).not.toBe(generated.resolver);

  const session = await openCheckingProject(
    modules,
    requestTypingEvidenceCapture({
      root,
      browserTarget: false,
      resolution: generated.resolver,
      checkingRoots: [{ filename: generated.checkingFilename, source: generated.table.code }],
    }),
  );

  try {
    expect(session.result.diagnostics).toStrictEqual([]);

    const capture = (managedRouteTable: object) =>
      captureBrowserModuleBindings({ session, managedRouteTable });
    const issued = await capture(generated.table);

    if (issued.kind !== "complete") throw new Error(JSON.stringify(issued.issues));

    const read = () => readIssuedBrowserModuleBindings(session, issued.capture);
    const result = await read();

    if (result.kind !== "complete") throw new Error(JSON.stringify(result.issues));

    const rows = result.evidence.requests.filter((row) => row.managedRoute);
    const sites = reference.sites.filter((site) => site.role === "route-import");

    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.managedRoute?.siteId)).toStrictEqual(
      sites.map((site) => site.siteId),
    );
    expect(rows.map((row) => row.request.checkedSpan)).toStrictEqual(
      sites.map((site) => site.span),
    );

    for (const row of rows) {
      expect(row.selectedSource?.digest).toBe(
        row.edge?.outcome === "resolved" ? row.edge.resolvedDigest : undefined,
      );
      expect(row.managedRoute?.programSourceDigest).toBe(
        row.managedRoute?.defaultExport.sourceDigest,
      );
      expect(row.managedRoute?.programSourceDigest).not.toBe(row.selectedSource?.digest);
    }

    expect(await retainBrowserModuleBindings(session, issued.capture)).toBe(true);
    expect((await capture({ ...generated.table })).kind).toBe("unproved");
    expect((await capture(other.table)).kind).toBe("unproved");
    expect((await capture(table)).kind).toBe("unproved");
    expect((await read()).kind).toBe("complete");

    const pairs = [...generated.table.modules];
    const changed = generated.table.modules;

    if (!(changed instanceof Map)) throw new Error("Expected a route module map");

    changed.set(pairs[0]![0], pairs[1]![1]);
    expect((await read()).kind).toBe("unproved");
    changed.set(pairs[0]![0], pairs[0]![1]);
    expect((await read()).kind).toBe("complete");

    const specifier = pairs[0]![0];

    expect(generated.resolver.resolve(generated.checkingFilename, specifier).kind).toBe("resolved");
    expect(generated.resolver.resolve(page, specifier).kind).not.toBe("resolved");
    expect((await read()).kind).toBe("unproved");
  } finally {
    await session.dispose();
  }
}, 45_000);

test("managed route projections authenticate source, import sites and ordered modules", () => {
  const root = resolve("/project/src");
  const filename = join(root, ".hesperia/generated/route-table.js");
  const assetAttemptId = "0315fa09-6337-4415-9f5e-072a7667d235";
  const child: RouteNode = {
    id: "/\u{1f30d}",
    pattern: "/\u{1f30d}",
    segments: [{ kind: "static", value: "\u{1f30d}" }],
    files: { page: join(root, "routes/\u{1f30d}/+page.tsx") },
    children: [],
  };
  const rootNode: RouteNode = {
    id: "/",
    pattern: "/",
    segments: [],
    files: { loading: join(root, "routes/+loading.tsx") },
    children: [child],
  };
  const manifest: RouteManifest = { root: rootNode, routes: [child] };
  const publicFilePaths = ["/b", "/a", "/b"];
  const table = createRouteTable({
    manifest,
    root,
    outputFilename: filename,
    publicFilePaths,
    managedDevelopment: { filename, assetAttemptId },
  });
  const reference = readRouteTableReferenceSource(table);

  if (!reference) throw new Error("No retained managed route table");

  const routeTable = { filename, source: reference.source, modules: table.modules };
  const input = {
    root,
    manifest,
    routeTable,
    styleMetadata: { compositions: [], views: new Map() },
  };
  const check = (selected = routeTable, attempt = assetAttemptId, paths = publicFilePaths) =>
    checkedManagedRouteTableProjection({ ...input, routeTable: selected }, attempt, paths, []);

  expect(check()).toStrictEqual({ source: table.code, modules: [...table.modules] });
  expect(check(routeTable, assetAttemptId, ["/a", "/b"])).toBeDefined();

  const imports = reference.sites.filter((site) => site.role === "route-import");

  expect(imports).toHaveLength(2);

  for (const site of imports) {
    if (!site.siteId || !site.importSpan) throw new Error("Missing managed import site");

    expect(table.code.slice(site.importSpan.start, site.importSpan.end)).toBe(
      `import(${JSON.stringify(site.decodedValue)})`,
    );
    expect(
      check({ ...routeTable, source: table.code.replace(site.siteId, "0".repeat(64)) }),
    ).toBeUndefined();
  }

  expect(check({ ...routeTable, filename: filename + ".other" })).toBeUndefined();
  expect(check(routeTable, "0315fa09-6337-4415-9f5e-072a7667d236")).toBeUndefined();
  expect(check(routeTable, assetAttemptId, ["/a"])).toBeUndefined();
  expect(
    check({ ...routeTable, source: table.code.replace("routeUsePort.enter", "other.enter") }),
  ).toBeUndefined();
  expect(check({ ...routeTable, modules: new Map([...table.modules].reverse()) })).toBeUndefined();
  expect(
    check({ ...routeTable, source: createRouteTable({ manifest, root, publicFilePaths }).code }),
  ).toBeUndefined();
  expect(readRouteTableReferenceSource({ ...table })).toBeUndefined();
});

test("managed route projections authenticate guard loaders against the selected route build", () => {
  const root = resolve("/project/src");
  const filename = join(root, ".hesperia/generated/route-table.js");
  const assetAttemptId = "0315fa09-6337-4415-9f5e-072a7667d235";
  const routeFilename = join(root, "routes/orders/+route.ts");
  const outputUrl = "/assets/guards/orders.js";
  const guard = { routeFilename, outputUrl };
  const page: RouteNode = {
    id: "/orders",
    pattern: "/orders",
    segments: [{ kind: "static", value: "orders" }],
    files: { page: join(root, "routes/orders/+page.tsx"), route: routeFilename },
    children: [],
  };
  const manifest: RouteManifest = {
    root: {
      id: "/",
      pattern: "/",
      segments: [],
      files: { loading: join(root, "routes/+loading.tsx") },
      children: [page],
    },
    routes: [page],
  };
  const input = {
    root,
    manifest,
    outputFilename: filename,
    managedDevelopment: { filename, assetAttemptId },
  };
  const table = createRouteTable({ ...input, guardUrls: new Map([[routeFilename, outputUrl]]) });
  const plain = createRouteTable(input);
  const check = (guards: (typeof guard)[], source = table.code, attempt = assetAttemptId) =>
    checkedManagedRouteTableProjection(
      {
        root,
        manifest,
        styleMetadata: { compositions: [], views: new Map() },
        routeTable: { filename, modules: table.modules, source },
      },
      attempt,
      [],
      guards,
    );

  expect(check([guard])).toStrictEqual({ source: table.code, modules: [...table.modules] });
  expect(table.code).toContain('import("./guards/orders.js")');
  expect(check([], plain.code)).toBeDefined();
  expect(check([])).toBeUndefined();
  expect(check([guard], plain.code)).toBeUndefined();
  expect(check([guard, guard])).toBeUndefined();
  expect(check([guard, { ...guard, routeFilename: join(root, "other.ts") }])).toBeUndefined();
  expect(check([{ ...guard, outputUrl: "/assets/guards/other.js" }])).toBeUndefined();
  expect(check([{ ...guard, outputUrl: "/assets/guards/../orders.js" }])).toBeUndefined();
  expect(
    check(
      [guard],
      table.code.replace("return original;", "return original.then(module=>module.default);"),
    ),
  ).toBeUndefined();
  expect(check([guard], table.code, "0315fa09-6337-4415-9f5e-072a7667d236")).toBeUndefined();
});

test("mixed route tables keep STATIC Pages and require exact request programs", async () => {
  const root = resolve("mixed-route-table");
  const routes = join(root, "src/routes");
  const manifest = scanRouteFiles(
    routes,
    [
      "+route.ts",
      "early/+route.ts",
      "early/+not-found.tsx",
      "early/child/+page.tsx",
      "plain/+page.tsx",
      "static/present/+route.ts",
      "static/present/+page.tsx",
      "static/absent/+page.tsx",
    ].map((path) => join(routes, path)),
  );
  const staticPageIds = ["/static/present", "/static/absent"];
  const inherited = { view: "page", routeId: "/early/child", actionRouteIds: ["/early"] } as const;
  const plain = { view: "page", routeId: "/plain", actionRouteIds: [] } as const;
  const notFound = { view: "not-found", routeId: "/early", actionRouteIds: ["/early"] } as const;
  const programs = [inherited, plain, notFound];
  const emit = (
    routeLoadPrograms: NonNullable<RouteTable["routeLoadPrograms"]>,
    requestStaticPageIds: readonly string[] = staticPageIds,
  ) => createRouteTable({ manifest, root, routeLoadPrograms, requestStaticPageIds });

  for (const moduleSpecifierPrefix of [
    "hesperia-route-module:",
    "hesperia-resume-route-module:",
  ] as const) {
    const source = createRouteTable({
      manifest,
      root,
      routeLoadPrograms: programs,
      requestStaticPageIds: staticPageIds,
      moduleSpecifierPrefix,
    });
    const tableModule = await import(
      `data:text/javascript;base64,${Buffer.from(source.code).toString("base64")}`
    );
    const table = tableModule.default as RouteTable;

    expect(table.routeLoadPrograms).toStrictEqual(programs);
    expect(table.routes.map(({ id }) => id)).toStrictEqual(manifest.routes.map(({ id }) => id));

    for (const id of staticPageIds) {
      expect(
        matchRoute(table as unknown as RouteManifest, new URL(id, "https://example.test"))?.leaf.id,
      ).toBe(id);
    }
  }

  expect(() => emit([plain, notFound])).toThrow("must cover every actual route view");
  expect(() => emit([inherited, notFound])).toThrow("must cover every actual route view");
  expect(() => emit([inherited, plain])).toThrow("must cover every actual route view");

  const staticProgram = { view: "page", routeId: "/static/present", actionRouteIds: [] } as const;
  const unknown = { ...staticProgram, routeId: "/unknown" };

  expect(() => emit([...programs, staticProgram])).toThrow("must cover every actual route view");
  expect(() => emit([staticProgram, plain, notFound])).toThrow("repeats or invents a route view");
  expect(() => emit([inherited, plain, plain])).toThrow("repeats or invents a route view");
  expect(() => emit([unknown, plain, notFound])).toThrow("repeats or invents a route view");
  expect(() => emit(programs, [...staticPageIds, staticPageIds[0]!])).toThrow(
    "STATIC page roster repeats or invents a page view",
  );
  expect(() => emit(programs, [...staticPageIds, "/unknown"])).toThrow(
    "STATIC page roster repeats or invents a page view",
  );
  expect(() => emit(programs, [...staticPageIds, "/early"])).toThrow(
    "STATIC page roster repeats or invents a page view",
  );

  for (const actionRouteIds of [["/static/present"], ["/early", "/"], ["/early", "/early"]]) {
    expect(() => emit([{ ...inherited, actionRouteIds }, plain, notFound])).toThrow(
      "action identities must follow their checked root-to-view order",
    );
  }
});

test("the generated route table preserves scanner ancestry and lazy role defaults", async () => {
  const root = "/project/src";
  const page = `${root}/routes/+page.tsx`;
  const childPage = `${root}/routes/[id]/+page.tsx`;
  const route = `${root}/routes/+route.ts`;
  const child: RouteNode = {
    id: "/[id]",
    pattern: "/[id]",
    segments: [{ kind: "param", value: "id" }],
    files: { page: childPage },
    children: [],
  };
  const rootNode: RouteNode = {
    id: "/",
    pattern: "/",
    segments: [],
    files: {
      page,
      layout: `${root}/routes/+layout.tsx`,
      loading: `${root}/routes/+loading.tsx`,
      error: `${root}/routes/+error.tsx`,
      notFound: `${root}/routes/+not-found.tsx`,
      route,
    },
    children: [child],
  };
  const manifest: RouteManifest = { root: rootNode, routes: [rootNode, child] };
  const source = createRouteTable({
    manifest,
    root,
    guardUrls: new Map([[route, "/assets/routes/guard-root.js"]]),
  });

  expect(source.code).toContain('import("./routes/guard-root.js")');

  expect(source.code).not.toContain('import("/assets/routes/guard-root.js")');

  const moduleUrls = new Map(
    [...source.modules].map(([specifier, filename]) => [
      specifier,
      `data:text/javascript;base64,${Buffer.from(`export default ${JSON.stringify(filename)};`).toString("base64")}`,
    ]),
  );
  const guardModuleUrl = `data:text/javascript;base64,${Buffer.from("export default () => true;").toString("base64")}`;
  const executable = source.code
    .replaceAll(/"hesperia-route-module:\d+"/gu, (specifier) =>
      JSON.stringify(moduleUrls.get(JSON.parse(specifier))),
    )
    .replace('import("./routes/guard-root.js")', `import(${JSON.stringify(guardModuleUrl)})`);
  const tableModule = await import(
    `data:text/javascript;base64,${Buffer.from(executable).toString("base64")}`
  );
  const table = tableModule.default as RouteTable;

  expect(table.root).toBe(table.routes[0]!);

  expect(
    matchRoute(table as unknown as RouteManifest, new URL("https://example.test/42"))!.chain.map(
      (node) => node.id,
    ),
  ).toStrictEqual([table.root.id, table.root.children[0]!.id]);

  expect(table.root.files).toMatchObject({
    page: { filename: "routes/+page.tsx" },
    layout: { filename: "routes/+layout.tsx" },
    loading: { filename: "routes/+loading.tsx" },
    error: { filename: "routes/+error.tsx" },
    notFound: { filename: "routes/+not-found.tsx" },
    guard: { filename: "/assets/routes/guard-root.js" },
  });

  expect(await table.root.files.page!.load()).toBe(resolve(page));

  expect(await table.root.files.layout!.load()).toBe(resolve(`${root}/routes/+layout.tsx`));

  const guard = (await table.root.files.guard!.load()) as { default: () => boolean };

  expect(guard.default()).toBe(true);

  expect(await table.root.files.guard!.load()).toBe(guard);

  expect(source.code).not.toContain("+route.ts");
});

test("a browser/static route table imports from its record-listed asset capture", async () => {
  const parent = resolve(import.meta.dir, "../../.hesperia");

  await mkdir(parent, { recursive: true });

  const root = await mkdtemp(join(parent, "route-table-capture-"));

  temporaryRoots.push(root);

  await mkdir(join(root, "src/routes"), { recursive: true });

  await writeFile(
    join(root, "hesperia.config.json"),
    JSON.stringify({ target: { version: 1, runtime: "browser", profile: "static" } }),
  );

  await writeFile(
    join(root, "src/routes/+route.ts"),
    `import { route } from "hesperia/routing";

export default route({
  render: {
    clientRender: "required",
    ssr: "forbidden",
    stream: "forbidden",
    ssg: "forbidden",
    hydration: "forbidden",
  },
});
`,
  );

  await writeFile(
    join(root, "app.tsx"),
    "export default function App(props: { children: () => unknown }) { return <html><head></head><body>{props.children()}</body></html>; }",
  );

  await writeFile(
    join(root, "src/routes/+page.tsx"),
    "export default function Page() { return <main>Captured route table</main>; }",
  );

  await writeFile(
    join(root, "hesperia.config.json"),
    JSON.stringify({ target: { version: 1, runtime: "browser", profile: "static" } }),
  );

  await writeFile(
    join(root, "src/routes/+route.ts"),
    'import { route } from "hesperia/routing"; export default route({ render: { clientRender: "required", ssr: "forbidden", stream: "forbidden", ssg: "forbidden", hydration: "forbidden" } });',
  );

  const build = await prepareBuild(root);

  await writeBuild(root, build);

  const record = JSON.parse(
    await readFile(join(root, ".hesperia/build/hesperia-build.json"), "utf8"),
  ) as PersistedTargetedDeploymentV4;

  expect(record.version).toBe(4);

  if (record.control.kind !== "browser") throw new Error("Expected a browser build control");

  expect(record.control.version).toBe(3);
  expect(record.control.productionTarget.declaration).toStrictEqual({
    version: 1,
    runtime: "browser",
    profile: "static",
  });
  expect(record.control.hosting.version).toBe(1);
  expect(record.control.routeTable.startsWith("/assets/")).toBe(true);
  expect(record.control.hosting.assets.map((asset) => asset.path)).toContain(
    record.control.routeTable,
  );
  expect(record.assetDirectory.startsWith(".captures/")).toBe(true);
  expect(record.assetDirectory.endsWith("/assets")).toBe(true);

  const captured = await readTargetedBuild(join(root, ".hesperia/build"));

  if (!("deployment" in captured) || captured.control.kind !== "browser")
    throw new Error("Expected a version-4 browser deployment capture");

  expect(captured.version).toBe(4);
  expect(captured.control.routeTable).toBe(record.control.routeTable);
  expect(captured.inventory.files.has(record.control.routeTable)).toBe(true);

  const module = await import(
    pathToFileURL(capturedAssetPath(root, record.assetDirectory, record.control.routeTable)).href
  );
  const table = module.default as RouteTable;

  expect(table.version).toBe(1);
  expect(table.root.files.page?.filename).toBe("src/routes/+page.tsx");

  const page = table.root.files.page;

  if (!page) throw new Error("The captured route table omitted its root page");

  expect(typeof (await page.load())).toBe("function");
});

test("a real split build leaves the route page cold and mounts it through the built entry runtime", async () => {
  const marker = globalThis as { routePageLoaded?: boolean };
  const previousMarker = marker.routePageLoaded;

  try {
    const parent = resolve(import.meta.dir, "../../.hesperia");

    await mkdir(parent, { recursive: true });

    const root = await mkdtemp(join(parent, "route-table-runtime-"));

    temporaryRoots.push(root);

    await mkdir(join(root, "src/routes"), { recursive: true });

    await mkdir(join(root, "src/routes/early"), { recursive: true });

    await writeFile(
      join(root, "app.tsx"),
      'window.history.pushState({ startupEntry: "early" }, "", "/dashboard/early"); window.history.pushState(null, "", "/dashboard/"); export default function App(props: { children: () => unknown }) { return <html><head><title>Startup fixture</title></head><body>{props.children()}</body></html>; }',
    );

    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({
        mountURL: "/dashboard",
        target: { version: 1, runtime: "browser", profile: "static" },
      }),
    );

    await writeFile(
      join(root, "src/route-marker.ts"),
      "export function mark() { (globalThis as { routePageLoaded?: boolean }).routePageLoaded = true; return true; }",
    );

    await writeFile(
      join(root, "src/routes/+page.tsx"),
      'import { mark } from "../route-marker.ts"; import * as client from "hesperia/client"; export const loaded = mark(); export default function Page() { const count = client.state(0); return <button on:click={() => count.update(value => value + 1)}>{count()}</button>; }',
    );

    await writeFile(
      join(root, "src/routes/early/+page.tsx"),
      'export default function EarlyPage() { return <p data-startup-entry="early">Early history entry</p>; }',
    );

    await writeFile(
      join(root, "src/routes/+route.ts"),
      `import { route } from "hesperia/routing";
console.log("route-server-marker");
const guard = () => true;

export default route({
  guard,
  render: {
    clientRender: "required",
    ssr: "forbidden",
    stream: "forbidden",
    ssg: "forbidden",
    hydration: "forbidden",
  },
});
`,
    );

    const build = await prepareBuild(root).catch((error: unknown) => {
      if (typeof error === "object" && error !== null && "diagnostics" in error)
        throw new Error(
          `Nested startup fixture diagnostics: ${JSON.stringify(error.diagnostics)}`,
          { cause: error },
        );

      throw error;
    });

    const output = await writeBuild(root, build);
    const record = JSON.parse(
      await readFile(join(output, "hesperia-build.json"), "utf8"),
    ) as PersistedTargetedDeploymentV4;
    const captured = await readTargetedBuild(output);

    if (
      !("deployment" in captured) ||
      captured.version !== 4 ||
      captured.control.kind !== "browser"
    )
      throw new Error("The startup fixture did not capture a V4 browser deployment");

    const mainUrl = captured.control.hosting.startupAsset;
    const tableUrl = captured.control.routeTable;

    expect(record.version).toBe(4);
    expect(captured.deployment.mountPathname).toBe("/dashboard");
    expect(captured.inventory.files.has(tableUrl)).toBe(true);
    expect(captured.inventory.files.has(mainUrl)).toBe(true);

    const tableModule = await import(
      pathToFileURL(capturedAssetPath(root, record.assetDirectory, tableUrl)).href
    );

    expect(tableModule.default).toBeDefined();

    expect(marker.routePageLoaded).toBeUndefined();

    const diagnosticsParent = resolve(import.meta.dir, "../../.hesperia/browser-diagnostics");

    await mkdir(diagnosticsParent, { recursive: true });

    const diagnosticsDirectory = await mkdtemp(join(diagnosticsParent, "route-table-"));
    const diagnostics = startProcessDiagnostics({
      directory: diagnosticsDirectory,
      label: "bun-parent",
    });
    let server: Awaited<ReturnType<typeof previewProject>> | undefined;

    try {
      server = await observePreviewServer(() => previewProject(root, 0), diagnostics.mark);

      diagnostics.mark("preview-ready", { url: server.url.href });

      const wrapper = await (
        await fetch(new URL("/dashboard/_hesperia/startup.js", server.url))
      ).text();

      expect(wrapper).toContain(
        `import { start } from ${JSON.stringify(`./assets/${mainUrl.slice("/assets/".length)}`)}`,
      );

      expect(wrapper).toContain('await start("/dashboard")');

      diagnostics.mark("driver-spawn-start");

      const child = Bun.spawn(
        [
          "node",
          resolve(import.meta.dir, "fixtures/drivers/route-table-browser.mjs"),
          pathToFileURL(resolve(import.meta.dir, "../../node_modules/playwright/index.mjs")).href,
          server.url.href,
          diagnosticsDirectory,
        ],
        {
          stdout: "pipe",
          stderr: "pipe",
        },
      );

      diagnostics.mark("driver-spawned", { pid: child.pid });

      const [status, output, errors] = await Promise.all([
        child.exited.then((status) => {
          diagnostics.mark("driver-exited", { pid: child.pid, status });

          return status;
        }),
        new Response(child.stdout).text().then((output) => {
          diagnostics.mark("driver-stdout-eof");

          return output;
        }),
        captureDriverStderr(child.stderr, diagnosticsDirectory, diagnostics.mark),
      ]);

      if (status !== 0)
        throw new Error(
          `Generated startup failed; diagnostics=${diagnosticsDirectory}\nstdout:\n${output}\nstderr:\n${errors}`,
        );

      expect(output.trim().split(/\r?\n/u)).toStrictEqual([
        "chromium startup verified",
        "firefox startup verified",
        "webkit startup verified",
      ]);
    } catch (error) {
      diagnostics.mark("parent-error", { error: String(error) });

      throw error;
    } finally {
      try {
        diagnostics.mark("preview-close-start");

        await server?.close();

        diagnostics.mark("preview-close-complete");
      } finally {
        diagnostics.dispose();
      }
    }

    const guardPath = [...build.files.keys()].find(
      (path) => path.endsWith(".js") && path.includes("/assets/routes/guard-"),
    );

    expect(guardPath).toBeDefined();

    const javascript = await Promise.all(
      [...build.files.entries()]
        .filter(([path]) => path.endsWith(".js"))
        .map(([, file]) => file.text()),
    );

    expect(javascript.join("\n")).not.toContain("route-server-marker");

    const guardMap = await build.files.get(`${guardPath}.map`)!.text();

    expect(guardMap).not.toContain("route-server-marker");

    expect(guardMap).not.toContain("sourcesContent");
  } finally {
    if (previousMarker === undefined) delete marker.routePageLoaded;
    else marker.routePageLoaded = previousMarker;
  }
}, 30000);
