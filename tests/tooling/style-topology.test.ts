import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compileProjectModules, ModuleResolver } from "@hesperia/compiler/tooling";
import { bundleCssRoots } from "../../packages/tooling/src/css-bundling.ts";
import { PluginPipeline } from "../../packages/tooling/src/plugin-pipeline.ts";
import {
  buildStyleTopology,
  sameCloudflareRoleStyleEntries,
} from "../../packages/tooling/src/style-topology.ts";
import { linkFrameworkPackages, unlinkFrameworkPackages } from "./fixture-dependencies.ts";

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await unlinkFrameworkPackages(root);

    await rm(root, { recursive: true, force: true });
  }
});

test("Cloudflare style comparison omits only empty generated entries absent from the peer", () => {
  const common = [{ entryId: "app.tsx", closure: ["css:app.css"] }];
  const loader = {
    entryId: ".hesperia/generated/route-request-artifacts/route-load.ts",
    closure: [],
  };
  const generated = new Set([loader.entryId]);
  const none = new Set<string>();
  const request = [...common, loader];

  expect(sameCloudflareRoleStyleEntries(request, generated, common, none)).toBe(true);

  const styled = { ...loader, closure: ["css:route.css"] };

  expect(sameCloudflareRoleStyleEntries([...common, styled], generated, common, none)).toBe(false);

  const unowned = { ...loader, entryId: ".hesperia/generated/route-request-artifacts/other.ts" };

  expect(sameCloudflareRoleStyleEntries([...common, unowned], generated, common, none)).toBe(false);
  expect(sameCloudflareRoleStyleEntries(request, generated, common, generated)).toBe(false);
  expect(sameCloudflareRoleStyleEntries(request, generated, request, none)).toBe(true);
});

test("static preload follows a captured ESM bridge while direct owners stay separate", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-style-topology-"));

  roots.push(root);

  await linkFrameworkPackages(root);

  await mkdir(join(root, "src"));

  const app = join(root, "app.tsx");
  const reversed = join(root, "reversed.tsx");
  const card = join(root, "src", "Card.tsx");
  const bridge = join(root, "src", "card-bridge.mjs");
  const badge = join(root, "src", "Badge.tsx");

  await writeFile(join(root, "src", "card.css"), ".card{color:red}");

  await writeFile(join(root, "src", "shared.css"), ".shared{color:green}");

  await writeFile(join(root, "src", "badge.css"), ".badge{color:blue}");

  await writeFile(bridge, 'export { Card } from "./Card.tsx";');

  await writeFile(join(root, "src", "card-bridge.d.mts"), 'export { Card } from "./Card.tsx";');

  const sources = new Map([
    [
      app,
      'import { Card } from "./src/card-bridge.mjs"; import { Badge } from "./src/Badge.tsx"; export default function App() { return <div><Card/><Badge/></div>; }',
    ],
    [
      reversed,
      'import { Badge } from "./src/Badge.tsx"; import { Card } from "./src/Card.tsx"; export default function Reversed() { return <div><Badge/><Card/></div>; }',
    ],
    [card, 'import "./card.css"; import "./shared.css"; export function Card() { return <div/>; }'],
    [badge, 'import "./shared.css"; import "./badge.css"; export const Badge = () => <span/>;'],
  ]);
  const pipeline = new PluginPipeline();
  const prepared = await pipeline.prepareImports(sources, root);
  const transformed = await pipeline.transformSources(prepared.sources, root);
  const current = new Map([...transformed].map(([filename, value]) => [filename, value.current]));
  const resolution = new ModuleResolver(root, current, "production");
  const compilation = await compileProjectModules(
    [...current].map(([filename, source]) => ({ filename, source })),
    { root, resolution, styleIdentityRoot: root },
  );

  expect(
    compilation.checking.diagnostics.filter((item) => item.severity === "error"),
  ).toStrictEqual([]);

  expect(resolution.resolve(app, "./src/card-bridge.mjs").kind).toBe("resolved");

  expect(resolution.resolve(bridge, "./Card.tsx").kind).toBe("resolved");

  const bundled = await bundleCssRoots(root, prepared.styles, [], pipeline);
  const topology = buildStyleTopology(
    root,
    transformed,
    compilation,
    resolution,
    prepared.styles,
    [],
    bundled.roots,
    (_, offset) => offset,
  );

  const id = (name: string) => `css:src/${name}`;

  expect(topology.entries.find((item) => item.entryId === "app.tsx")?.closure).toStrictEqual([
    id("card.css"),
    id("shared.css"),
    id("badge.css"),
  ]);

  expect(topology.entries.find((item) => item.entryId === "reversed.tsx")?.closure).toStrictEqual([
    id("shared.css"),
    id("badge.css"),
    id("card.css"),
  ]);

  expect(
    topology.owners.find((item) => item.ownerId.startsWith("src/Card.tsx#"))?.styles,
  ).toStrictEqual([id("card.css"), id("shared.css")]);

  expect(
    topology.owners.find((item) => item.ownerId.startsWith("src/Badge.tsx#"))?.styles,
  ).toStrictEqual([id("shared.css"), id("badge.css")]);

  expect(topology.owners.find((item) => item.ownerId.startsWith("app.tsx#"))?.styles).toStrictEqual(
    [],
  );
});

