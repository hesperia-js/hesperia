import { afterEach, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Window } from "happy-dom";
import { Program } from "typescript/unstable/async";
import { mount, type Component } from "hesperia";
import {
  isCheckingSessionActive,
  openCheckingProject,
  requestCheckingCancellation,
  requestPluginEditorChecking,
  type ProjectCheckingOptions,
} from "../../packages/compiler/src/checking.ts";
import { ModuleResolver } from "../../packages/compiler/src/module-resolution.ts";
import {
  hasProjectTypingEvidenceCapture,
  readLiveTypingInputCapture,
  requestTypingEvidenceCapture,
} from "../../packages/compiler/src/typing-inputs.ts";
import { readConfiguration } from "../../packages/tooling/src/configuration.ts";
import { PluginPipeline } from "../../packages/tooling/src/plugin-pipeline.ts";
import {
  checkProject,
  checkSources,
  prepareBuild,
  prepareBuildLocal,
  preparePluginEditorWire,
  hydratePluginEditor,
  type PreparedBuild,
} from "../../packages/tooling/src/project.ts";
import { editorInProjectProcess } from "../../packages/tooling/src/project-worker-client.ts";
import { linkFrameworkPackages, unlinkFrameworkPackages } from "./fixture-dependencies.ts";

const roots: string[] = [];

async function writeBrowserStaticProject(root: string): Promise<void> {
  await writeFile(
    join(root, "hesperia.config.json"),
    JSON.stringify({ target: { version: 1, runtime: "browser", profile: "static" } }),
  );

  await mkdir(join(root, "src", "routes"), { recursive: true });

  await writeFile(
    join(root, "src", "routes", "+route.ts"),
    [
      'import { route } from "hesperia/routing";',
      "export default route({ render: {",
      '  clientRender: "required", ssr: "forbidden", stream: "forbidden",',
      '  ssg: "forbidden", hydration: "forbidden",',
      "} });",
    ].join("\n"),
  );

  await writeFile(
    join(root, "src", "routes", "+page.tsx"),
    "export default function Page() { return <main>Static page</main>; }",
  );
}

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await unlinkFrameworkPackages(root);

    await rm(root, { recursive: true, force: true });
  }
});

test("editor diagnostics leave the native typing inventory to builds", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-editor-inventory-"));

  roots.push(root);
  await linkFrameworkPackages(root);
  await mkdir(join(root, "src"));

  const filename = join(root, "app.tsx");
  const source =
    "export default function App() { return <html><head></head><body>OK</body></html>; }";

  await writeFile(filename, source);
  const names = spyOn(Program.prototype, "getSourceFileNames");

  try {
    const metadata = spyOn(Program.prototype, "getSourceFileMetadata");

    try {
      const build = await prepareBuildLocal(root, true);

      expect(build.diagnostics.filter((item) => item.severity === "error")).toStrictEqual([]);
      expect(names).toHaveBeenCalled();
      expect(metadata).toHaveBeenCalled();
      metadata.mockClear();

      const configuration = await readConfiguration(root);
      const files = new Map([[filename, source]]);
      const valid = await preparePluginEditorWire(files, root, configuration);

      expect(valid.diagnostics.filter((item) => item.severity === "error")).toStrictEqual([]);
      expect(valid.modules).toContainEqual({ filename, source });
      // Diagnostics enumerate source names for operation analysis and trusted prop brands.
      expect(metadata).not.toHaveBeenCalled();
      metadata.mockClear();

      const edited = 'export const count: number = "wrong";\n' + source;

      files.set(filename, edited);
      const wire = await preparePluginEditorWire(files, root, configuration);

      expect(wire.modules).toContainEqual({ filename, source: edited });
      expect(
        wire.diagnostics.some((item) => item.code === "TS2322" && item.filename === filename),
      ).toBe(true);
      expect(metadata).not.toHaveBeenCalled();

      names.mockClear();
      metadata.mockClear();
      const rebuilt = await prepareBuildLocal(root, true);

      expect(rebuilt.diagnostics.filter((item) => item.severity === "error")).toStrictEqual([]);
      expect(names).toHaveBeenCalled();
      expect(metadata).toHaveBeenCalled();
    } finally {
      metadata.mockRestore();
    }
  } finally {
    names.mockRestore();
  }
}, 60_000);

test("prepared editor checks preserve cancellation and explicit evidence", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-editor-route-"));

  roots.push(root);
  await linkFrameworkPackages(root);
  await mkdir(join(root, "src", "routes"), { recursive: true });

  const filename = join(root, "src", "routes", "+route.ts");
  const source = 'import { route } from "hesperia/routing"; export default route({});';
  const modules = [{ filename, source }];
  const resolution = new ModuleResolver(root, new Map([[filename, source]]), "development");
  const jsx = join(root, ".hesperia", "jsx.d.ts");
  const options: ProjectCheckingOptions = {
    root,
    browserTarget: false,
    resolution,
    routeSelections: [{ filename, routeId: "/", pattern: "/", modes: ["request"] }],
  };

  requestPluginEditorChecking(options);
  expect(resolution.capturedPathIdentity(jsx)).toBeUndefined();

  const editor = await openCheckingProject(modules, options);

  try {
    expect(editor.result.diagnostics).toStrictEqual([]);
    expect(resolution.capturedPathIdentity(jsx)).toBeDefined();
    expect(hasProjectTypingEvidenceCapture(editor)).toBe(false);
  } finally {
    await editor.dispose();
  }

  expect(isCheckingSessionActive(editor)).toBe(false);
  requestTypingEvidenceCapture(options);
  const build = await openCheckingProject(modules, options);

  try {
    expect(build.result.diagnostics).toStrictEqual([]);
    const live = readLiveTypingInputCapture(build);

    expect(live?.environment.projectInputs.routeCheckingMode).toBe("request");
  } finally {
    await build.dispose();
  }

  expect(readLiveTypingInputCapture(build)).toBeUndefined();

  const controller = new AbortController();
  const cancelled = requestCheckingCancellation({ ...options }, controller.signal);

  requestPluginEditorChecking(cancelled);
  controller.abort(new Error("editor request retired"));
  await expect(openCheckingProject(modules, cancelled)).rejects.toThrow("editor request retired");
}, 60_000);

test("an open configuration imported as text also counts as an asset dependency", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-config-asset-"));

  roots.push(root);

  await linkFrameworkPackages(root);

  const config = join(root, "hesperia.config.ts");
  const app = join(root, "app.tsx");
  const settings = "export default {};";
  const source = "export default function App() { return <html><head></head><body /></html>; }";
  const files = new Map([
    [config, settings],
    [app, source],
  ]);

  await writeFile(config, settings);

  await writeFile(app, source);

  const plain = await editorInProjectProcess(root, files, AbortSignal.timeout(60_000));

  expect(plain.configurationSourceOnly).toBe(true);

  const seen: string[] = [];
  const transformed = await preparePluginEditorWire(files, root, {
    ...plain.configuration,
    plugins: [
      {
        name: "observe-config",
        transformSource(input) {
          if (input.filename === config) seen.push(input.authored);

          return undefined;
        },
      },
    ],
  });

  expect(seen).toEqual([settings]);
  expect(transformed.configurationSourceOnly).toBeUndefined();

  const withImport =
    'import text from "./hesperia.config.ts" with { type: "string" };\n' +
    source.replace("<body />", "<body>{text}</body>");

  files.set(app, withImport);

  await writeFile(app, withImport);

  const imported = await editorInProjectProcess(root, files, AbortSignal.timeout(60_000));

  expect(imported.configurationSourceOnly).toBeUndefined();
  expect(imported.declarationOrigins).toHaveLength(1);
  expect(
    imported.watch.filter((entry) => entry.kind === "file" && entry.file === config),
  ).toHaveLength(1);
}, 120_000);

