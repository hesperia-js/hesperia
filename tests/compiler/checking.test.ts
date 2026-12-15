import { expect, test } from "bun:test";
import { checkProjectModules, openCheckingProject } from "../../packages/compiler/src/checking.ts";
import { emitCheckingSession } from "../../packages/compiler/src/project-compilation.ts";
import { checkedAnalysisOrigin } from "../../packages/compiler/src/checking-origin.ts";
import { resolve } from "node:path";
import { compile } from "../../packages/compiler/src/index.ts";
import { compileProjectModules } from "../../packages/compiler/src/project-compilation.ts";
import { EditorProject } from "../../packages/language-server/src/project.ts";

test("checking and editor snapshots report compiler rejection at authored positions", async () => {
  const filename = "invalid-native-tree.tsx";
  const source =
    'const label: string = "🐈";\r\nexport function App() { return <table><tr><td>{label}</td></tr></table>; }';
  const compiled = await compile(source, { filename });
  const expected = compiled.diagnostics.find(
    (item) => item.code === "HES-HTML-CONTEXT" && item.message.startsWith("<table>"),
  );

  if (!expected) throw new Error("The compiler accepted a parser-sensitive table tree");

  expect(expected).toMatchObject({
    severity: "error",
    span: { start: source.indexOf("<table>"), end: source.indexOf("</table>") + "</table>".length },
  });

  expect(compiled.code).toBe("");

  const checked = await checkProjectModules([{ filename, source }]);

  expect(checked.diagnostics).toContainEqual(expected);

  const editor = await EditorProject.create([{ filename, source }]);

  try {
    expect(editor.diagnostics.diagnostics).toContainEqual(expected);
  } finally {
    await editor.dispose();
  }
});

test("binding body reads fail emission and checking at the authored call", async () => {
  const filename = "invalid-binding-read.tsx";
  const source =
    'import { client } from "hesperia";\r\ntype Target = HTMLInputElement;\r\nexport function App() { const label = "🐈"; const input = client.bind<Target>(); input().focus(); return <input bind={input} />; }';
  const compiled = await compile(source, { filename });
  const diagnostic = compiled.diagnostics.find((item) => item.code === "HES-BIND-BODY");

  expect(diagnostic).toMatchObject({
    code: "HES-BIND-BODY",
    severity: "error",
    span: { start: source.indexOf("input()"), end: source.indexOf("input()") + 7 },
  });

  expect(compiled.code).toBe("");

  if (!diagnostic) throw new Error("The compiler accepted a binding body read");

  expect((await checkProjectModules([{ filename, source }])).diagnostics).toContainEqual(
    diagnostic,
  );
});

test("checking retains spread and nested JSX expressions with exact authored offsets", async () => {
  const source =
    'const emoji = "🐈";\r\nexport function App() {\r\n const field = <input />;\r\n return <div {...missingSpread}>{field.nonexistent()} {true ? <input value={missingValue} /> : null}</div>;\r\n}';
  const result = await checkProjectModules([{ filename: "mapped-expressions.tsx", source }]);

  for (const [code, word] of [
    ["TS2304", "missingSpread"],
    ["TS2339", "nonexistent"],
    ["TS2304", "missingValue"],
  ]) {
    expect(
      result.diagnostics.some(
        (item) => item.code === code && item.span?.start === source.indexOf(word!),
      ),
    ).toBe(true);
  }
});

test("native property types also check attributes supplied through a spread", async () => {
  const source =
    'export function App() { const props = { disabled: "no" }; return <button {...props} />; }';
  const result = await checkProjectModules([{ filename: "spread-types.tsx", source }]);

  expect(
    result.diagnostics.some(
      (item) => item.severity === "error" && item.message.includes("disabled"),
    ),
  ).toBe(true);
});