test("a generated browser root inherits styles through its captured static sources", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-generated-style-root-"));

  roots.push(root);

  await linkFrameworkPackages(root);

  const component = join(root, "Card.tsx");
  const bridge = join(root, "card-bridge.mjs");
  const startup = {
    filename: join(root, "startup.ts"),
    source: 'export { Card } from "./card-bridge.mjs";',
  };
  const lazy = {
    filename: join(root, "lazy.ts"),
    source: 'export const load = () => import("./Card.tsx");',
  };

  await writeFile(join(root, "card.css"), ".card{color:red}");

  await writeFile(bridge, 'export { Card } from "./Card.tsx";');

  await writeFile(join(root, "card-bridge.d.mts"), 'export { Card } from "./Card.tsx";');

  const pipeline = new PluginPipeline();
  const prepared = await pipeline.prepareImports(
    new Map([[component, 'import "./card.css"; export function Card() { return <main/>; }']]),
    root,
  );
  const transformed = await pipeline.transformSources(prepared.sources, root);
  const current = new Map([...transformed].map(([filename, value]) => [filename, value.current]));

  for (const module of [startup, lazy]) current.set(module.filename, module.source);

  const resolution = new ModuleResolver(root, current, "production");
  const compilation = await compileProjectModules(
    [...current].map(([filename, source]) => ({ filename, source })),
    { root, resolution, browserTarget: true, styleIdentityRoot: root },
  );

  expect(
    compilation.checking.diagnostics.filter((item) => item.severity === "error"),
  ).toStrictEqual([]);
  expect(resolution.resolve(startup.filename, "./card-bridge.mjs").kind).toBe("resolved");
  expect(resolution.resolve(bridge, "./Card.tsx").kind).toBe("resolved");

  const bundled = await bundleCssRoots(root, prepared.styles, [], pipeline);
  const build = (roots: (typeof startup)[], modules: (typeof startup)[]) =>
    buildStyleTopology(
      root,
      transformed,
      compilation,
      resolution,
      prepared.styles,
      [],
      bundled.roots,
      (_, offset) => offset,
      [],
      { roots, modules },
    );
  const topology = build([startup, lazy], [startup, lazy]);

  expect(topology.entries.find((row) => row.entryId === "startup.ts")?.closure).toStrictEqual([
    "css:card.css",
  ]);
  expect(topology.entries.find((row) => row.entryId === "lazy.ts")?.closure).toStrictEqual([]);
  expect(topology.owners.find((row) => row.ownerId.startsWith("Card.tsx#"))?.styles).toStrictEqual([
    "css:card.css",
  ]);

  const changed = { ...startup, source: startup.source + "\nexport const surprise = true;" };

  expect(() => build([changed], [changed])).toThrow("Missing checked generated stylesheet source");
});