test("text and parsed JSON are separate views of one captured revision", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-assets-"));

  roots.push(root);

  const filename = join(root, "app.ts");
  const asset = join(root, "data.json");

  await writeFile(asset, '{"label":"visible","count":3,"tags":["one","two"]}');

  const authored = `import text from "./data.json";
import data from "./data.json" with { type: "json" };
export const later = () => import("./data.json", { with: { type: "json" } });
const label: string = data.label;
export { text, label };`;
  const pipeline = new PluginPipeline();
  const prepared = await pipeline.prepareImports(new Map([[filename, authored]]), root);

  expect(pipeline.capturedFiles).toHaveLength(1);

  expect(pipeline.capturedFiles[0]?.filename).toBe(asset);

  expect(prepared.projections).toHaveLength(3);

  expect(prepared.projections[0]?.result.browser.code).toContain("one");

  expect(prepared.projections[0]?.result.declaration.code).toContain("value: string");

  expect(prepared.projections[1]?.result.browser.code).toContain("JSON.parse");

  expect(prepared.projections[1]?.result.declaration.code).toContain('"label": string');

  expect(prepared.projections[1]?.result.declaration.code).toContain('"count": number');

  expect(prepared.projections[1]?.result.declaration.code).toContain('"tags": string[]');

  expect(prepared.sources.get(filename)?.current).not.toContain("with {");

  expect(prepared.sources.get(filename)?.current).toContain("() => import(");

  const diagnostics = await checkSources(new Map([[filename, authored]]), root);

  expect(diagnostics.filter((item) => item.severity === "error")).toStrictEqual([]);
});

test("quoted type keys select the same static and finite dynamic JSON interpretation", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-assets-"));

  roots.push(root);

  const filename = join(root, "app.ts");

  await writeFile(join(root, "data.json"), '{"count":7}');

  const authored = `import data from "./data.json" with { "type": "json" };
export const count: number = data.count;
export const later = () => import("./data.json", { "with": { "type": "json" } });`;
  const pipeline = new PluginPipeline();
  const prepared = await pipeline.prepareImports(new Map([[filename, authored]]), root);

  expect(pipeline.diagnostics).toStrictEqual([]);

  expect(pipeline.capturedFiles).toHaveLength(1);

  expect(prepared.projections).toHaveLength(2);

  expect(
    prepared.projections.every((item) => item.result.browser.code.includes("JSON.parse")),
  ).toBe(true);

  expect(prepared.sources.get(filename)?.current).not.toContain('"type": "json"');

  expect(
    (await checkSources(new Map([[filename, authored]]), root)).filter(
      (item) => item.severity === "error",
    ),
  ).toStrictEqual([]);

  await expect(
    new PluginPipeline().prepareImports(
      new Map([[filename, 'import data from "./data.json" with { "mode": "json" };']]),
      root,
    ),
  ).rejects.toThrow("Only with { type:");

  await expect(
    new PluginPipeline().prepareImports(
      new Map([
        [
          filename,
          'export const later = () => import("./data.json", { with: { "mode": "json" } });',
        ],
      ]),
      root,
    ),
  ).rejects.toThrow("Only import(path");

  for (const source of [
    'export const later = () => import("./data.json", { with: { ["type"]: "json" } });',
    'export const later = () => import("./data.json", { ["with"]: { type: "json" } });',
  ])
    await expect(
      new PluginPipeline().prepareImports(new Map([[filename, source]]), root),
    ).rejects.toThrow("Only import(path");
});

test("binary assets need explicit types and produce completed native Blobs", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-assets-"));

  roots.push(root);

  const filename = join(root, "app.ts");

  await writeFile(join(root, "photo.jpg"), new Uint8Array([0, 255, 1, 2]));

  const pipeline = new PluginPipeline();

  await pipeline.prepareImports(new Map([[filename, 'import photo from "./photo.jpg";']]), root);

  expect(pipeline.diagnostics[0]?.message).toContain("requires an explicit type");

  const prepared = await new PluginPipeline().prepareImports(
    new Map([[filename, 'import photo from "./photo.jpg" with { type: "image/png" };']]),
    root,
  );
  const result = prepared.projections[0]!.result;

  expect(result.diagnostics?.[0]?.message).toContain("bytes are not converted");

  const browserModule = join(root, "projected.mjs");

  await writeFile(browserModule, result.browser.code);

  const module = await import(pathToFileURL(browserModule).href);

  expect(module.default).toBeInstanceOf(Blob);

  expect(module.default.type).toBe("image/png");

  expect([...new Uint8Array(await module.default.arrayBuffer())]).toStrictEqual([0, 255, 1, 2]);

  const wrongCategory = new PluginPipeline();

  await wrongCategory.prepareImports(
    new Map([[filename, 'import photo from "./photo.jpg" with { type: "audio" };']]),
    root,
  );

  expect(wrongCategory.diagnostics[0]?.message).toContain("needs a full MIME type");
});

test("malformed text, missing assets, and unsupported explicit types fail at the import", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-assets-"));

  roots.push(root);

  const filename = join(root, "app.ts");

  await writeFile(join(root, "bad.data"), new Uint8Array([0xff]));

  await writeFile(join(root, "bad.json"), "{not json}");

  const diagnostic = async (source: string) => {
    const pipeline = new PluginPipeline();

    await pipeline.prepareImports(new Map([[filename, source]]), root);

    return pipeline.diagnostics[0];
  };

  expect((await diagnostic('import value from "./bad.data";'))?.message).toContain(
    "Malformed UTF-8",
  );

  expect((await diagnostic('import value from "./missing.txt";'))?.message).toContain("ENOENT");

  expect(
    (await diagnostic('import value from "./bad.data" with { type: "not-supported" };'))?.message,
  ).toContain("Unknown custom import type");

  expect(
    (await diagnostic('import value from "./bad.json" with { type: "json" };'))?.message,
  ).toContain("Invalid JSON");

  const checked = await checkSources(
    new Map([[filename, 'import value from "./bad.data";']]),
    root,
  );

  expect(
    checked.some(
      (item) =>
        item.code === "HES-PLUGIN" &&
        item.filename === filename &&
        item.span?.start === 0 &&
        item.message.includes("Malformed UTF-8"),
    ),
  ).toBe(true);
});

test("untyped SVG is source text while explicit image/svg+xml is a Blob", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-assets-"));

  roots.push(root);

  const filename = join(root, "app.ts");

  await writeFile(join(root, "logo.svg"), '<svg viewBox="0 0 1 1"></svg>');

  const pipeline = new PluginPipeline();
  const prepared = await pipeline.prepareImports(
    new Map([
      [
        filename,
        'import text from "./logo.svg"; import blob from "./logo.svg" with { type: "image/svg+xml" };',
      ],
    ]),
    root,
  );

  expect(pipeline.diagnostics).toStrictEqual([]);

  expect(pipeline.capturedFiles).toHaveLength(1);

  expect(prepared.projections[0]?.result.declaration.code).toContain("value: string");

  expect(prepared.projections[1]?.result.declaration.code).toContain("value: Blob");
});