test("unsafe permission recognizes Hesperia marker imports without rejecting unrelated methods", async () => {
  const plain = await checkProjectModules([
    {
      filename: "plain-method.tsx",
      source: 'const object = { unsafeHTML() { return "plain"; } }; object.unsafeHTML();',
    },
  ]);

  expect(plain.diagnostics).toStrictEqual([]);

  const alias = await checkProjectModules([
    {
      filename: "aliased-marker.tsx",
      source:
        'import { unsafeHTML as insert } from "hesperia/client"; export function App(){ return insert(<article />, "text"); }',
    },
  ]);

  expect(alias.diagnostics.some((item) => item.code === "HES-RAW-DISABLED")).toBe(true);
});

test("editor positions round-trip inside authored JSX expressions", async () => {
  const filename = "editor-positions.tsx";
  const source =
    "export function App(){ const field = <input />; return <div title={field.value}>{field.value}</div>; }";
  const session = await openCheckingProject([{ filename, source }]);

  try {
    expect(session.result.diagnostics).toStrictEqual([]);

    const view = [...session.views.values()][0]!;
    const position = source.lastIndexOf("field.value") + "field.".length;
    const generated = view.generatedOffset(position);

    expect(view.source.slice(generated, generated + 5)).toBe("value");

    expect(view.mapOffset(generated)).toBe(position);
  } finally {
    await session.dispose();
  }
});

test("checking respects project aliases, ambient declarations and strictness options", async () => {
  const result = await checkProjectModules(
    [
      {
        filename: "src/app.tsx",
        source:
          'import { value } from "@app/value"; import type { Component } from "runtime-alias"; const optional: string = null; export const app = <input value={value + appSuffix} />;',
      },
      { filename: "src/value.ts", source: 'export const value: string = "hello";' },
    ],
    {
      additionalFiles: [
        {
          filename: "tsconfig.json",
          source: JSON.stringify({
            compilerOptions: {
              strict: true,
              strictNullChecks: false,
              module: "ESNext",
              moduleResolution: "Bundler",
              paths: { "@app/*": ["./src/*"] },
              types: [],
              lib: ["DOM", "ESNext"],
            },
          }),
        },
        { filename: "globals.d.ts", source: "declare const appSuffix: string;" },
      ],
      resolutionOverrides: { browser: { "runtime-alias": "hesperia" } },
    },
  );

  expect(result.diagnostics).toStrictEqual([]);
});

test("project compilation checks declarations without emitting them", async () => {
  const filename = "declaration-only-fixture.ts";
  const result = await compileProjectModules([
    {
      filename,
      source:
        'import type { Marker } from "./declaration-only-fixture-model.mjs"; export const value: Marker = declarationOnlyFixtureGlobal;',
    },
    {
      filename: "declaration-only-fixture-global.d.ts",
      source: 'declare const declarationOnlyFixtureGlobal: "checked";',
    },
    {
      filename: "declaration-only-fixture-model.d.mts",
      source: 'export type Marker = "checked";',
    },
  ]);

  expect(result.checking.diagnostics).toStrictEqual([]);

  expect([...result.modules.keys()]).toStrictEqual([filename]);

  expect(result.modules.get(filename)?.code).toContain("declarationOnlyFixtureGlobal");
});

test("project configuration errors cannot disappear from checking results", async () => {
  const result = await checkProjectModules(
    [{ filename: "valid.ts", source: "export const valid = true;" }],
    {
      additionalFiles: [
        { filename: "tsconfig.json", source: '{ "compilerOptions": { "strict": "incorrect" } }' },
      ],
    },
  );

  expect(
    result.diagnostics.some((item) => item.severity === "error" && item.message.includes("strict")),
  ).toBe(true);

  expect(
    result.modules.some(
      (item) =>
        resolve(item.filename) === resolve("tsconfig.json") &&
        item.diagnostics.some((diagnostic) => diagnostic.message.includes("strict")),
    ),
  ).toBe(true);
});

test("supplementary files do not overwrite an authored checking view", async () => {
  const result = await checkProjectModules(
    [{ filename: "view-wins.tsx", source: "export const field = <input />; field.focus();" }],
    {
      additionalFiles: [{ filename: "view-wins.tsx", source: "this is not valid TSX" }],
    },
  );

  expect(result.diagnostics).toStrictEqual([]);
});