test("case-distinct CSS roots survive on Linux while repeated references dedupe", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-style-topology-"));

  roots.push(root);

  await linkFrameworkPackages(root);

  const app = join(root, "app.tsx");
  const upper = join(root, "Theme.css");
  const lower = join(root, "theme.css");

  await writeFile(upper, ".upper{color:red}");

  if (process.platform !== "win32") await writeFile(lower, ".lower{color:blue}");

  const distinctImport = process.platform === "win32" ? "" : 'import "./theme.css"; ';
  const authored = `import "./Theme.css"; ${distinctImport}import "./Theme.css"; export default function App() { return <div/>; }`;
  const pipeline = new PluginPipeline();
  const prepared = await pipeline.prepareImports(new Map([[app, authored]]), root);
  const transformed = await pipeline.transformSources(prepared.sources, root);
  const current = new Map([...transformed].map(([filename, value]) => [filename, value.current]));
  const resolution = new ModuleResolver(root, current, "production");
  const compilation = await compileProjectModules(
    [...current].map(([filename, source]) => ({ filename, source })),
    { root, resolution, styleIdentityRoot: root },
  );

  expect(
    compilation.checking.diagnostics.filter((item) => item.severity === "error"),
  ).toStrictEqual([]);

  const bundled = await bundleCssRoots(root, prepared.styles, [], pipeline);
  const topology = buildStyleTopology(
    root,
    transformed,
    compilation,
    resolution,
    prepared.styles,
    [],
    bundled.roots,
    (_, offset) => offset,
  );
  const expected =
    process.platform === "win32" ? ["css:Theme.css"] : ["css:Theme.css", "css:theme.css"];

  expect(bundled.roots.map((item) => item.id)).toStrictEqual(expected);

  expect(topology.entries.find((item) => item.entryId === "app.tsx")?.closure).toStrictEqual(
    expected,
  );

  expect(topology.owners.find((item) => item.ownerId.startsWith("app.tsx#"))?.styles).toStrictEqual(
    expected,
  );
});

test("generated CSS enters its owning module closure even when provenance is elsewhere", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-style-topology-"));

  roots.push(root);

  await linkFrameworkPackages(root);

  await mkdir(join(root, "src"));

  const app = join(root, "app.tsx");
  const card = join(root, "src", "Card.tsx");
  const origin = join(root, "theme.config.ts");
  const sources = new Map([
    [
      app,
      'import { Card } from "./src/Card.tsx"; export default function App() { return <div><Card/></div>; }',
    ],
    [card, 'export function Card() { return <div class="card"/>; }'],
  ]);
  const pipeline = new PluginPipeline();
  const prepared = await pipeline.prepareImports(sources, root);
  const transformed = await pipeline.transformSources(prepared.sources, root);
  const current = new Map([...transformed].map(([filename, value]) => [filename, value.current]));
  const resolution = new ModuleResolver(root, current, "production");
  const compilation = await compileProjectModules(
    [...current].map(([filename, source]) => ({ filename, source })),
    { root, resolution, styleIdentityRoot: root },
  );

  expect(
    compilation.checking.diagnostics.filter((item) => item.severity === "error"),
  ).toStrictEqual([]);

  const styles = [
    {
      id: "generated-card",
      owner: { kind: "component" as const, id: `${card}#Card` },
      css: ".card { color: purple }",
      origin: { filename: origin, start: 0, end: 1 },
    },
  ];
  const bundled = await bundleCssRoots(root, [], styles, pipeline);
  const topology = buildStyleTopology(
    root,
    transformed,
    compilation,
    resolution,
    [],
    styles,
    bundled.roots,
    (_, offset) => offset,
  );

  expect(topology.entries.find((item) => item.entryId === "src/Card.tsx")?.closure).toStrictEqual([
    "generated:generated-card",
  ]);

  expect(topology.entries.find((item) => item.entryId === "app.tsx")?.closure).toStrictEqual([
    "generated:generated-card",
  ]);

  expect(
    topology.owners.find((item) => item.ownerId.startsWith("src/Card.tsx#"))?.styles,
  ).toStrictEqual(["generated:generated-card"]);
});