test(
  "a cached SVG image still respects the checked SVG byte limit",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "hesperia-svg-cached-limit-"));

    roots.push(root);

    const filename = join(root, "app.ts");
    const assetFilename = join(root, "logo.svg");
    const contents = svgWithByteLength(10_485_761);

    expect(Buffer.byteLength(contents, "utf8")).toBe(10_485_761);

    expect(contents.length).toBe(10_485_760);

    await writeFile(assetFilename, contents);

    const pipeline = new PluginPipeline();
    const prepared = await pipeline.prepareImports(
      new Map([
        [
          filename,
          'import image from "./logo.svg" with { type: "image/svg+xml" }; import Icon from "./logo.svg" with { type: "svg" };',
        ],
      ]),
      root,
    );

    expect(prepared.projections).toHaveLength(2);

    expect(prepared.projections[0]?.result.declaration.code).toContain("value: Blob");

    expect(prepared.projections[0]?.result.diagnostics ?? []).toStrictEqual([]);

    expect(pipeline.capturedFiles).toHaveLength(1);

    const captured = pipeline.capturedFiles[0]!;

    expect(captured.blob.size).toBe(10_485_761);

    expect(pipeline.captureUses).toStrictEqual([
      {
        version: 1,
        kind: "builtin-import",
        importer: filename,
        specifier: "./logo.svg",
        filename: assetFilename,
        digest: captured.digest,
      },
    ]);

    expect(prepared.projections[1]?.result.diagnostics).toStrictEqual([
      {
        severity: "error",
        origin: { filename: assetFilename },
        message: `Standalone SVG exceeds the byte limit: ${assetFilename}. Author an unusually large SVG as a Hesperia component, or import it explicitly as an image.`,
      },
    ]);
  },
  { timeout: 45_000 },
);
test(
  "HTML and SVG component imports use the checked projection with default permissions",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "hesperia-markup-assets-"));

    roots.push(root);

    await mkdir(join(root, "src"));

    const filename = join(root, "app.tsx");

    await writeFile(join(root, "panel.html"), '<button title="from file">Click</button>');

    await writeFile(
      join(root, "fragment.html"),
      '<span id="fragment-one">one</span><span id="fragment-two">two</span>',
    );

    await writeFile(
      join(root, "icon.svg"),
      [
        '<?xml version="1.0" encoding="UTF-8"?>',
        "<!--prolog-->",
        "<?tool data?>",
        '<svg:svg xmlns:svg="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 1 1">',
        "<svg:text>A&amp;B&#65;&#x1F600;\rC\r\nD<![CDATA[E\r\nF]]>G</svg:text>",
        '<svg:path d="M0 0 1 1" data-note=" \t A  &amp;&#x20;&#66;&#9; \r\n C  "/>',
        '<svg:image href="data:image/png;base64,SGVsbG8=#preview"/>',
        '<svg:image xlink:href="data:application/octet-stream,%41%42#preview"/>',
        '<svg:image href="/icons/pixel.png"/>',
        '<svg:image href="d&#x9;ata:,abc"/>',
        '<svg:image xlink:href="data:image/png;base64,QQ%3D%3D#preview&#x20;"/>',
        '<svg:image href="data:,%23%3F#preview&#x20;"/>',
        '<svg:image href="data:,a%2#0"/>',
        '<svg:image xlink:href="data:,legacy" href="data:,%41"/>',
        '<svg:image href="" xlink:href="data:,legacy"/>',
        '<svg:image href="data:,%2" xlink:href="data:,legacy"/>',
        "</svg:svg>",
        "<!--epilog-->",
        "<?tool data?>",
      ].join(""),
    );

    const developmentSource = `import Panel from "./panel.html" with { type: "html" };
import Fragment from "./fragment.html" with { type: "html" };
import Icon from "./icon.svg" with { type: "svg" };
export default function App() { return <html><head /><body><main><Panel title="caller" /><Fragment /><Icon /></main></body></html>; }`;

    await writeFile(filename, developmentSource);

    await linkFrameworkPackages(root);

    expect((await checkProject(root)).filter((item) => item.severity === "error")).toStrictEqual(
      [],
    );

    const build = await prepareBuild(root, true);

    expect(build.sources).toContain(join(root, "panel.html"));

    expect(build.sources).toContain(join(root, "fragment.html"));

    expect(build.sources).toContain(join(root, "icon.svg"));

    const pipeline = new PluginPipeline();
    const prepared = await pipeline.prepareImports(
      new Map([[filename, 'import Icon from "./icon.svg" with { type: "svg" };']]),
      root,
    );

    expect(pipeline.diagnostics.filter((item) => item.severity === "error")).toStrictEqual([]);

    const markupFacts = prepared.projections[0]?.markup?.svgFacts;

    expect(markupFacts?.availability).toBe("available");

    expect(markupFacts?.roots[0]?.branches[0]).toMatchObject({
      knownElementSites: 13,
      pathSites: [{ status: "complete", segmentCount: 1 }],
      imageSites: [
        { status: "inline-data", payloadOctets: 5 },
        { status: "inline-data", payloadOctets: 2 },
        { status: "external" },
        { status: "unknown", unknownReason: "unsupported-inline-data-url" },
        { status: "inline-data", payloadOctets: 1 },
        { status: "inline-data", payloadOctets: 2 },
        { status: "unknown", unknownReason: "unsupported-inline-data-url" },
        { status: "inline-data", payloadOctets: 1 },
        { status: "absent" },
        { status: "unknown", unknownReason: "unsupported-inline-data-url" },
      ],
    });

    expect(markupFacts?.roots[0]?.branches[0]?.imageSites[2]).not.toHaveProperty("payloadOctets");
    expect(markupFacts?.roots[0]?.branches[0]?.imageSites[3]).not.toHaveProperty("payloadOctets");
    expect(markupFacts?.roots[0]?.branches[0]?.imageSites[6]).not.toHaveProperty("payloadOctets");
    expect(markupFacts?.roots[0]?.branches[0]?.imageSites[8]).not.toHaveProperty("payloadOctets");
    expect(markupFacts?.roots[0]?.branches[0]?.imageSites[9]).not.toHaveProperty("payloadOctets");

    const editorSource = [
      'import Icon from "./icon.svg" with { type: "svg" };',
      "export function EditorApp() { return <Icon />; }",
    ].join("\n");
    const editorWire = await preparePluginEditorWire(
      new Map([[filename, editorSource]]),
      root,
      await readConfiguration(root),
    );
    const importedRecord = editorWire.svgFacts?.find(
      (record) =>
        record.sourceKind === "imported-svg" && record.filename === join(root, "icon.svg"),
    );

    expect(importedRecord?.sourceDigest).toBe(pipeline.capturedFiles[0]?.digest);
    expect(importedRecord?.spanCoordinateSpace).toBe("unavailable");
    expect(importedRecord?.facts.roots[0]?.branches[0]?.pathSites[0]?.segmentCount).toBe(1);

    const browserModule = join(root, "icon.mjs");

    await writeFile(browserModule, prepared.projections[0]!.result.browser.code);

    const generated = (await import(pathToFileURL(browserModule).href)) as {
      default: Component<object>;
    };
    const window = new Window();
    let app: ReturnType<typeof mount> | undefined;

    try {
      app = mount(window.document.body as unknown as Element, generated.default, {});

      await app.settled();

      const path = window.document.getElementsByTagName("svg:path")[0];

      expect(path?.namespaceURI).toBe("http://www.w3.org/2000/svg");

      expect(path?.localName).toBe("path");

      expect(path?.getAttribute("data-note")).toBe("   A  & B\t   C  ");
    } finally {
      app?.dispose();

      await window.happyDOM.close();
    }

    const productionSource = `import Panel from "./panel.html" with { type: "html" };
import Fragment from "./fragment.html" with { type: "html" };
import Icon from "./icon.svg" with { type: "svg" };
export default function App(props: { children: () => unknown }) { return <html><head /><body><main><Panel title="caller" /><Fragment /><Icon /></main>{props.children()}</body></html>; }`;

    await writeFile(filename, productionSource);

    expect((await checkProject(root)).filter((item) => item.severity === "error")).toStrictEqual(
      [],
    );

    await writeBrowserStaticProject(root);

    const productionBuild = await prepareBuild(root);

    expect(productionBuild.sources).toContain(join(root, "panel.html"));

    expect(productionBuild.sources).toContain(join(root, "fragment.html"));

    expect(productionBuild.sources).toContain(join(root, "icon.svg"));

    const source = await Bun.file(filename).text();

    for (const badUse of [
      '<Fragment title="blocked" />',
      '<Fragment children="blocked" />',
      "<Fragment bind={{}} />",
    ]) {
      await writeFile(filename, source.replace("<Fragment />", badUse));

      const invalidProps = await checkProject(root);

      expect(invalidProps.some((item) => item.severity === "error")).toBe(true);
    }

    await writeFile(filename, source);
  },
  { timeout: 120_000 },
);

const logicalTextRunLimit = 10_000_000;

const repeatedText = (length: number): string => "x".repeat(length);

const svgWithText = (content: string, attributes = ""): string =>
  `<svg xmlns="http://www.w3.org/2000/svg"><text${attributes}>${content}</text></svg>`;

function svgWithByteLength(length: number): string {
  const prefix = '<svg xmlns="http://www.w3.org/2000/svg"><!--é';
  const suffix = "--></svg>";
  const paddingLength = length - Buffer.byteLength(prefix + suffix, "utf8");

  return prefix + "x".repeat(paddingLength) + suffix;
}

async function checkSvgProject(contents: string) {
  const root = await mkdtemp(join(tmpdir(), "hesperia-svg-limit-"));

  roots.push(root);

  const filename = join(root, "app.tsx");
  const assetFilename = join(root, "icon.svg");

  await mkdir(join(root, "src"));

  await writeFile(assetFilename, contents);

  await writeFile(
    filename,
    `import Icon from "./icon.svg" with { type: "svg" };
export { Icon };
export default function App() { return <html><head /><body /></html>; }`,
  );

  await linkFrameworkPackages(root);

  return {
    assetFilename,
    errors: (await checkProject(root)).filter((item) => item.severity === "error"),
  };
}