test("reserved list keys do not become ordinary component props", async () => {
  const prefix =
    'import { type Component } from "hesperia"; function Child(props: Component.Props<{ title: string }>){ return <span>{props.title()}</span>; }';

  expect(
    (
      await checkProjectModules([
        {
          filename: "keyed-child.tsx",
          source: prefix + 'export function App(){ return <Child key="row" title="hello" />; }',
        },
      ])
    ).diagnostics,
  ).toStrictEqual([]);

  const missing = await checkProjectModules([
    {
      filename: "missing-keyed-prop.tsx",
      source: prefix + 'export function App(){ return <Child key="row" />; }',
    },
  ]);

  expect(
    missing.diagnostics.some((item) => item.severity === "error" && item.message.includes("title")),
  ).toBe(true);

  const invalid = await checkProjectModules([
    {
      filename: "invalid-keyed-child.tsx",
      source: prefix + 'export function App(){ return <Child key={{}} title="hello" />; }',
    },
  ]);

  expect(invalid.diagnostics.some((item) => item.severity === "error")).toBe(true);
});

test("the async boundary accepts its native fallback and requires that fallback", async () => {
  const valid = await checkProjectModules([
    {
      filename: "async-boundary-types.tsx",
      source:
        'import {AsyncBoundary} from "hesperia"; export function App(){return <AsyncBoundary fallback={<span>waiting</span>}><input /></AsyncBoundary>;}',
    },
  ]);

  expect(valid.diagnostics).toStrictEqual([]);

  const missing = await checkProjectModules([
    {
      filename: "async-boundary-missing.tsx",
      source:
        'import {AsyncBoundary} from "hesperia"; export function App(){return <AsyncBoundary><input /></AsyncBoundary>;}',
    },
  ]);

  expect(missing.diagnostics.some((item) => item.severity === "error")).toBe(true);
});