test.each([
  { name: "accepts the exact limit", rawBytes: 10_485_760, rejects: false },
  { name: "rejects one byte over the limit", rawBytes: 10_485_761, rejects: true },
])(
  "checked SVG imports enforce the raw byte limit: $name",
  async (entry) => {
    const contents = svgWithByteLength(entry.rawBytes);

    expect(Buffer.byteLength(contents, "utf8")).toBe(entry.rawBytes);

    expect(contents.length).toBe(entry.rawBytes - 1);

    const { assetFilename, errors } = await checkSvgProject(contents);

    if (entry.rejects) {
      expect(errors).toHaveLength(1);

      expect(errors[0]).toMatchObject({
        code: "HES-PLUGIN",
        filename: assetFilename,
        message: `Standalone SVG exceeds the byte limit: ${assetFilename}. Author an unusually large SVG as a Hesperia component, or import it explicitly as an image.`,
      });

      expect(errors[0]?.span).toBeUndefined();
    } else {
      expect(errors).toStrictEqual([]);
    }
  },
  { timeout: 45_000 },
);
test.each([
  {
    name: "accepts an exact literal run",
    svg: () => svgWithText(repeatedText(logicalTextRunLimit)),
    rejects: false,
  },
  {
    name: "counts predefined, decimal, hexadecimal, and astral references at the exact limit",
    svg: () => svgWithText(repeatedText(logicalTextRunLimit - 5) + "&amp;&#65;&#x41;&#x1F600;"),
    rejects: false,
  },
  {
    name: "rejects a decoded reference beyond the exact limit",
    svg: () => svgWithText(repeatedText(logicalTextRunLimit - 4) + "&amp;&#65;&#x41;&#x1F600;"),
    rejects: true,
  },
  {
    name: "counts CR and CRLF as two normalized units at the exact limit",
    svg: () => svgWithText(repeatedText(logicalTextRunLimit - 2) + "\r\r\n"),
    rejects: false,
  },
  {
    name: "rejects a normalized CR beyond the exact limit",
    svg: () => svgWithText(repeatedText(logicalTextRunLimit) + "\r"),
    rejects: true,
  },
  {
    name: "rejects a normalized CRLF beyond the exact limit",
    svg: () => svgWithText(repeatedText(logicalTextRunLimit) + "\r\n"),
    rejects: true,
  },
  {
    name: "joins CDATA and ordinary text at the exact limit",
    svg: () => svgWithText(`<![CDATA[${repeatedText(5_000_000)}]]>${repeatedText(5_000_000)}`),
    rejects: false,
  },
  {
    name: "rejects CDATA and ordinary text when their joined run exceeds the limit",
    svg: () => svgWithText(`<![CDATA[${repeatedText(5_000_001)}]]>${repeatedText(5_000_000)}`),
    rejects: true,
  },
  {
    name: "rejects ordinary text followed by CDATA when their joined run exceeds the limit",
    svg: () => svgWithText(`${repeatedText(5_000_000)}<![CDATA[${repeatedText(5_000_001)}]]>`),
    rejects: true,
  },
  {
    name: "resets at a nested element boundary",
    svg: () => svgWithText(`${repeatedText(5_000_001)}<tspan>${repeatedText(5_000_000)}</tspan>`),
    rejects: false,
  },
  {
    name: "resets at a comment boundary",
    svg: () => svgWithText(`${repeatedText(5_000_001)}<!-- split -->${repeatedText(5_000_000)}`),
    rejects: false,
  },
  {
    name: "resets at a processing instruction boundary",
    svg: () => svgWithText(`${repeatedText(5_000_001)}<?split data?>${repeatedText(5_000_000)}`),
    rejects: false,
  },
  {
    name: "keeps attribute content outside the text-run limit",
    svg: () =>
      svgWithText(repeatedText(logicalTextRunLimit), ' data-note="&amp;&#65;&#x41;&#x1F600;"'),
    rejects: false,
  },
])(
  "checked SVG imports enforce decoded logical text runs: $name",
  async (entry) => {
    const root = await mkdtemp(join(tmpdir(), "hesperia-svg-text-limit-"));

    roots.push(root);

    const filename = join(root, "app.tsx");
    const assetFilename = join(root, "icon.svg");

    await mkdir(join(root, "src"));

    await writeFile(assetFilename, entry.svg());

    await writeFile(
      filename,
      `import Icon from "./icon.svg" with { type: "svg" };
export { Icon };
export default function App() { return <html><head /><body /></html>; }`,
    );

    await linkFrameworkPackages(root);

    const errors = (await checkProject(root)).filter((item) => item.severity === "error");

    if (entry.rejects) {
      expect(errors).toHaveLength(1);

      expect(errors[0]).toMatchObject({
        code: "HES-PLUGIN",
        filename: assetFilename,
        message: "Invalid standalone SVG/XML: Limit exceeded",
      });

      expect(errors[0]?.span).toBeUndefined();
    } else {
      expect(errors).toStrictEqual([]);
    }
  },
  { timeout: 45_000 },
);

test(
  "HTML fragment imports reject caller props at each authored use",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "hesperia-fragment-props-"));

    roots.push(root);

    await mkdir(join(root, "src"));

    await writeFile(
      join(root, "fragment.html"),
      '<span id="fragment-one">one</span><span id="fragment-two">two</span>',
    );

    await writeFile(
      join(root, "app.tsx"),
      `import Fragment from "./fragment.html" with { type: "html" };
export default function App() { return <html><head /><body><main><Fragment /></main></body></html>; }`,
    );

    const fragmentSource = [
      'import Fragment from "../fragment.html" with { type: "html" };',
      "export default function FragmentCase() { return <Fragment />; }",
    ].join("\n");
    const fragmentCases = (
      [
        ["title", '<Fragment title="blocked" />'],
        ["children", '<Fragment children="blocked" />'],
        ["bind", "<Fragment bind={{}} />"],
      ] as const
    ).map(([name, use]) => {
      const source = fragmentSource.replace("<Fragment />", use);
      const start = source.indexOf(use);

      return {
        filename: join(root, "src", `fragment-${name}.tsx`),
        source,
        start,
        end: start + use.length,
      };
    });

    for (const entry of fragmentCases) {
      await writeFile(entry.filename, fragmentSource);
    }

    await linkFrameworkPackages(root);

    expect((await checkProject(root)).filter((item) => item.severity === "error")).toStrictEqual(
      [],
    );

    try {
      for (const entry of fragmentCases) {
        await writeFile(entry.filename, entry.source);
      }

      const primary = (await checkProject(root)).filter(
        (item) => item.severity === "error" && item.code !== "HES-CAPABILITY-UNRESOLVED",
      );

      for (const entry of fragmentCases) {
        expect(
          primary.some(
            (item) =>
              item.filename === entry.filename &&
              item.span !== undefined &&
              item.span.start >= entry.start &&
              item.span.end <= entry.end,
          ),
        ).toBe(true);
      }
    } finally {
      for (const entry of fragmentCases) {
        await writeFile(entry.filename, fragmentSource);
      }
    }
  },
  { timeout: 45_000 },
);

test("checked SVG imports preserve XML names, normalized attributes, and logical text records", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-svg-xml-"));

  roots.push(root);

  const filename = join(root, "app.ts");
  const browserModule = join(root, "icon.mjs");

  await writeFile(
    join(root, "icon.svg"),
    [
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      "<!--prolog-->",
      "<?tool data?>",
      '<svg:svg xmlns:svg="http://www.w3.org/2000/svg" viewBox="0 0 1 1">',
      "<svg:text>A&amp;B&#65;&#x1F600;\rC\r\nD<![CDATA[E\r\nF]]>G</svg:text>",
      '<svg:text id="literal">abcdef</svg:text>',
      '<svg:text id="split">ab<![CDATA[cd]]>ef</svg:text>',
      '<svg:text id="boundaries">ab<!-- split -->cd<?split data?>ef</svg:text>',
      '<svg:text id="nested">ab<svg:tspan>cd</svg:tspan>ef</svg:text>',
      '<svg:path d="M0 0" data-note=" \t A  &amp;&#x20;&#66;&#9; \r\n C  "/>',
      "</svg:svg>",
      "<!--epilog-->",
      "<?tool data?>",
    ].join(""),
  );

  await linkFrameworkPackages(root);

  const pipeline = new PluginPipeline();
  const prepared = await pipeline.prepareImports(
    new Map([[filename, 'import Icon from "./icon.svg" with { type: "svg" };']]),
    root,
  );

  expect(pipeline.diagnostics).toStrictEqual([]);

  expect(prepared.projections).toHaveLength(1);

  expect(prepared.projections[0]?.result.diagnostics ?? []).toStrictEqual([]);

  await writeFile(browserModule, prepared.projections[0]!.result.browser.code);

  const generated = (await import(pathToFileURL(browserModule).href)) as {
    default: Component<object>;
  };
  const window = new Window();
  let app: ReturnType<typeof mount> | undefined;

  try {
    app = mount(window.document.body as unknown as Element, generated.default, {});

    await app.settled();

    const text = window.document.getElementsByTagName("svg:text")[0];
    const path = window.document.getElementsByTagName("svg:path")[0];

    expect(text?.namespaceURI).toBe("http://www.w3.org/2000/svg");

    expect(text?.localName).toBe("text");

    expect(text?.textContent).toBe("A&BA😀\nC\nDE\nFG");

    expect(text?.childNodes).toHaveLength(1);

    expect(text?.firstChild?.textContent).toBe("A&BA😀\nC\nDE\nFG");

    for (const id of ["literal", "split"]) {
      const element = window.document.getElementById(id);

      expect(element?.childNodes).toHaveLength(1);

      expect(element?.firstChild?.nodeType).toBe(window.Node.TEXT_NODE);

      expect(element?.firstChild?.textContent).toBe("abcdef");

      expect(element?.firstChild?.textContent?.length).toBe(6);
    }

    const boundaries = window.document.getElementById("boundaries");
    const boundaryRecords = [...(boundaries?.childNodes ?? [])];

    expect(boundaryRecords.map((record) => record.nodeType)).toStrictEqual([
      window.Node.TEXT_NODE,
      window.Node.TEXT_NODE,
      window.Node.TEXT_NODE,
    ]);

    expect(boundaryRecords.map((record) => record.textContent)).toStrictEqual(["ab", "cd", "ef"]);

    const nested = window.document.getElementById("nested");
    const nestedRecords = [...(nested?.childNodes ?? [])];

    expect(nestedRecords.map((record) => record.nodeType)).toStrictEqual([
      window.Node.TEXT_NODE,
      window.Node.ELEMENT_NODE,
      window.Node.TEXT_NODE,
    ]);

    expect(nestedRecords[0]?.textContent).toBe("ab");

    expect((nestedRecords[1] as Element | undefined)?.localName).toBe("tspan");

    expect((nestedRecords[1] as Element | undefined)?.firstChild?.textContent).toBe("cd");

    expect(nestedRecords[2]?.textContent).toBe("ef");

    expect(path?.namespaceURI).toBe("http://www.w3.org/2000/svg");

    expect(path?.localName).toBe("path");

    expect(path?.getAttribute("data-note")).toBe("   A  & B\t   C  ");
  } finally {
    app?.dispose();

    await window.happyDOM.close();
  }
});

test("checked SVG imports report distinct XML and namespace errors", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-markup-svg-errors-"));

  roots.push(root);

  const filename = join(root, "app.ts");
  const cases = [
    {
      asset: "invalid-character-reference.svg",
      contents: '<svg xmlns="http://www.w3.org/2000/svg"><text>&#x0;</text></svg>',
      message: "Character reference to invalid character",
    },
    {
      asset: "undeclared-entity.svg",
      contents: '<svg xmlns="http://www.w3.org/2000/svg"><text>&missing;</text></svg>',
      message: "Entity 'missing' is not declared",
    },
    {
      asset: "undeclared-prefix.svg",
      contents: "<svg:svg><svg:text>text</svg:text></svg:svg>",
      message: "Namespace prefix is not declared",
    },
    {
      asset: "duplicate-expanded-attribute.svg",
      contents:
        '<svg xmlns="http://www.w3.org/2000/svg" xmlns:a="urn:duplicate" xmlns:b="urn:duplicate"><g a:value="first" b:value="second"/></svg>',
      message: "Attribute 'b:value' appears multiple times",
    },
    {
      asset: "overlong-xml-declaration.svg",
      contents: `<?xml version="1.0" ${" ".repeat(2_000)}standalone="yes"?><svg xmlns="http://www.w3.org/2000/svg"/>`,
      message: "Limit exceeded",
    },
    {
      asset: "invalid-xml-declaration-order.svg",
      contents: '<?xml encoding="UTF-8" version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>',
      message: "XML declaration is not well-formed",
    },
    {
      asset: "invalid-character-in-comment.svg",
      contents: '<svg xmlns="http://www.w3.org/2000/svg"><!--bad\u0001comment--></svg>',
      message: "Content contains an invalid character",
    },
    {
      asset: "invalid-comment.svg",
      contents: '<svg xmlns="http://www.w3.org/2000/svg"><!--bad -- comment--></svg>',
      message: "Comment contains invalid sequence '--'",
    },
    {
      asset: "reserved-xml-processing-instruction.svg",
      contents: '<?XML reserved?><svg xmlns="http://www.w3.org/2000/svg"/>',
      message: "Processing instruction target 'XML' is reserved",
    },
    {
      asset: "invalid-text-cdata-end.svg",
      contents: '<svg xmlns="http://www.w3.org/2000/svg"><text>bad]]>text</text></svg>',
      message: "Content contains invalid sequence ']]>'",
    },
    {
      asset: "reserved-xml-prefix.svg",
      contents: '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xml="urn:wrong"/>',
      message: "Namespace prefixes 'xml' and 'xmlns' are reserved",
    },
    {
      asset: "reserved-xml-namespace.svg",
      contents:
        '<svg xmlns="http://www.w3.org/2000/svg" xmlns:p="http://www.w3.org/XML/1998/namespace"/>',
      message: "XML and XMLNS namespaces are reserved",
    },
    {
      asset: "reserved-xmlns-namespace.svg",
      contents: '<svg xmlns="http://www.w3.org/2000/svg" xmlns:p="http://www.w3.org/2000/xmlns/"/>',
      message: "XML and XMLNS namespaces are reserved",
    },
    {
      asset: "prefix-undeclaring.svg",
      contents: '<svg xmlns="http://www.w3.org/2000/svg" xmlns:p="urn:outer"><g xmlns:p=""/></svg>',
      message: "Namespace prefix undeclaring is not supported",
    },
    {
      asset: "empty-document.svg",
      contents: "",
      message: "Unexpected end of file",
    },
    {
      asset: "unclosed-root.svg",
      contents: '<svg xmlns="http://www.w3.org/2000/svg">',
      message: "Unexpected end of file",
    },
    {
      asset: "text-after-root.svg",
      contents: '<svg xmlns="http://www.w3.org/2000/svg"/>trailing',
      message: "Content appears outside root element",
    },
    {
      asset: "anonymous-end-tag.svg",
      contents: '<svg xmlns="http://www.w3.org/2000/svg"></>',
      message: "End tag is not well-formed",
    },
    {
      asset: "malformed-qname.svg",
      contents:
        '<svg xmlns="http://www.w3.org/2000/svg" xmlns:p="urn:declared"><p:bad:name/></svg>',
      message: "QName is not well-formed",
    },
    {
      asset: "xmlns-element-prefix.svg",
      contents: '<svg xmlns="http://www.w3.org/2000/svg"><xmlns:g/></svg>',
      message: "Namespace prefixes 'xml' and 'xmlns' are reserved",
    },
    {
      asset: "unquoted-attribute.svg",
      contents: '<svg xmlns="http://www.w3.org/2000/svg"><g id=value/></svg>',
      message: "Start tag is not well-formed",
    },
    {
      asset: "literal-less-than-attribute.svg",
      contents: '<svg xmlns="http://www.w3.org/2000/svg"><g id="<"/></svg>',
      message: "Attribute value contains a literal '<'",
    },
    {
      asset: "duplicate-raw-attribute.svg",
      contents: '<svg xmlns="http://www.w3.org/2000/svg"><g id="first" id="second"/></svg>',
      message: "Attribute 'id' appears multiple times",
    },
    {
      asset: "missing-reference-semicolon.svg",
      contents: '<svg xmlns="http://www.w3.org/2000/svg"><text>&amp</text></svg>',
      message: "Entity reference is not well-formed",
    },
    {
      asset: "malformed-hex-reference.svg",
      contents: '<svg xmlns="http://www.w3.org/2000/svg"><text>&#x4G;</text></svg>',
      message: "Character reference to invalid character",
    },
    {
      asset: "malformed-doctype-token.svg",
      contents: '<!DOCTYPEx><svg xmlns="http://www.w3.org/2000/svg"/>',
      message: "Content appears outside root element",
    },
    {
      asset: "doctype-after-root.svg",
      contents: '<svg xmlns="http://www.w3.org/2000/svg"/><!DOCTYPE svg>',
      message: "DOCTYPE declaration is not well-formed",
    },
    {
      asset: "colon-processing-instruction.svg",
      contents: '<?p:tool data?><svg xmlns="http://www.w3.org/2000/svg"/>',
      message: "NCName contains colon ':'",
    },
    {
      asset: "colon-entity-reference.svg",
      contents: '<svg xmlns="http://www.w3.org/2000/svg"><text>&p:missing;</text></svg>',
      message: "NCName contains colon ':'",
    },
    {
      asset: "malformed-attribute-qname.svg",
      contents:
        '<svg xmlns="http://www.w3.org/2000/svg" xmlns:p="urn:declared"><g p:bad:name="value"/></svg>',
      message: "QName is not well-formed",
    },
  ] as const;

  for (const { asset, contents, message } of cases) {
    await writeFile(join(root, asset), contents);

    const prepared = await new PluginPipeline().prepareImports(
      new Map([[filename, `import Icon from "./${asset}" with { type: "svg" };`]]),
      root,
    );

    expect(prepared.projections).toHaveLength(1);

    expect(prepared.projections[0]?.result.diagnostics).toHaveLength(1);

    expect(prepared.projections[0]?.result.diagnostics?.[0]).toMatchObject({
      severity: "error",
      origin: { filename: join(root, asset) },
      message: `Invalid standalone SVG/XML: ${message}`,
    });
  }
});