test("checking retains source SVG facts with whole-path unknowns and separate branches", async () => {
  const filename = "svg-candidate-facts.tsx";
  const source = [
    'import { type Component, type Rendered } from "hesperia";',
    "type Props = { choose: boolean; pathData: string; imageHref: string; spread: { d: string } };",
    "export function App(props: Props) {",
    "  return <svg>",
    '    <path d="M0 0" />',
    '    <path d="M0 0 1 1" />',
    '    <path d="M0\f0 L1e1-.5" />',
    '    <path d="M0 0 A1 1 0 0110 10" />',
    '    <path d="M0 0 A-1 -2 0 0 1 3 4" />',
    '    <path d="M0 0 L1 1 2" />',
    '    <path d="M5. 1" />',
    "    <path d={props.pathData} />",
    '    <path d="L1 1" />',
    '    <path d="M0 0 Z" />',
    '    <path d="M0 0 L1 1" {...props.spread} />',
    '    <image href="data:image/png;base64,SGVsbG8=#preview" />',
    '    <image href="/icons/pixel.png" />',
    "    <image href={props.imageHref} />",
    '    <image href="data:,a " />',
    '    <image href="data:,a%20" />',
    '    <image href="data:image/png;name=pixel;BASE64,QQ%3D%3D#preview" />',
    '    <image href="data:,a%#preview" />',
    '    <image href="data:,a%G0" />',
    '    <image href="data:image;base64,QQ==" />',
    '    <image href="data:image/png;base64;name=pixel,QQ==" />',
    '    {props.choose ? <path d="M0 0 1 1" /> : <path d="M0 0 L1 1" />}',
    "  </svg>;",
    "}",
    "function ComponentSlot(props: Component.Props<{",
    "  children?: Rendered;",
    "  icon?: Rendered;",
    "}>) { return null; }",
    "export function ComponentOwner() {",
    '  return <ComponentSlot icon={<svg><path d="M0 0 1 1" /></svg>}>',
    '    <svg><path d="M0 0 1 1" /></svg>',
    "  </ComponentSlot>;",
    "}",
  ].join("\n");
  const session = await openCheckingProject([{ filename, source }]);

  try {
    const facts = session.analyses.get(filename)?.svgFacts;

    expect(session.result.diagnostics.filter((item) => item.code === "HES-EXPRESSION")).toEqual([]);
    expect(facts?.availability).toBe("available");

    if (!facts || facts.availability !== "available")
      throw new Error("The normal checking analysis did not retain SVG candidate facts");

    const root = facts.roots[0];
    const staticBranch = root?.branches.find((branch) => branch.branchId === "static");

    expect(staticBranch?.sourceExtent.complete).toBe(false);
    expect(staticBranch?.sourceExtent.unknowns).toContainEqual(
      expect.objectContaining({ reason: "spread-attribute" }),
    );
    expect(root?.span).toEqual({
      start: source.indexOf("<svg>"),
      end: source.indexOf("</svg>") + "</svg>".length,
    });

    for (const [site, element, attribute] of [
      [staticBranch?.pathSites[0], '<path d="M0 0" />', 'd="M0 0"'],
      [staticBranch?.pathSites[7], "<path d={props.pathData} />", "d={props.pathData}"],
      [
        staticBranch?.imageSites[0],
        '<image href="data:image/png;base64,SGVsbG8=#preview" />',
        'href="data:image/png;base64,SGVsbG8=#preview"',
      ],
    ] as const) {
      const elementStart = source.indexOf(element);
      const attributeStart = source.indexOf(attribute, elementStart);

      expect(site?.elementSpan).toEqual({
        start: elementStart,
        end: elementStart + element.length,
      });
      expect(site?.attributeSpan).toEqual({
        start: attributeStart,
        end: attributeStart + attribute.length,
      });
    }

    expect(staticBranch?.knownElementSites).toBe(22);
    expect(staticBranch?.pathSites.map((site) => [site.status, site.segmentCount])).toEqual([
      ["complete", 0],
      ["complete", 1],
      ["complete", 1],
      ["complete", 1],
      ["complete", 1],
      ["unknown", undefined],
      ["unknown", undefined],
      ["unknown", undefined],
      ["unknown", undefined],
      ["complete", 0],
      ["unknown", undefined],
    ]);
    expect(staticBranch?.pathSites[10]).toMatchObject({
      status: "unknown",
      unknownReason: "spread-attribute",
    });
    expect(staticBranch?.imageSites).toMatchObject([
      { status: "inline-data", payloadOctets: 5 },
      { status: "external" },
      { status: "unknown", unknownReason: "dynamic-image-href" },
      { status: "unknown", unknownReason: "unsupported-inline-data-url" },
      { status: "inline-data", payloadOctets: 2 },
      { status: "inline-data", payloadOctets: 1 },
      { status: "unknown", unknownReason: "unsupported-inline-data-url" },
      { status: "unknown", unknownReason: "unsupported-inline-data-url" },
      { status: "unknown", unknownReason: "unsupported-inline-data-url" },
      { status: "unknown", unknownReason: "unsupported-inline-data-url" },
    ]);

    for (const site of staticBranch?.imageSites ?? []) {
      if (site.status !== "inline-data") expect(site).not.toHaveProperty("payloadOctets");
    }

    expect(staticBranch?.runtimeExtent.status).toBe("unknown");

    const alternatives = root?.branches.filter((branch) => branch.branchId !== "static");

    expect(alternatives).toHaveLength(2);
    expect(alternatives?.map((branch) => branch.pathSites[0]?.segmentCount)).toEqual([1, 1]);
    expect(alternatives?.every((branch) => branch.knownElementSites === 1)).toBe(true);

    const componentRoots = facts.roots.slice(1);

    expect(componentRoots).toHaveLength(2);
    expect(
      componentRoots.map((componentRoot) => componentRoot.branches[0]?.pathSites[0]?.segmentCount),
    ).toEqual([1, 1]);
    expect(
      componentRoots.every((componentRoot) =>
        componentRoot.branches[0]?.runtimeExtent.unknowns.some(
          (item) => item.reason === "component-expansion",
        ),
      ),
    ).toBe(true);
    expect(source.length).toBe(1322);
    expect(session.result.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "HES-SPREAD" }),
        expect.objectContaining({ code: "TS2783" }),
      ]),
    );
    const analysis = session.analyses.get(filename);

    expect(analysis && checkedAnalysisOrigin(analysis)).toBeUndefined();
    expect(componentRoots.map((componentRoot) => componentRoot.span)).toEqual([
      { start: 1229, end: 1261 },
      { start: 1268, end: 1300 },
    ]);

    for (const componentRoot of componentRoots) {
      if (!componentRoot.span) throw new Error("SVG root has no proven authored span");
      expect(source.slice(componentRoot.span.start, componentRoot.span.end)).toBe(
        '<svg><path d="M0 0 1 1" /></svg>',
      );
    }
  } finally {
    await session.dispose();
  }
});