test.each([
  { name: "URL strings", extended: false, rejected: "" },
  { name: "Blob and structured srcset", extended: true, rejected: "" },
  { name: "script Blob rejection", extended: false, rejected: "<Script src={blob} />" },
  { name: "caller children rejection", extended: false, rejected: '<Image children="blocked" />' },
  { name: "native iframe string rejection", extended: false, rejected: '<iframe src="/frame" />' },
  { name: "native iframe Blob rejection", extended: false, rejected: "<iframe src={blob} />" },
  { name: "native embed Blob rejection", extended: false, rejected: "<embed src={blob} />" },
  { name: "native object Blob rejection", extended: false, rejected: "<object data={blob} />" },
])(
  "imported HTML root source props: $name",
  async (entry) => {
    const root = await mkdtemp(join(tmpdir(), "hesperia-markup-source-props-"));

    roots.push(root);

    await cp(join(import.meta.dir, "fixtures/applications/imported-source-props"), root, {
      recursive: true,
    });

    await mkdir(join(root, "src"));

    await linkFrameworkPackages(root);

    const filename = join(root, "app.tsx");
    const authored = await readFile(filename, "utf8");
    const strings = authored
      .replaceAll("src={blob}", 'src="/image.png"')
      .replaceAll("poster={blob}", 'poster="/poster.png"')
      .replaceAll("srcset={sourceSet}", 'srcset="/image.png 480w, /large.png 960w"');
    const source = entry.extended ? authored : strings.replace("{/* rejected */}", entry.rejected);

    await writeFile(filename, source);

    const errors = (await checkProject(root)).filter((item) => item.severity === "error");

    if (entry.rejected === "") {
      expect(errors).toStrictEqual([]);
    } else {
      const start = source.indexOf(entry.rejected);

      const primary = errors.filter((item) => item.code !== "HES-CAPABILITY-UNRESOLVED");

      expect(primary.length).toBeGreaterThan(0);

      expect(
        primary.every(
          (item) =>
            item.span !== undefined &&
            item.span.start >= start &&
            item.span.end <= start + entry.rejected.length,
        ),
      ).toBe(true);

      if (
        entry.rejected.startsWith("<iframe") ||
        entry.rejected.startsWith("<embed") ||
        entry.rejected.startsWith("<object")
      )
        expect(primary.some((item) => item.code === "HES-EMBED")).toBe(true);
    }
  },
  { timeout: 30_000 },
);

test("MathML markup roots retain their namespace type through project checking", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-markup-mathml-"));

  roots.push(root);

  await mkdir(join(root, "src"));

  await writeFile(join(root, "hesperia.config.json"), '{"allowUnsafeHTML":true}');

  await writeFile(
    join(root, "root.html"),
    '<math xmlns="http://www.w3.org/1998/Math/MathML"><mi>x</mi></math>',
  );

  const filename = join(root, "app.tsx");
  const source = `import * as client from "hesperia/client";
import MathRoot from "./root.html" with { type: "html" };
export default function App() {
  const target = client.unsafeBind<MathMLElement>();
  return <html><head /><body><MathRoot bind={target} /></body></html>;
}`;

  await writeFile(filename, source);

  await linkFrameworkPackages(root);

  expect((await checkProject(root)).filter((item) => item.severity === "error")).toStrictEqual([]);
});

test("markup imports reject active content regardless of unsafe HTML permission", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-markup-assets-"));

  roots.push(root);

  const filename = join(root, "app.ts");
  const cases = [
    ["active.html", '<a href="data:text/plain,ordinary text">open</a>', "executable URL"],
    [
      "encoded-data-navigation.html",
      '<a href="&#x64;ata:text/plain,ordinary text">open</a>',
      "executable URL",
    ],
    ["handler.html", '<button ONCLICK="run()">go</button>', "inline event handlers"],
    [
      "unknown-handler.html",
      '<x-widget onfutureevent="run()"></x-widget>',
      "inline event handlers",
    ],
    ["doc.html", '<iframe src="about:blank"></iframe>', "embedded documents"],
    ["refresh.html", '<meta http-equiv="Refresh" content="0;url=/">', "refresh controls"],
    ["script.html", '<script type="importmap">{}</script>', "executable scripts"],
    [
      "prefixed-script.svg",
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:s="http://www.w3.org/2000/svg"><s:script>alert(1)</s:script></svg>',
      "executable scripts",
    ],
    [
      "invalid.svg",
      '<svg xmlns="http://www.w3.org/2000/svg"><g></svg>',
      "Invalid standalone SVG/XML",
    ],
    ["doctype.svg", '<!DOCTYPE svg><svg xmlns="http://www.w3.org/2000/svg"/>', "DOCTYPE"],
    [
      "animation.svg",
      '<svg xmlns="http://www.w3.org/2000/svg"><a href="#safe"><animate attributeName="href" values="#safe;javascript:alert(1)" dur=".01s" fill="freeze"/></a></svg>',
      "SMIL animation",
    ],
    [
      "prefixed-animation.svg",
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:a="http://www.w3.org/2000/svg"><a:animate attributeName="href" values="javascript:alert(1)" dur=".01s" fill="freeze"/></svg>',
      "SMIL animation",
    ],
    [
      "animation.html",
      '<svg xmlns="http://www.w3.org/2000/svg"><a href="#safe"><animate attributeName="href" values="#safe;javascript:alert(1)" dur=".01s" fill="freeze"/></a></svg>',
      "SMIL animation",
    ],
    [
      "xlink-javascript.svg",
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><a xlink:href="javascript:alert(1)"><text>go</text></a></svg>',
      "executable URL",
    ],
    [
      "inline-xlink.html",
      '<svg xmlns:xlink="http://www.w3.org/1999/xlink"><a xlink:href="data:text/plain,go"><text>go</text></a></svg>',
      "executable URL",
    ],
    ["active-srcset.html", '<img srcset="javascript:alert(1) 1x">', "executable URL"],
    [
      "escaped-css-url.svg",
      '<svg xmlns="http://www.w3.org/2000/svg"><rect style="fill:url(\'j\\61vascript:alert(1)\')"/></svg>',
      "executable CSS URL",
    ],
  ] as const;

  for (const allowUnsafeHTML of [false, true]) {
    for (const [asset, contents, expected] of cases) {
      await writeFile(join(root, asset), contents);

      const result = await new PluginPipeline([], { allowUnsafeHTML }).prepareImports(
        new Map([
          [
            filename,
            `import markup from "./${asset}" with { type: "${asset.endsWith(".svg") ? "svg" : "html"}" };`,
          ],
        ]),
        root,
      );

      expect(result.projections).toHaveLength(1);

      expect(result.projections[0]?.result.declaration.code).toContain("unknown");

      expect(result.projections[0]?.result.diagnostics?.[0]?.message).toContain(expected);

      if (asset.endsWith(".svg"))
        expect(result.projections[0]?.result.diagnostics?.[0]?.origin).toStrictEqual({
          filename: join(root, asset),
        });
      else
        expect(result.projections[0]?.result.diagnostics?.[0]?.origin).toMatchObject({
          filename,
          start: 0,
        });
    }
  }

  await writeFile(
    join(root, "safe.html"),
    '<script type="application/ld+json">{"ok":true}</script><img src="data:image/png;base64,AA==" srcset="/small.png 1x, /large.png 2x" style="background-image:url(#local)"><x-widget data-value="ok"></x-widget><svg><use href="#local"></use></svg>',
  );

  const pipeline = new PluginPipeline();
  const safe = await pipeline.prepareImports(
    new Map([[filename, 'import Markup from "./safe.html" with { type: "html" };']]),
    root,
  );

  expect(pipeline.diagnostics).toStrictEqual([]);

  expect(safe.projections[0]?.result.browser.code).toContain("x-widget");
});

test("an extracted SVG style leaves the source count incomplete only for that asset", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-svg-styles-"));

  roots.push(root);

  const styled = join(root, "styled.svg");
  const plain = join(root, "plain.svg");
  const icon = '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0 1 1"/></svg>';

  await writeFile(plain, icon);
  await writeFile(styled, icon.replace("<path", "<style>path { fill: red }</style><path"));

  const pipeline = new PluginPipeline();
  const imports = [
    'import Styled from "./styled.svg" with { type: "svg" };',
    'import Plain from "./plain.svg" with { type: "svg" };',
  ].join("\n");
  const prepared = await pipeline.prepareImports(new Map([[join(root, "app.tsx"), imports]]), root);
  const markup = (filename: string) =>
    prepared.projections.find((projection) => projection.filename === filename)?.markup;
  const extracted = markup(styled);

  expect(pipeline.diagnostics).toStrictEqual([]);
  expect(extracted?.styles.map((style) => style.css)).toStrictEqual(["path { fill: red }"]);
  expect(extracted?.svgFacts?.roots[0]?.branches[0]).toMatchObject({
    knownElementSites: 2,
    sourceExtent: { complete: false, unknowns: [{ reason: "omitted-markup" }] },
    pathSites: [{ status: "complete", segmentCount: 1 }],
    runtimeExtent: { status: "unknown" },
  });
  expect(markup(plain)?.svgFacts?.roots[0]?.branches[0]).toMatchObject({
    knownElementSites: 2,
    sourceExtent: { complete: true, unknowns: [] },
    pathSites: [{ status: "complete", segmentCount: 1 }],
  });
});

test("SVG DOCTYPE rejection happens before any external entity request", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-markup-entity-"));

  roots.push(root);

  const filename = join(root, "app.ts");
  let requests = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,

    fetch() {
      requests++;
      return new Response("unexpected external entity");
    },
  });

  try {
    await writeFile(
      join(root, "external.svg"),
      `<!DOCTYPE svg [<!ENTITY xxe SYSTEM "${server.url.href}entity">]><svg xmlns="http://www.w3.org/2000/svg">&xxe;</svg>`,
    );

    for (const allowUnsafeHTML of [false, true]) {
      const pipeline = new PluginPipeline([], { allowUnsafeHTML });
      const prepared = await pipeline.prepareImports(
        new Map([[filename, 'import Icon from "./external.svg" with { type: "svg" };']]),
        root,
      );

      expect(prepared.projections[0]?.result.diagnostics?.[0]?.message).toContain("DOCTYPE");

      expect(requests).toBe(0);
    }
  } finally {
    await server.stop(true);
  }
});

test("an extensionless file and an unfamiliar extension default to strings", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-assets-"));

  roots.push(root);

  const filename = join(root, "app.ts");

  await writeFile(join(root, "notes"), "plain notes");

  await writeFile(join(root, "shape.mystery"), "unknown format");

  const prepared = await new PluginPipeline().prepareImports(
    new Map([[filename, 'import notes from "./notes"; import shape from "./shape.mystery";']]),
    root,
  );

  expect(prepared.projections.map((item) => item.result.declaration.code)).toStrictEqual([
    "declare const value: string; export default value;",
    "declare const value: string; export default value;",
  ]);

  expect(prepared.projections[0]?.result.browser.code).toContain("plain notes");

  expect(prepared.projections[1]?.result.browser.code).toContain("unknown format");
});

test("parsed JSON keeps an own __proto__ key in the browser value", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-assets-"));

  roots.push(root);

  const filename = join(root, "app.ts");

  await writeFile(join(root, "special.json"), '{"__proto__":{"x":1}}');

  const prepared = await new PluginPipeline().prepareImports(
    new Map([[filename, 'import value from "./special.json" with { type: "json" };']]),
    root,
  );
  const code = prepared.projections[0]!.result.browser.code;
  const browserModule = join(root, "special.mjs");

  await writeFile(browserModule, code);

  const value = (await import(pathToFileURL(browserModule).href)).default;

  expect(Object.hasOwn(value, "__proto__")).toBe(true);

  expect(value.__proto__).toStrictEqual({ x: 1 });

  expect(Object.getPrototypeOf(value)).toBe(Object.prototype);
});

test(
  "built-in asset views check without config and bundle in development and browser/static production",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "hesperia-assets-"));

    roots.push(root);

    await linkFrameworkPackages(root);

    await mkdir(join(root, "src"));

    await writeFile(join(root, "label.txt"), "hello from file");

    await writeFile(join(root, "data.json"), '{"count":4}');

    await writeFile(join(root, "photo.png"), new Uint8Array([0, 1, 2, 255]));

    const developmentSource = `import label from "./label.txt";
import data from "./data.json" with { type: "json" };
import photo from "./photo.png" with { type: "image" };
export default function App() { const count: number = data.count;
  return <html><head></head><body>{label}{count}{photo.type}<button on:click={() => {
    void import("./data.json", { with: { type: "json" } }).then(result => console.log(result.default.count));
  }}>Load</button></body></html>; }`;

    await writeFile(join(root, "app.tsx"), developmentSource);

    expect((await checkProject(root)).filter((item) => item.severity === "error")).toStrictEqual(
      [],
    );

    const developmentBuild = await prepareBuild(root, true);
    const assertAssetViews = async (build: PreparedBuild) => {
      const js = (
        await Promise.all(
          [...build.files].filter(([path]) => path.endsWith(".js")).map(([, blob]) => blob.text()),
        )
      ).join("\n");

      expect(js).toContain("hello from file");

      expect(js).toContain("image/png");

      expect(js).not.toContain("with { type:");

      expect(build.sources).toContain(join(root, "photo.png"));
    };

    await assertAssetViews(developmentBuild);

    const productionSource = `import label from "./label.txt";
import data from "./data.json" with { type: "json" };
import photo from "./photo.png" with { type: "image" };
export default function App(props: { children: () => unknown }) { const count: number = data.count;
  return <html><head></head><body>{label}{count}{photo.type}<button on:click={() => {
    void import("./data.json", { with: { type: "json" } }).then(result => console.log(result.default.count));
  }}>Load</button>{props.children()}</body></html>; }`;

    await writeFile(join(root, "app.tsx"), productionSource);

    expect((await checkProject(root)).filter((item) => item.severity === "error")).toStrictEqual(
      [],
    );

    await writeBrowserStaticProject(root);

    const productionBuild = await prepareBuild(root);

    await assertAssetViews(productionBuild);
  },
  { timeout: 45_000 },
);