test("checked SVG sites retain independent choices and namespace re-entry", async () => {
  const filename = "svg-branches.tsx";
  const source = `function probe(value: unknown) { return Boolean(value); }
export function choose(flag: boolean) {
  const a = flag ? () => <svg id="first" /> : () => <svg id="second" />;
  const b = flag ? () => <svg id="third" /> : () => <svg id="fourth" />;
  const c = flag && (() => <svg id="right" />);

  if (probe(() => { return <svg id="test" />; })) return a;

  switch (probe(() => { return <svg id="discriminant" />; })) {
    case true: return b;
    default: return c;
  }
}

function label(input: unknown) { return String(Boolean(input)); }
export function Deferred() {
  return <main>{label(() => { return <svg id="child"><path d="M0 0 L1 1" /></svg>; })}</main>;
}

export function Diagram() {
  return <svg on:click={() => {
    probe(() => { return <svg id="deferred"><circle /></svg>; });
  }}><foreignObject><svg><path d="M0 0 L1 1" /></svg></foreignObject></svg>;
}`;
  const attributes = "svg-data-attributes.tsx";
  const attributeSource = `import type { Component } from "hesperia";
export function DataAttributes(props: Component.Props<{ shape: string; url: string }>) {
  return <svg>
    <path on:d={() => {}} d="M0 0 H1" />
    <path on:d={() => {}} />
    <path d={"M0 0 1 1 2 2 Z"} />
    <path d={\`M0 0 H\\x31 2 3\`} />
    <path d={props.shape()} on:d={() => {}} />
    <image on:href={() => {}} href="data:,abc" />
    <image on:href={() => {}} />
    <image href={"data:image/png;base64,QQ%3D%3D#preview "} />
    <image href={\`data:,%23%3F#ignored \`} />
    <image href={props.url()} on:href={() => {}} />
    <image href="data:,%2#0" />
    <image href="data:;base64,Q%0AQ==" />
    <image href="data:;base64,QQ==A#preview" />
    <image href="data:,a?ignored#preview" />
    <image href="data:,a #preview " />
    <image href="data:,a%20🙂" />
    <image href={\`data:,\${props.url()}\`} />
    <image href={"/picture.svg"} />
    <image href={\`icons/panel.svg\`} />
    <image href={""} />
    <image xlink:href="data:,legacy" href="data:,A" />
    <image href={"data:,BC"} xlink:href="data:,legacy" />
    <image xlink:href="data:,legacy" href="" />
    <image href="data:,%G0" xlink:href="data:,legacy" />
    <image xlink:href="data:,legacy" href={props.url() + "#live"} />
    <image xlink:href="data:,fallback" />
  </svg>;
}`;
  const plain = "ordinary-module.ts";
  const session = await openCheckingProject([
    { filename, source },
    { filename: attributes, source: attributeSource },
    {
      filename: plain,
      source:
        "export function sum(values: number[]) { let n = 0; for (const item of values) n += item; return n; }",
    },
  ]);

  try {
    expect(session.result.diagnostics.filter((item) => item.severity === "error")).toStrictEqual(
      [],
    );
    expect(session.analyses.get(plain)?.svgFacts).toStrictEqual({
      availability: "available",
      roots: [],
      unknowns: [],
    });
    const facts = session.analyses.get(filename)?.svgFacts;

    if (!facts || facts.availability !== "available") throw new Error("Missing checked SVG sites");

    const data = session.analyses.get(attributes)?.svgFacts;
    const observed = data?.roots[0]?.branches[0];

    if (!observed) throw new Error("Missing SVG attribute facts");

    expect(observed.knownElementSites).toBe(27);
    expect(observed.pathSites.map((site) => [site.status, site.segmentCount])).toStrictEqual([
      ["complete", 1],
      ["absent", undefined],
      ["complete", 2],
      ["complete", 3],
      ["unknown", undefined],
    ]);
    expect(observed.imageSites.map((site) => [site.status, site.payloadOctets])).toStrictEqual([
      ["inline-data", 3],
      ["absent", undefined],
      ["inline-data", 1],
      ["inline-data", 2],
      ["unknown", undefined],
      ["unknown", undefined],
      ["inline-data", 1],
      ["unknown", undefined],
      ["unknown", undefined],
      ["inline-data", 2],
      ["inline-data", 6],
      ["unknown", undefined],
      ["external", undefined],
      ["external", undefined],
      ["absent", undefined],
      ["inline-data", 1],
      ["inline-data", 2],
      ["absent", undefined],
      ["unknown", undefined],
      ["unknown", undefined],
      ["inline-data", 8],
    ]);

    for (const [site, text] of [
      [observed.pathSites[0], 'd="M0 0 H1"'],
      [observed.pathSites[2], 'd={"M0 0 1 1 2 2 Z"}'],
      [observed.pathSites[4], "d={props.shape()}"],
      [observed.imageSites[0], 'href="data:,abc"'],
      [observed.imageSites[2], 'href={"data:image/png;base64,QQ%3D%3D#preview "}'],
      [observed.imageSites[4], "href={props.url()}"],
      [observed.imageSites[12], 'href={"/picture.svg"}'],
      [observed.imageSites[13], "href={`icons/panel.svg`}"],
      [observed.imageSites[14], 'href={""}'],
      [observed.imageSites[15], 'href="data:,A"'],
      [observed.imageSites[16], 'href={"data:,BC"}'],
      [observed.imageSites[17], 'href=""'],
      [observed.imageSites[18], 'href="data:,%G0"'],
      [observed.imageSites[19], 'href={props.url() + "#live"}'],
      [observed.imageSites[20], 'xlink:href="data:,fallback"'],
    ] as const) {
      const start = attributeSource.indexOf(text);

      expect(start).toBeGreaterThanOrEqual(0);
      expect(site?.attributeSpan).toStrictEqual({ start, end: start + text.length });
    }

    expect(observed.pathSites[1]).not.toHaveProperty("attributeSpan");
    expect(observed.imageSites[1]).not.toHaveProperty("attributeSpan");
    expect(observed.pathSites[4]?.unknownReason).toBe("dynamic-path-data");
    expect(observed.imageSites[4]?.unknownReason).toBe("dynamic-image-href");
    expect(observed.imageSites[11]?.unknownReason).toBe("dynamic-image-href");
    expect(observed.imageSites[18]?.unknownReason).toBe("unsupported-inline-data-url");
    expect(observed.imageSites[19]?.unknownReason).toBe("dynamic-image-href");

    const branches = new Set<string>();

    for (const id of ["first", "second", "third", "fourth", "right", "test", "discriminant"]) {
      const html = `<svg id="${id}" />`;
      const root = facts.roots.find(
        (root) => root.span && source.slice(root.span.start, root.span.end) === html,
      );

      expect(root?.branches).toHaveLength(1);

      const branch = root?.branches[0];

      if (!branch) throw new Error(`Missing SVG branch for ${id}`);

      if (id === "test" || id === "discriminant") expect(branch.branchId).toBe("static");
      else {
        expect(branch.branchId).not.toBe("static");
        branches.add(branch.branchId);
      }
    }

    expect(branches.size).toBe(5);
    expect(facts.roots).toHaveLength(11);
    const child = facts.roots.find(
      (root) => root.span?.start === source.indexOf('<svg id="child">'),
    );

    expect(child?.branches[0]?.pathSites[0]?.segmentCount).toBe(1);
    expect(child?.branches[0]?.runtimeExtent.unknowns).toContainEqual(
      expect.objectContaining({ reason: "dynamic-child" }),
    );
    const deferred = facts.roots.find(
      (root) => root.span?.start === source.indexOf('<svg id="deferred">'),
    );

    expect(deferred?.branches[0]?.knownElementSites).toBe(2);
    const outer = facts.roots.find((root) => root.span?.start === source.indexOf("<svg on:click"));
    const inner = facts.roots.find((root) => root.span?.start === source.indexOf("<svg><path"));

    expect(outer?.branches[0]?.sourceExtent.complete).toBe(false);
    expect(outer?.branches[0]?.knownElementSites).toBe(2);
    expect(inner?.branches[0]?.knownElementSites).toBe(2);
    expect(inner?.branches[0]?.pathSites[0]?.segmentCount).toBe(1);
  } finally {
    await session.dispose();
  }
});