test(
  "project worker carries SVG facts for the current checked module and imported asset",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "hesperia-svg-facts-worker-"));

    roots.push(root);

    await writeBrowserStaticProject(root);
    await linkFrameworkPackages(root);

    const filename = join(root, "src", "routes", "+page.tsx");
    const appFilename = join(root, "app.tsx");
    const asset = join(root, "icon.svg");
    const source = `import { state } from "hesperia/client";

export default function Page() {
  const drawing = state("M0 0 L4 4");

  return (
    <svg viewBox="0 0 4 4">
      <path d="M0 0 4 0 4 4 Z" />
      <path d={drawing()} />
      <path d="M0 0 L4 4 L3" />
      <image href="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=" width="1" height="1" />
    </svg>
  );
}
`;
    const appSource = `import Icon from "./icon.svg" with { type: "svg" };
import type { Component, Rendered } from "hesperia";

export default function App(props: Component.Props<{ children: Rendered }>) {
  return (
    <html>
      <head>
        <title>SVG source facts</title>
      </head>
      <body>
        {props.children()}
        <Icon />
      </body>
    </html>
  );
}
`;
    const sources = new Map([
      [filename, source],
      [appFilename, appSource],
    ]);
    const firstAsset = '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0 1 1" /></svg>';
    const nextAsset = '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0 2 2" /></svg>';
    const digest = (value: string) => `sha256-${createHash("sha256").update(value).digest("hex")}`;

    await writeFile(filename, source);
    await writeFile(appFilename, appSource);
    await writeFile(asset, firstAsset);

    const first = await editorInProjectProcess(root, sources, AbortSignal.timeout(60_000));
    const { svgFacts, ...legacy } = first;
    const prepared = hydratePluginEditor(first);
    const compilerInput = first.modules.find((module) => module.filename === filename)?.source;
    const moduleFacts = first.svgFacts?.find(
      (record) => record.sourceKind === "compiler-module" && record.filename === filename,
    );
    const importedFacts = first.svgFacts?.find(
      (record) => record.sourceKind === "imported-svg" && record.filename === asset,
    );

    expect(first.diagnostics.filter((diagnostic) => diagnostic.severity === "error")).toStrictEqual(
      [],
    );
    expect(prepared.svgFacts).toStrictEqual(svgFacts);
    expect(hydratePluginEditor(legacy).svgFacts).toBeUndefined();
    expect(compilerInput).toBe(source);
    expect(moduleFacts?.sourceDigest).toBe(digest(source));
    expect(moduleFacts?.spanCoordinateSpace).toBe("compiler-input");
    expect(moduleFacts?.facts).toMatchObject({
      availability: "available",
      roots: [
        {
          span: { start: 129, end: 417 },
          branches: [
            {
              knownElementSites: 5,
              runtimeExtent: { status: "unknown" },
              pathSites: [
                {
                  status: "complete",
                  segmentCount: 2,
                  elementSpan: { start: 159, end: 186 },
                  attributeSpan: { start: 165, end: 183 },
                },
                {
                  status: "unknown",
                  unknownReason: "dynamic-path-data",
                  elementSpan: { start: 193, end: 215 },
                  attributeSpan: { start: 199, end: 212 },
                },
                {
                  status: "unknown",
                  unknownReason: "malformed-literal-path",
                  elementSpan: { start: 222, end: 247 },
                  attributeSpan: { start: 228, end: 244 },
                },
              ],
              imageSites: [
                {
                  status: "inline-data",
                  payloadOctets: 68,
                  elementSpan: { start: 254, end: 406 },
                  attributeSpan: { start: 261, end: 382 },
                },
              ],
            },
          ],
        },
      ],
    });
    expect(moduleFacts?.facts.roots[0]?.branches[0]?.pathSites[1]?.segmentCount).toBeUndefined();
    expect(moduleFacts?.facts.roots[0]?.branches[0]?.pathSites[2]?.segmentCount).toBeUndefined();
    expect(importedFacts?.facts.availability).toBe("available");
    expect(importedFacts?.sourceDigest).toBe(digest(firstAsset));
    expect(importedFacts?.spanCoordinateSpace).toBe("unavailable");
    expect(importedFacts?.facts.roots[0]?.branches[0]?.pathSites[0]?.segmentCount).toBe(1);

    await writeFile(asset, nextAsset);

    const next = await editorInProjectProcess(root, sources, AbortSignal.timeout(60_000));
    const nextImported = next.svgFacts?.find(
      (record) => record.sourceKind === "imported-svg" && record.filename === asset,
    );

    expect(hydratePluginEditor(next).svgFacts).toStrictEqual(next.svgFacts);
    expect(nextImported?.sourceDigest).toBe(digest(nextAsset));
    expect(nextImported?.sourceDigest).not.toBe(importedFacts?.sourceDigest);

    const overlayAsset = `<svg xmlns="http://www.w3.org/2000/svg">
  <path d="M0 0 L2 0 L2 2 L0 2 Z" />
  <image href="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=" width="1" height="1" />
</svg>`;
    const overlaySources = new Map(sources).set(asset, overlayAsset);
    const overlay = await editorInProjectProcess(root, overlaySources, AbortSignal.timeout(60_000));
    const overlayRecords = hydratePluginEditor(overlay).svgFacts?.filter(
      (record) => record.filename === asset,
    );
    const overlayRoot = overlayRecords?.[0]?.facts.roots[0];
    const overlayBranch = overlayRoot?.branches[0];

    expect(
      overlay.diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
    ).toStrictEqual([]);
    expect(overlayRecords).toHaveLength(1);
    expect(overlayRecords?.[0]).toMatchObject({
      sourceKind: "imported-svg",
      sourceDigest: digest(overlayAsset),
      spanCoordinateSpace: "unavailable",
      facts: { availability: "available" },
    });
    expect(overlayBranch).toMatchObject({
      knownElementSites: 3,
      pathSites: [{ status: "complete", segmentCount: 3 }],
      imageSites: [{ status: "inline-data", payloadOctets: 68 }],
    });
    expect(overlayRoot?.span).toBeUndefined();
    expect(overlayBranch?.pathSites[0]?.elementSpan).toBeUndefined();
    expect(overlayBranch?.pathSites[0]?.attributeSpan).toBeUndefined();
    expect(overlayBranch?.imageSites[0]?.elementSpan).toBeUndefined();
    expect(overlayBranch?.imageSites[0]?.attributeSpan).toBeUndefined();
    expect(await readFile(asset, "utf8")).toBe(nextAsset);
  },
  { timeout: 120_000 },
);

test(
  "the source atlas reports two authored charts and one shared SVG across both import sites",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "hesperia-svg-source-atlas-"));

    roots.push(root);
    await cp(join(import.meta.dir, "fixtures/applications/source-atlas"), root, {
      recursive: true,
    });
    await linkFrameworkPackages(root);

    const app = join(root, "app.tsx");
    const page = join(root, "src", "routes", "+page.tsx");
    const route = join(root, "src", "routes", "+route.ts");
    const asset = join(root, "packages.svg");
    const sources = new Map([
      [app, await readFile(app, "utf8")],
      [page, await readFile(page, "utf8")],
      [route, await readFile(route, "utf8")],
    ]);
    const authored = sources.get(page)!;
    const digest = (value: string) => `sha256-${createHash("sha256").update(value).digest("hex")}`;

    expect((await checkProject(root)).filter((item) => item.severity === "error")).toStrictEqual(
      [],
    );
    const build = await prepareBuild(root, true);

    expect(build.diagnostics.filter((item) => item.severity === "error")).toStrictEqual([]);
    expect(build.sources).toContain(asset);
    expect([...build.files].some(([name, file]) => name.endsWith(".js") && file.size > 0)).toBe(
      true,
    );

    const wire = await editorInProjectProcess(root, sources, AbortSignal.timeout(60_000));
    const prepared = hydratePluginEditor(wire);

    expect(prepared.diagnostics.filter((item) => item.severity === "error")).toStrictEqual([]);
    expect(new Set(wire.declarationOrigins.map(([, origin]) => origin.filename))).toEqual(
      new Set([app, page]),
    );
    const imported = prepared.svgFacts?.filter((entry) => entry.sourceKind === "imported-svg");

    expect(imported).toHaveLength(1);
    expect(imported?.[0]).toMatchObject({
      filename: asset,
      sourceDigest: digest(await readFile(asset, "utf8")),
      spanCoordinateSpace: "unavailable",
      facts: { availability: "available" },
    });
    const map = imported?.[0]?.facts.roots;

    // One SVG and title, three elements per package, then a block and title per file.
    expect(map).toHaveLength(1);
    expect(map?.[0]?.span).toBeUndefined();
    expect(map?.[0]?.branches).toMatchObject([
      {
        knownElementSites: 2 + 12 * 3 + 176 * 2,
        pathSites: [],
        imageSites: [],
        runtimeExtent: { status: "unknown" },
      },
    ]);

    const module = prepared.svgFacts?.find((entry) => entry.filename === page);
    const input = prepared.modules.find((entry) => entry.filename === page)?.source;

    if (!input || !module) throw new Error("Missing source atlas compiler input");

    expect(input).not.toBe(authored);
    expect(module.sourceKind).toBe("compiler-module");
    expect(module.sourceDigest).toBe(digest(input));
    expect(module.spanCoordinateSpace).toBe("compiler-input");
    expect(module.facts.roots).toHaveLength(2);
    const [plot, heatmap] = module.facts.roots;
    const paths = plot?.branches[0]?.pathSites;
    const images = heatmap?.branches[0]?.imageSites;

    expect(plot?.branches).toHaveLength(1);
    expect(heatmap?.branches).toHaveLength(1);
    expect(paths).toMatchObject([
      { status: "complete", segmentCount: 1_338 },
      { status: "unknown", unknownReason: "dynamic-path-data" },
    ]);
    expect(paths?.[1]).not.toHaveProperty("segmentCount");
    expect(images).toMatchObject([{ status: "inline-data", payloadOctets: 2_983 }]);

    for (const site of [paths?.[0], paths?.[1], images?.[0]]) {
      const span = site?.attributeSpan;

      if (!span) throw new Error("A source atlas attribute lost its location");
      const start = prepared.authoredOffset(page, span.start);
      const end = prepared.authoredOffset(page, span.end);

      expect(end).toBeGreaterThan(start);
      expect(authored.slice(start, end)).toBe(input.slice(span.start, span.end));
    }
  },
  { timeout: 120_000 },
);