test("checking preserves authored SVG ranges across duplicate roots, erased types, and UTF-16", async () => {
  const path = '<path d="M0 0" />';
  const image = '<image href="/icon.png" />';
  const duplicateRoot = `<svg>${path}${image}</svg>`;
  const typedPath = '<path d={"M0 0" as string} />';
  const typedImage = '<image href={"/icon.png" as string} />';
  const typedRoot = `<svg>${typedPath}${typedImage}</svg>`;
  const unicodeRoot = `<svg>\r\n  <text>á🐈</text>\r\n  ${path}\r\n  ${image}\r\n</svg>`;
  const cases = [
    {
      filename: "svg-duplicate-roots.tsx",
      source: `export function Duplicate() { return <>${duplicateRoot}${duplicateRoot}</>; }`,
      roots: [duplicateRoot, duplicateRoot],
      path,
      pathAttribute: 'd="M0 0"',
      image,
      imageAttribute: 'href="/icon.png"',
      elementCount: 3,
    },
    {
      filename: "svg-erased-types.tsx",
      source: `export function Typed() { return ${typedRoot}; }`,
      roots: [typedRoot],
      path: typedPath,
      pathAttribute: 'd={"M0 0" as string}',
      image: typedImage,
      imageAttribute: 'href={"/icon.png" as string}',
      elementCount: 3,
    },
    {
      filename: "svg-utf16-crlf.tsx",
      source: `// 🐈\r\nexport function Unicode() {\r\n  return ${unicodeRoot};\r\n}`,
      roots: [unicodeRoot],
      path,
      pathAttribute: 'd="M0 0"',
      image,
      imageAttribute: 'href="/icon.png"',
      elementCount: 4,
    },
  ];
  const session = await openCheckingProject(
    cases.map(({ filename, source }) => ({ filename, source })),
  );

  try {
    expect(
      session.result.diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
    ).toStrictEqual([]);

    for (const item of cases) {
      const facts = session.analyses.get(item.filename)?.svgFacts;

      expect(facts?.availability).toBe("available");

      if (!facts || facts.availability !== "available")
        throw new Error(`SVG facts were unavailable for ${item.filename}`);

      expect(facts.roots).toHaveLength(item.roots.length);
      let nextRoot = 0;

      for (const [index, rootText] of item.roots.entries()) {
        const rootStart = item.source.indexOf(rootText, nextRoot);

        expect(rootStart).toBeGreaterThanOrEqual(nextRoot);
        const rootEnd = rootStart + rootText.length;
        const pathStart = item.source.indexOf(item.path, rootStart);
        const imageStart = item.source.indexOf(item.image, rootStart);
        const pathAttributeStart = item.source.indexOf(item.pathAttribute, pathStart);
        const imageAttributeStart = item.source.indexOf(item.imageAttribute, imageStart);

        expect(pathStart).toBeGreaterThanOrEqual(rootStart);
        expect(imageStart).toBeGreaterThanOrEqual(rootStart);
        expect(pathStart + item.path.length).toBeLessThanOrEqual(rootEnd);
        expect(imageStart + item.image.length).toBeLessThanOrEqual(rootEnd);
        expect(pathAttributeStart).toBeGreaterThanOrEqual(pathStart);
        expect(imageAttributeStart).toBeGreaterThanOrEqual(imageStart);
        expect(pathAttributeStart + item.pathAttribute.length).toBeLessThanOrEqual(
          pathStart + item.path.length,
        );
        expect(imageAttributeStart + item.imageAttribute.length).toBeLessThanOrEqual(
          imageStart + item.image.length,
        );

        const root = facts.roots[index];
        const branch = root?.branches.find((candidate) => candidate.branchId === "static");

        expect(root?.span).toStrictEqual({ start: rootStart, end: rootEnd });
        expect(branch?.knownElementSites).toBe(item.elementCount);
        expect(branch?.pathSites).toHaveLength(1);
        expect(branch?.imageSites).toHaveLength(1);
        expect(branch?.pathSites[0]?.elementSpan).toStrictEqual({
          start: pathStart,
          end: pathStart + item.path.length,
        });
        expect(branch?.pathSites[0]?.attributeSpan).toStrictEqual({
          start: pathAttributeStart,
          end: pathAttributeStart + item.pathAttribute.length,
        });
        expect(branch?.imageSites[0]?.elementSpan).toStrictEqual({
          start: imageStart,
          end: imageStart + item.image.length,
        });
        expect(branch?.imageSites[0]?.attributeSpan).toStrictEqual({
          start: imageAttributeStart,
          end: imageAttributeStart + item.imageAttribute.length,
        });
        nextRoot = rootEnd;
      }
    }
  } finally {
    await session.dispose();
  }
});

test("SVG facts retain both authored roots for a checked optional Rendered prop", async () => {
  const filename = "svg-checked-optional-prop.tsx";
  const source = `import { type Component, type Rendered } from "hesperia";
function ComponentSlot(props: Component.Props<{
  children?: Rendered;
  icon?: Rendered;
}>) { return null; }
export function ComponentOwner() {
  return <ComponentSlot icon={<svg><path d="M0 0 1 1" /></svg>}>
    <svg><path d="M0 0 1 1" /></svg>
  </ComponentSlot>;
}`;
  const session = await openCheckingProject([{ filename, source }]);

  try {
    expect(session.result.diagnostics).toEqual([]);
    const analysis = session.analyses.get(filename);

    expect(analysis && checkedAnalysisOrigin(analysis)).toBeDefined();
    const facts = analysis?.svgFacts;

    expect(facts?.availability).toBe("available");
    if (!facts || facts.availability !== "available") throw new Error("SVG facts unavailable");
    expect(facts.roots.map((root) => root.span)).toEqual([
      { start: 234, end: 266 },
      { start: 273, end: 305 },
    ]);

    for (const root of facts.roots) {
      if (!root.span) throw new Error("SVG root has no proven authored span");
      expect(source.slice(root.span.start, root.span.end)).toBe('<svg><path d="M0 0 1 1" /></svg>');
    }

    const emitted = emitCheckingSession(session);

    expect(emitted.checking.diagnostics).toEqual([]);
    expect(emitted.modules.get(filename)?.code).toBeTruthy();
  } finally {
    await session.dispose();
  }
});
