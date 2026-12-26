import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { compareNativeMarkupEvidence } from "hesperia/runtime";
import { checkedNativeMarkupJoinForEmission } from "../../packages/compiler/src/compatible-plan.ts";
import { checkProjectModules, openCheckingProject } from "../../packages/compiler/src/checking.ts";
import {
  compile,
  emitTerminalCliSession,
  openTerminalCliProject,
} from "../../packages/compiler/src/index.ts";
import { emitCheckingSession } from "../../packages/compiler/src/project-compilation.ts";
import {
  issuedNativeMarkupContextEvidence,
  issuedProjectTypingEvidence,
  readBrowserCompilationResolution,
  registerMappedProjectCompilation,
  requestTypingEvidenceCapture,
} from "../../packages/compiler/src/typing-inputs.ts";
import { normalizeFilename } from "../../packages/compiler/src/utils.ts";
import { ModuleResolver } from "../../packages/compiler/src/module-resolution.ts";

const nativeContextRoot = resolve(import.meta.dir, "../..");
const creatorPackageRoot = resolve(nativeContextRoot, "packages/create-hesperia");
const nativeContextPageFilename = "native-context-page.tsx";
const nativeContextSupportFilename = "native-context-support.tsx";
const nativeContextCompatibleByModule = new Map([
  [nativeContextPageFilename, { identity: "native-context-page", revision: "candidate-1" }],
]);
const nativeContextPageSource = `import { type Component } from "hesperia";
export function Page(_props: Component.Props<{ label: string }>) {
  return null;
}`;

async function emitNativeContextCohort(
  supportSource: string,
  captureEvidence = true,
  pageSource = nativeContextPageSource,
): Promise<ReturnType<typeof emitCheckingSession>> {
  const modules = [
    { filename: nativeContextPageFilename, source: pageSource },
    { filename: nativeContextSupportFilename, source: supportSource },
  ];
  const checkingOptions = captureEvidence
    ? requestTypingEvidenceCapture({ root: nativeContextRoot })
    : { root: nativeContextRoot };
  const session = await openCheckingProject(modules, checkingOptions);

  try {
    return emitCheckingSession(session, { compatibleByModule: nativeContextCompatibleByModule });
  } finally {
    await session.dispose();
  }
}

function expectNativeContextOutputs(compilation: ReturnType<typeof emitCheckingSession>): void {
  expect(compilation.checking.diagnostics).toStrictEqual([]);
  expect([...compilation.modules.keys()]).toStrictEqual([
    nativeContextPageFilename,
    nativeContextSupportFilename,
  ]);

  const page = compilation.modules.get(nativeContextPageFilename);
  const support = compilation.modules.get(nativeContextSupportFilename);

  expect(page?.code.length).toBeGreaterThan(0);
  expect(page?.compatible?.components).toHaveLength(1);
  expect(support?.code.length).toBeGreaterThan(0);
  expect(support?.compatible).toBeUndefined();
}

test("seals zero-site native context across an omitted-compatible support module", async () => {
  const compilation = await emitNativeContextCohort("export const supportValue = 1;");

  expectNativeContextOutputs(compilation);

  const evidence = issuedProjectTypingEvidence(compilation);

  expect(evidence).toBeDefined();

  if (!evidence) throw new Error("The requested checking/emission cohort was not sealed");

  expect(evidence.unavailableTypeLocations).not.toContain("native-markup-context");

  const contexts = issuedNativeMarkupContextEvidence(compilation);

  expect(contexts?.map(({ filename, kind }) => [filename, kind])).toStrictEqual([
    [nativeContextPageFilename, "compatible"],
    [nativeContextSupportFilename, "absent"],
  ]);
});

test("joins static table lowering to its authored checked native sites", async () => {
  const pageSource = [
    'import { type Component } from "hesperia";',
    "export function Page(_props: Component.Props<{ label: string }>) {",
    "  return <table><tr><td>first</td><td>second</td></tr></table>;",
    "}",
  ].join("\n");
  const compilation = await emitNativeContextCohort(
    "export const supportValue = 1;",
    true,
    pageSource,
  );

  expectNativeContextOutputs(compilation);

  const components =
    compilation.modules.get(nativeContextPageFilename)?.compatible?.facts.components;

  expect(components).toHaveLength(1);

  const nativeMarkup = components?.[0]?.nativeMarkup;

  expect(nativeMarkup?.kind).toBe("sites");

  if (!nativeMarkup || nativeMarkup.kind !== "sites")
    throw new Error("The table component has no complete checked native-markup evidence");

  expect(nativeMarkup.entries).toHaveLength(4);
  expect(new Set(nativeMarkup.entries.map(({ operation }) => operation)).size).toBe(4);

  const capture = issuedNativeMarkupContextEvidence(compilation)?.find(
    (item) => item.filename === nativeContextPageFilename,
  );

  if (capture?.kind !== "compatible") throw new Error("Missing checked table context");

  const cells = capture.context.rows.filter((row) => row.projection.tag === "td");

  expect(cells).toHaveLength(2);
  expect(
    cells
      .map(({ projection }) => projection.authoredElementSpan.start)
      .sort((left, right) => left - right),
  ).toStrictEqual([pageSource.indexOf("<td>first"), pageSource.indexOf("<td>second")]);
  expect(cells[0]!.propsType).toStrictEqual(cells[1]!.propsType);
  expect(capture.context.rows.map((row) => row.contextualQuery?.projectionIndex)).toStrictEqual([
    0, 1, 2, 3,
  ]);

  const firstUnknown = capture.context.rows.find((row) => row.propsType.kind === "unproved");
  const typing = issuedProjectTypingEvidence(compilation);

  if (!typing) throw new Error("Missing table typing evidence");

  const query = cells[0]!.contextualQuery;
  const otherQuery = cells[1]!.contextualQuery;

  if (!query || !otherQuery) throw new Error("Missing checked table cell queries");

  expect(query.projectionIndex).not.toBe(otherQuery.projectionIndex);
  expect(query.helper).toBe(otherQuery.helper);

  const { helper } = query;
  const helperFilename = normalizeFilename(resolve(nativeContextRoot, ".hesperia", "jsx.d.ts"));
  const declarations = typing.environment.sourceFiles.filter(
    (file) => normalizeFilename(file.filename) === helperFilename,
  );

  expect(declarations).toHaveLength(1);
  expect(helper.filename).toBe(helperFilename);
  expect(helper.sourceDigest).toBe(declarations[0]!.digest);

  const { source } = declarations[0]!;
  const { declarationSpan, propsParameterSpan } = helper;

  expect(source.slice(declarationSpan.start, declarationSpan.end)).toStartWith(
    "function __hesperia_element<",
  );
  expect(source.slice(propsParameterSpan.start, propsParameterSpan.end)).toStartWith(
    "props: HesperiaNativeAttributes<",
  );

  for (const cell of cells) {
    const projection =
      capture.context.viewCapture.projections[cell.contextualQuery!.projectionIndex];

    expect(projection).toBe(cell.projection);
    expect(
      capture.context.view.source.slice(
        cell.projection.generatedCallSpan.start,
        cell.projection.generatedCallSpan.end,
      ),
    ).toStartWith('__hesperia_element<"td"');
  }

  expect(Reflect.set(query, "projectionIndex", otherQuery.projectionIndex)).toBe(false);
  expect(issuedNativeMarkupContextEvidence(compilation)?.includes(capture)).toBe(true);
  expect(typing.unavailableTypeLocations.includes("native-markup-context")).toBe(
    firstUnknown !== undefined,
  );
  expect(compareNativeMarkupEvidence(nativeMarkup, nativeMarkup).kind).toBe(
    firstUnknown ? "unproved" : "same",
  );

  const mapped = {
    ...compilation,
    checking: {
      ...compilation.checking,
      modules: compilation.checking.modules.map((module) => ({
        ...module,
        diagnostics: [...module.diagnostics],
      })),
    },
    modules: new Map(
      [...compilation.modules].map(
        ([filename, result]) =>
          [filename, { ...result, diagnostics: [...result.diagnostics] }] as const,
      ),
    ),
  };

  expect(registerMappedProjectCompilation(compilation, mapped)).toBe(true);

  const mappedPage = issuedNativeMarkupContextEvidence(mapped)?.find(
    (item) => item.filename === nativeContextPageFilename,
  );

  expect(mappedPage?.context).toBe(capture.context);
  expect(mappedPage?.result === mapped.modules.get(nativeContextPageFilename)).toBe(true);

  const [original, other] = nativeMarkup.entries;

  if (!original || !other) throw new Error("Missing distinct table operations");

  expect(Reflect.set(original, "operation", other.operation)).toBe(true);
  expect(issuedNativeMarkupContextEvidence(compilation)).toBeUndefined();
  expect(issuedNativeMarkupContextEvidence(mapped)).toBeUndefined();
});

test("refuses native markup evidence when an ambient overload augments the checked helper", async () => {
  const pageSource = nativeContextPageSource.replace("return null;", "return <main />;");
  const session = await openCheckingProject(
    [
      { filename: nativeContextPageFilename, source: pageSource },
      { filename: nativeContextSupportFilename, source: "export const supportValue = 1;" },
    ],
    requestTypingEvidenceCapture({
      root: nativeContextRoot,
      additionalFiles: [
        {
          filename: resolve(nativeContextRoot, "ambient-helper.d.ts"),
          source: "export {};\ndeclare global { function __hesperia_element(): never; }\n",
        },
      ],
    }),
  );

  try {
    const compilation = emitCheckingSession(session, {
      compatibleByModule: nativeContextCompatibleByModule,
    });

    expectNativeContextOutputs(compilation);

    const markup =
      compilation.modules.get(nativeContextPageFilename)?.compatible?.facts.components[0]
        ?.nativeMarkup;

    if (markup?.kind !== "sites") throw new Error("Missing rendered markup site");

    expect(markup.entries.map((site) => site.valueType)).toStrictEqual([
      { kind: "unproved", reason: "unsupported-anchor" },
    ]);
    expect(issuedProjectTypingEvidence(compilation)?.unavailableTypeLocations).toContain(
      "native-markup-context",
    );
    expect(issuedNativeMarkupContextEvidence(compilation)).toBeUndefined();
  } finally {
    await session.dispose();
  }
});

test("joins authored JSX ranges across erased types, repeated tags and events", async () => {
  const pageSource = [
    'import { type Component } from "hesperia";',
    'import * as client from "hesperia/client";',
    "export function Page(_props: Component.Props<{ label: string }>) {",
    "  const count = client.state(0);",
    "  const input = client.unsafeBind<HTMLInputElement>();",
    '  return <main><span id="first">one</span><span id="second">two</span><input bind={input} /><button id="count" on:click={() => count.update(value => value + 1)}>{count()}</button></main>;',
    "}",
  ].join("\r\n");
  const session = await openCheckingProject(
    [
      { filename: nativeContextPageFilename, source: pageSource },
      { filename: nativeContextSupportFilename, source: "export const supportValue = 1;" },
    ],
    requestTypingEvidenceCapture({ root: nativeContextRoot }),
  );

  try {
    const compilation = emitCheckingSession(session, {
      compatibleByModule: nativeContextCompatibleByModule,
    });

    expectNativeContextOutputs(compilation);

    const nativeMarkup =
      compilation.modules.get(nativeContextPageFilename)?.compatible?.facts.components[0]
        ?.nativeMarkup;

    expect(nativeMarkup?.kind).toBe("sites");

    if (nativeMarkup?.kind !== "sites") throw new Error("Missing checked markup sites");

    expect(nativeMarkup.entries).toHaveLength(5);
    expect(new Set(nativeMarkup.entries.map(({ operation }) => operation)).size).toBe(5);

    const result = compilation.modules.get(nativeContextPageFilename);

    if (!result?.renderPlan) throw new Error("Missing markup render plan");

    const join = checkedNativeMarkupJoinForEmission(result.ir, result.renderPlan);

    if (!join) throw new Error("Missing checked markup join");

    expect(join.rows.filter((row) => row.joined)).toHaveLength(5);
    expect(checkedNativeMarkupJoinForEmission(result.ir, { ...result.renderPlan })).toBeUndefined();
    expect(checkedNativeMarkupJoinForEmission({ ...result.ir }, result.renderPlan)).toBeUndefined();

    const source = ({ start, end }: { start: number; end: number }) => pageSource.slice(start, end);
    const rows = join.context.rows.map(({ projection }) => projection);

    expect(rows.map((row) => source(row.authoredElementSpan))).toStrictEqual([
      '<span id="first">one</span>',
      '<span id="second">two</span>',
      "<input bind={input} />",
      '<button id="count" on:click={() => count.update(value => value + 1)}>{count()}</button>',
      pageSource.slice(pageSource.indexOf("<main>"), pageSource.indexOf("</main>") + 7),
    ]);
    expect(
      rows.flatMap((row) => row.properties.map((property) => source(property.authoredSpan))),
    ).toStrictEqual([
      'id="first"',
      'id="second"',
      "bind={input}",
      'id="count"',
      "on:click={() => count.update(value => value + 1)}",
    ]);

    const capture = issuedNativeMarkupContextEvidence(compilation)?.find(
      (item) => item.filename === nativeContextPageFilename,
    );

    if (capture?.kind !== "compatible") throw new Error("Missing checked markup context");

    expect(capture.context).toBe(join.context);

    for (const row of join.rows) {
      const site = nativeMarkup.entries.find(
        (entry) => entry.operation === row.element?.occurrence,
      );

      expect(site?.valueType).toMatchObject(
        row.row.propsType.kind === "unproved"
          ? { kind: "unproved", reason: row.row.propsType.reason }
          : { kind: "structural", digest: row.row.propsType.digest },
      );
    }
  } finally {
    await session.dispose();
  }
});

test("does not issue native context without the requested checking capture", async () => {
  const compilation = await emitNativeContextCohort("export const supportValue = 1;", false);

  expectNativeContextOutputs(compilation);
  expect(issuedProjectTypingEvidence(compilation)).toBeUndefined();
  expect(issuedNativeMarkupContextEvidence(compilation)).toBeUndefined();
});

test("retains the actual browser resolver in per-module typing evidence", async () => {
  const entryFilename = resolve(nativeContextRoot, "app.config.ts");
  const supportFilename = resolve(nativeContextRoot, "native-resolver-support.ts");
  const entrySource =
    'import { supportValue } from "./native-resolver-support"; export const entryValue = supportValue;';
  const supportSource = "export const supportValue = 1;";
  const sources = new Map([
    [entryFilename, entrySource],
    [supportFilename, supportSource],
  ]);
  const resolver = new ModuleResolver(nativeContextRoot, sources, "production");
  const session = await openCheckingProject(
    [...sources].map(([filename, source]) => ({ filename, source })),
    requestTypingEvidenceCapture({
      root: nativeContextRoot,
      browserTarget: true,
      resolution: resolver,
    }),
  );

  try {
    expect(session.result.diagnostics).toStrictEqual([]);

    const compilation = emitCheckingSession(session, { browserTarget: true });

    expect(compilation.checking.diagnostics).toStrictEqual([]);

    const resolution = readBrowserCompilationResolution(compilation, resolver);

    expect(resolution).toBeDefined();

    if (!resolution)
      throw new Error("The browser compilation did not retain its checking-session resolver");

    const supportEdges = resolution.edges.filter(
      (edge) => edge.from === entryFilename && edge.resolvedFilename === supportFilename,
    );

    expect(supportEdges).toHaveLength(1);

    expect(supportEdges[0]?.outcome).toBe("resolved");
  } finally {
    await session.dispose();
  }
});

test("does not treat a site-bearing non-compatible support component as absent", async () => {
  const compilation = await emitNativeContextCohort(`export function Support() {
  return <span>Support</span>;
}`);

  expectNativeContextOutputs(compilation);

  const evidence = issuedProjectTypingEvidence(compilation);

  expect(evidence).toBeDefined();

  if (!evidence) throw new Error("The requested checking/emission cohort was not sealed");

  expect(evidence.unavailableTypeLocations).toContain("native-markup-context");
  expect(issuedNativeMarkupContextEvidence(compilation)).toBeUndefined();
});

test("native bindings reject a mismatched target and accept the declared native type", async () => {
  const source = `import * as client from "hesperia/client";
export function App() {
  const input = client.bind<HTMLInputElement>();
  const textarea = client.bind<HTMLTextAreaElement>();
  const good = <input bind={input} />;
  const bad = <input bind={textarea} />;
  return good;
}`;
  const result = await checkProjectModules([{ filename: "native-bindings.tsx", source }]);

  expect(result.diagnostics).toHaveLength(1);

  expect(result.diagnostics[0]?.code).toBe("TS2322");

  expect(result.diagnostics[0]?.message).toContain("HTMLInputElement");

  expect(result.diagnostics[0]?.span?.start).toBe(source.lastIndexOf("bind="));
});

test("native textContent accepts strings and null while rejecting a number", async () => {
  const source = `export function App() {
  return <main><div textContent="text" /><div textContent={null} /><div textContent={17} /></main>;
}`;
  const result = await checkProjectModules([{ filename: "native-text-content.tsx", source }]);

  expect(result.diagnostics).toHaveLength(1);

  expect(result.diagnostics[0]).toMatchObject({ code: "TS2322", severity: "error" });
  expect(result.diagnostics[0]?.message).toContain("number");
  expect(result.diagnostics[0]?.span?.start).toBe(source.lastIndexOf("textContent="));
});

test(
  "the private creator profile checks native terminal bindings, events and keyed components",
  async () => {
    const filename = "creator-terminal.tsx";
    const source = `import { client, type Component } from "hesperia";
import type { Binding } from "hesperia/client";
import type { InputRenderable, SelectRenderable } from "@opentui/core";
const cleanupEvents: string[] = [];
const Row: Component<{ label: string }> = (props) => {
  return <text>{props.label()}{[" / ", ["row"]]}</text>;
};
export function App() {
  const selected = client.state(0);
  const input = client.bind<InputRenderable>();
  const chooser: Binding<SelectRenderable> = client.bind<SelectRenderable>();
  const document = { title: "Creator" };
  client.effect(() => { input().focus(); chooser().focus(); });
  client.cleanup(() => cleanupEvents.push("cleanup"));
  return <box width="100%" height={8} gap={undefined} flexDirection="column"
    on:keydown={(event) => { if (event.name === "return") selected.set(1); }}>
    <text>{document.title}</text>
    <input bind={input} value="Hesperia" maxLength={40} placeholder={undefined}
      on:keydown={(event) => { if (event.name === "tab") { event.preventDefault(); chooser().focus(); } }}
      on:input={(value) => { value.toUpperCase(); }} />
    <select bind={chooser} height={4}
      options={[{ key: "elysia", label: "Elysia", description: undefined }, { key: "none", label: "No host" }]}
      selectedIndex={selected()}
      on:keydown={(event) => { if (event.name === "space" && !event.ctrl) event.preventDefault(); }}
      on:selectionChanged={(event) => { if (event.key !== null) selected.set(event.index); }}
      on:itemSelected={(event) => { if (event.key.toUpperCase() === "ELYSIA") selected.set(event.index); }} />
    {["first", "second"].map((label) => <Row key={label} label={label} />)}
  </box>;
}`;
    const session = await openTerminalCliProject([{ filename, source }], {
      root: creatorPackageRoot,
    });

    try {
      expect(session.result.diagnostics).toStrictEqual([]);

      const emitted = await emitTerminalCliSession(session);

      expect(emitted.checking.diagnostics).toStrictEqual([]);

      expect(emitted.modules.get(filename)?.code.length).toBeGreaterThan(0);
    } finally {
      await session.dispose();
    }
  },
  { timeout: 30_000 },
);

test(
  "terminal diagnostics retain authored locations for DOM output and native payload mistakes",
  async () => {
    const filename = "invalid-terminal.tsx";
    const source = `export function App() {
  return <box on:keydown={(event) => event.clientX}>
    <div />
    <text on:keydown={() => {}}>No keyboard handler</text>
    <input value="text" maxLength={-1} on:keydown={(event) => event.clientY} />
    <select height={3} options={[]} on:keydown={(event) => event.pageX} />
    <select height={3} selectedIndex={2}
      options={[{ key: "same", label: "First" }, { key: "same", label: "Second" }]} />
  </box>;
}`;
    const session = await openTerminalCliProject([{ filename, source }], {
      root: creatorPackageRoot,
    });

    try {
      const diagnostics = session.result.diagnostics;

      expect(
        diagnostics.some(
          (item) =>
            item.code === "HES-TERMINAL-INTRINSIC" &&
            item.message.includes("<div>") &&
            item.span?.start === source.indexOf("<div"),
        ),
      ).toBe(true);

      expect(
        diagnostics.some(
          (item) =>
            item.code === "HES-TERMINAL-INTRINSIC" &&
            item.message.includes("maxLength") &&
            item.span?.start === source.indexOf("maxLength"),
        ),
      ).toBe(true);

      expect(
        diagnostics.some(
          (item) =>
            item.code === "HES-TERMINAL-INTRINSIC" && item.message.includes("at least one option"),
        ),
      ).toBe(true);

      expect(diagnostics).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: "HES-TERMINAL-INTRINSIC",
            message: "Select option keys must be distinct.",
            span: expect.objectContaining({ start: source.lastIndexOf("options=") }),
          }),
          expect.objectContaining({
            code: "HES-TERMINAL-INTRINSIC",
            message: "selectedIndex must be smaller than the select options length.",
            span: expect.objectContaining({ start: source.indexOf("selectedIndex=") }),
          }),
        ]),
      );

      expect(diagnostics).toContainEqual(
        expect.objectContaining({
          code: "HES-TERMINAL-INTRINSIC",
          message: "Event on:keydown is not supported on <text>.",
          span: expect.objectContaining({
            start: source.indexOf("on:keydown", source.indexOf("<text")),
          }),
        }),
      );

      for (const field of ["clientX", "clientY", "pageX"]) {
        expect(
          diagnostics.some(
            (item) => item.code === "TS2339" && item.span?.start === source.indexOf(field),
          ),
        ).toBe(true);
      }

      expect((await emitTerminalCliSession(session)).modules.size).toBe(0);
    } finally {
      await session.dispose();
    }
  },
  { timeout: 30_000 },
);

test(
  "terminal checking rejects host runtime imports and browser globals before emission",
  async () => {
    const filename = "terminal-host-boundary.tsx";
    const source = `import { InputRenderable } from "@opentui/core";
export function App() {
  return <text>{InputRenderable.name + document.title}</text>;
}`;
    const session = await openTerminalCliProject([{ filename, source }], {
      root: creatorPackageRoot,
    });

    try {
      expect(session.result.diagnostics).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: "HES-TERMINAL-MODULE",
            message:
              "Runtime imports from @opentui/core are not supported by the terminal profile.",
            span: expect.objectContaining({ start: source.indexOf("import { InputRenderable }") }),
          }),
          expect.objectContaining({
            code: "HES-TERMINAL-MODULE",
            message: "Browser global document is not available in the terminal profile.",
            span: expect.objectContaining({ start: source.indexOf("document.title") }),
          }),
        ]),
      );
      expect((await emitTerminalCliSession(session)).modules.size).toBe(0);
    } finally {
      await session.dispose();
    }
  },
  { timeout: 30_000 },
);

test(
  "terminal checking rejects runtime re-exports from the host module before emission",
  async () => {
    const filename = "terminal-runtime-reexports.tsx";
    const reexports = [
      'export * from "@opentui/core";',
      'export { InputRenderable as HostInput } from "@opentui/core";',
    ];
    const source = ["export function App() { return <text>Creator</text>; }", ...reexports].join(
      "\n",
    );
    const session = await openTerminalCliProject([{ filename, source }], {
      root: creatorPackageRoot,
    });

    try {
      const diagnostics = session.result.diagnostics.filter(
        (item) => item.code === "HES-TERMINAL-MODULE",
      );

      expect(diagnostics).toHaveLength(reexports.length);

      for (const declaration of reexports) {
        expect(diagnostics).toContainEqual(
          expect.objectContaining({
            severity: "error",
            message:
              "Runtime re-exports from @opentui/core are not supported by the terminal profile.",
            span: expect.objectContaining({ start: source.indexOf(declaration) }),
          }),
        );
      }

      expect((await emitTerminalCliSession(session)).modules.size).toBe(0);
    } finally {
      await session.dispose();
    }
  },
  { timeout: 30_000 },
);

test(
  "retained checked sessions reject a later host or helper change",
  async () => {
    const terminal = await openTerminalCliProject(
      [
        {
          filename: "terminal-profile.tsx",
          source: "export function App() { return <box><text>Creator</text></box>; }",
        },
      ],
      { root: creatorPackageRoot },
    );

    try {
      expect(terminal.result.diagnostics).toStrictEqual([]);

      for (const options of [{}, { renderTarget: "server" as const }]) {
        const wrongHost = emitCheckingSession(terminal, options);

        expect(wrongHost.modules.size).toBe(0);

        expect(
          wrongHost.checking.diagnostics.some((item) => item.code === "HES-TERMINAL-PROFILE"),
        ).toBe(true);
      }

      for (const renderTarget of ["server", "resume"] as const) {
        const wrongTarget = await emitTerminalCliSession(terminal, {
          documentShell: false,
          renderTarget,
        });

        expect(wrongTarget.modules.size).toBe(0);
        expect(
          wrongTarget.checking.diagnostics.some(
            (item) =>
              item.code === "HES-TERMINAL-OPTION" && item.message.includes("server or resume"),
          ),
        ).toBe(true);
      }

      const wrongHelper = await emitTerminalCliSession(terminal, {
        runtimeModule: "hesperia/runtime",
      });

      expect(wrongHelper.modules.size).toBe(0);

      expect(
        wrongHelper.checking.diagnostics.some((item) => item.code === "HES-TERMINAL-OPTION"),
      ).toBe(true);

      expect((await emitTerminalCliSession(terminal)).checking.diagnostics).toStrictEqual([]);
    } finally {
      await terminal.dispose();
    }

    const invalidOptions = await openTerminalCliProject(
      [
        {
          filename: "terminal-option-first.tsx",
          source: "export function App() { return <box><text>First</text></box>; }",
        },
        {
          filename: "terminal-option-second.tsx",
          source: "export function App() { return <box><text>Second</text></box>; }",
        },
      ],
      { runtimeModule: "hesperia/runtime", root: creatorPackageRoot },
    );

    try {
      const result = invalidOptions.result;
      const optionDiagnostics = result.diagnostics.filter(
        (item) => item.code === "HES-TERMINAL-OPTION",
      );
      const moduleOptionDiagnostics = result.modules
        .flatMap((module) => module.diagnostics)
        .filter((item) => item.code === "HES-TERMINAL-OPTION");

      expect(optionDiagnostics).toHaveLength(1);
      expect(moduleOptionDiagnostics).toHaveLength(0);
    } finally {
      await invalidOptions.dispose();
    }

    const browser = await openCheckingProject([
      {
        filename: "browser-profile.tsx",
        source: "export function App() { return <button>Browser</button>; }",
      },
    ]);

    try {
      expect(browser.result.diagnostics).toStrictEqual([]);

      const wrongHost = await emitTerminalCliSession(browser);

      expect(wrongHost.modules.size).toBe(0);

      expect(
        wrongHost.checking.diagnostics.some((item) => item.code === "HES-TERMINAL-PROFILE"),
      ).toBe(true);

      expect(emitCheckingSession(browser).checking.diagnostics).toStrictEqual([]);
    } finally {
      await browser.dispose();
    }
  },
  { timeout: 30_000 },
);

test(
  "terminal projects refuse per-module browser update metadata before emitting any module",
  async () => {
    const root = creatorPackageRoot;
    const modules = [
      {
        filename: "terminal-profile.tsx",
        source: "export function App() { return <box><text>Creator</text></box>; }",
      },
      {
        filename: "terminal-help.tsx",
        source: "export function Help() { return <text>Help</text>; }",
      },
    ];
    const identity = { identity: "terminal-profile", revision: "candidate-1" };
    const matching = new Map([["terminal-profile.tsx", identity]]);
    const incompatibleOptions = { root, compatibleByModule: matching };
    const invalid = await openTerminalCliProject(modules, incompatibleOptions);

    try {
      expect(invalid.result.diagnostics).toContainEqual(
        expect.objectContaining({
          code: "HES-TERMINAL-OPTION",
          message: "The terminal profile does not support compatible-update metadata.",
        }),
      );
    } finally {
      await invalid.dispose();
    }

    const terminal = await openTerminalCliProject(modules, { root });

    try {
      expect(terminal.result.diagnostics).toStrictEqual([]);

      for (const compatibleByModule of [
        matching,
        new Map([["other.tsx", identity]]),
        new Map<string, typeof identity>(),
      ]) {
        const options = { documentShell: false, compatibleByModule };
        const result = await emitTerminalCliSession(terminal, options);

        expect(result.modules.size).toBe(0);
        expect(result.checking.diagnostics).toContainEqual(
          expect.objectContaining({
            code: "HES-TERMINAL-OPTION",
            message: "The terminal profile does not support compatible-update metadata.",
          }),
        );
      }

      const ordinary = { documentShell: false, compatibleByModule: undefined };
      const result = await emitTerminalCliSession(terminal, ordinary);

      expect(result.checking.diagnostics).toStrictEqual([]);
      expect([...result.modules.keys()]).toStrictEqual(modules.map((item) => item.filename));
      for (const emitted of result.modules.values()) expect(emitted.code.length).toBeGreaterThan(0);
    } finally {
      await terminal.dispose();
    }
  },
  { timeout: 30_000 },
);

test(
  "terminal client markers require a compiled component lifetime",
  async () => {
    const invalidFilename = "module-client-alias.tsx";
    const invalidSource = `import { client } from "hesperia";
const ops = client;
export function App() {
  const count = ops.state(0);
  return <text>{count()}</text>;
}`;
    const validFilename = "owned-client-alias.tsx";
    const validSource = `import { client } from "hesperia";
import type { Client } from "hesperia/client";
function initialState(ops: Client) { return ops.state(1); }
export function App() {
  const ops = client;
  const count = initialState(ops);
  return <text>{count()}</text>;
}`;
    const session = await openTerminalCliProject(
      [
        { filename: invalidFilename, source: invalidSource },
        { filename: validFilename, source: validSource },
      ],
      { root: creatorPackageRoot },
    );

    try {
      expect(session.result.diagnostics).toStrictEqual([]);

      const emitted = await emitTerminalCliSession(session);

      expect(emitted.modules.get(invalidFilename)?.code).toBe("");

      expect(
        emitted.checking.modules
          .find((module) => module.filename === invalidFilename)
          ?.diagnostics.some(
            (item) =>
              item.code === "HES-TERMINAL-MODULE" &&
              item.span?.start === invalidSource.indexOf("client;"),
          ),
      ).toBe(true);

      expect(emitted.modules.get(validFilename)?.diagnostics).toStrictEqual([]);

      expect(emitted.modules.get(validFilename)?.code.length).toBeGreaterThan(0);
    } finally {
      await session.dispose();
    }
  },
  { timeout: 30_000 },
);

test("native event callbacks retain event-specific properties and receiver types", async () => {
  const source = `export function App() {
  return <button
    on:click={function (event) { console.log(this.disabled, event.clientX); this.focus(); }}
    on:keydown={(event) => console.log(event.key)}
  />;
}`;
  const result = await checkProjectModules([{ filename: "native-events.tsx", source }]);

  expect(result.diagnostics).toStrictEqual([]);
});

test("native event callbacks still reject properties absent from that event", async () => {
  const source = `export function App() {
  return <button on:keydown={(event) => console.log(event.clientX)} />;
}`;
  const result = await checkProjectModules([{ filename: "native-event-error.tsx", source }]);

  expect(result.diagnostics).toHaveLength(1);

  expect(result.diagnostics[0]?.code).toBe("TS2339");

  expect(result.diagnostics[0]?.message).toContain("KeyboardEvent");

  expect(result.diagnostics[0]?.span?.start).toBe(source.indexOf("clientX"));
});

test("native event checking validates declared handler types and the target receiver", async () => {
  const source = `export function App() {
  const keyboardOnly = (event: KeyboardEvent) => console.log(event.key);
  return <button on:click={keyboardOnly} on:focus={function () { console.log(this.href); }} />;
}`;
  const result = await checkProjectModules([{ filename: "native-handler-types.tsx", source }]);

  expect(result.diagnostics).toHaveLength(2);

  expect(result.diagnostics.some((item) => item.code === "TS2322")).toBe(true);

  expect(
    result.diagnostics.some(
      (item) => item.code === "TS2339" && item.message.includes("HTMLButtonElement"),
    ),
  ).toBe(true);
});

test("custom native events retain the base Event type", async () => {
  const source = `export function App() {
  return <div on:custom={(event) => console.log(event.type)} />;
}`;

  expect(
    (await checkProjectModules([{ filename: "custom-event.tsx", source }])).diagnostics,
  ).toStrictEqual([]);
});

test("explicit component type arguments constrain the caller props", async () => {
  const source = `import { type Component } from "hesperia";
function Child<T>(props: Component.Props<{ value: T }>) { return <span>{String(props.value())}</span>; }
export function App() { return <Child<number> value="wrong" />; }`;
  const result = await checkProjectModules([{ filename: "generic-component.tsx", source }]);

  expect(result.diagnostics).toHaveLength(1);

  expect(result.diagnostics[0]).toMatchObject({ code: "TS2769", severity: "error" });

  expect(result.diagnostics[0]?.message).toContain(
    "Type 'string' is not assignable to type 'number'",
  );

  expect(
    (
      await checkProjectModules([
        { filename: "valid-generic.tsx", source: source.replace('value="wrong"', "value={1}") },
      ])
    ).diagnostics,
  ).toStrictEqual([]);
});

test("component type argument diagnostics retain their authored positions", async () => {
  const source = `import { type Component } from "hesperia";
function Child<T>(props: Component.Props<{ value: T }>) { return <span>{String(props.value())}</span>; }
export function App() { return <Child<Missing> value={1} />; }`;
  const result = await checkProjectModules([{ filename: "generic-type-name.tsx", source }]);

  expect(
    result.diagnostics.some(
      (item) => item.code === "TS2304" && item.span?.start === source.indexOf("Missing"),
    ),
  ).toBe(true);
});

test("native binding and receiver types follow SVG, MathML and HTML integration contexts", async () => {
  const source = `import * as client from "hesperia/client";
export function App() {
  const svgLink = client.bind<SVGAElement>();
  const htmlLink = client.bind<HTMLAnchorElement>();
  const mathLink = client.bind<HTMLAnchorElement>();
  const math = client.bind<MathMLElement>();
  return <div>
    <svg><><a bind={svgLink} on:click={function () { console.log(this.href.baseVal); }} /></>
      <foreignObject><a bind={htmlLink} on:click={function () { console.log(this.href.length); }} /></foreignObject>
    </svg>
    <math><mi bind={math} /><mtext><a bind={mathLink} /></mtext></math>
  </div>;
}`;

  expect(
    (await checkProjectModules([{ filename: "native-namespaces.tsx", source }])).diagnostics,
  ).toStrictEqual([]);
});

test("native markup accepts CSS, scalar SVG attributes and htmlFor aliases", async () => {
  const source = `export function App() {
  const output = <output htmlFor="field" />;
  const label = <label htmlFor="field" />;
  const outputIds: string = output.htmlFor.value;
  const labelFor: string = label.htmlFor;
  return <div style="color: red" data-output-ids={outputIds} data-label-for={labelFor}>
    <svg viewBox="0 0 10 10">
      <a href="#target"><circle r={3} cx="5" cy={5} /></a>
    </svg>
    {label}{output}
  </div>;
}`;

  expect(
    (await checkProjectModules([{ filename: "native-attribute-values.tsx", source }])).diagnostics,
  ).toStrictEqual([]);
});

test("Blob sources are accepted for HTML src, video poster, and native srcset candidates", async () => {
  const source = `import * as client from "hesperia/client";
type Candidate = readonly [Blob | string, \`\u0024{number}w\` | \`\u0024{number}x\`];
export function App() {
  const photo = new Blob(["photo"]);
  const source = client.state<Blob | string>(photo);
  const candidates = client.state<readonly Candidate[]>([[photo, "480w"], ["/large.svg", "2x"]]);
  return <>
    <div src={photo} />
    <img src={source()} srcset={candidates()} />
    <picture><source srcset={[[photo, "1x"], ["/large.svg", "2x"]]} /><img src={photo} /></picture>
    <video src={source()} poster={source()} />
  </>;
}`;

  expect(
    (await checkProjectModules([{ filename: "blob-source-types.tsx", source }])).diagnostics,
  ).toStrictEqual([]);
});

test("Blob attribute types do not widen script, foreign, or unrelated attributes", async () => {
  const source = `const blob = new Blob(["photo"]);
export function App() {
  return <>
    <div id="number-source" src={12} />
    <div id="poster-on-div" poster={blob} />
    <div id="srcset-on-div" srcset={[[blob, "1x"]]} />
    <img id="invalid-descriptor" srcset={[[blob, "480q"]]} />
    <script src={blob} />
    <svg src={blob}><image srcset={[[blob, "1x"]]} /></svg>
    <math><mi src={blob} /></math>
  </>;
}`;
  const result = await checkProjectModules([{ filename: "blob-source-restrictions.tsx", source }]);
  const errors = result.diagnostics.filter((item) => item.code === "TS2322");

  expect(errors.length).toBeGreaterThanOrEqual(8);

  expect(errors.some((item) => item.span?.start === source.indexOf("src={12}"))).toBe(true);

  expect(errors.some((item) => item.span?.start === source.indexOf("poster={blob}"))).toBe(true);

  expect(errors.some((item) => item.message.includes("HesperiaSourceDescriptor"))).toBe(true);

  expect(errors.some((item) => item.span?.start === source.indexOf("src={blob}"))).toBe(true);
});

test("authored embedded-document tags require the official Embed component", async () => {
  for (const sourceValue of ['src="/frame.html"', 'src={new Blob(["frame"])}']) {
    const source = `export function App() {
  return <>
    <iframe ${sourceValue} />
    <embed ${sourceValue} />
    <object ${sourceValue} />
  </>;
}`;
    const checked = await checkProjectModules([{ filename: "embed-markup.tsx", source }]);
    const expectedStarts = ["iframe", "embed", "object"].map((tag) => source.indexOf(`<${tag}`));

    for (const start of expectedStarts) {
      expect(
        checked.diagnostics.some(
          (item) =>
            item.code === "HES-EMBED" &&
            item.message.includes("official Embed component from hesperia/embed") &&
            item.span?.start === start,
        ),
      ).toBe(true);
    }

    const compiled = await compile(source, { filename: "embed-markup.tsx" });
    const compilerErrors = compiled.diagnostics.filter((item) => item.code === "HES-EMBED");

    expect(compilerErrors).toHaveLength(3);

    expect(compilerErrors.every((item) => item.message.includes("hesperia/embed"))).toBe(true);

    expect(compiled.code).toBe("");
  }
});

test("the native browser application passes the authored project checker", async () => {
  const filename = resolve(import.meta.dir, "../browser/Native.tsx");
  const source = await Bun.file(filename).text();

  expect((await checkProjectModules([{ filename, source }])).diagnostics).toStrictEqual([]);
});

test(
  "native element guide examples pass checking and executable emission",
  async () => {
    const guide = await Bun.file(resolve(import.meta.dir, "../../docs/native-elements.md")).text();
    const examples = [...guide.matchAll(/```tsx\r?\n([\s\S]*?)```/gu)];

    expect(examples).toHaveLength(6);

    for (const [index, example] of examples.entries()) {
      const documentShell = index === 4;
      const filename = documentShell ? "app.tsx" : `native-guide-${index}.tsx`;
      const source = example[1]!;

      expect(
        (
          await checkProjectModules([{ filename, source }], {
            documentShell,
            resolutionOverrides: {
              browser: { "hesperia/events": "./packages/hesperia/src/events.ts" },
            },
          })
        ).diagnostics,
      ).toStrictEqual([]);

      const result = await compile(source, { filename, documentShell });

      expect(result.diagnostics).toStrictEqual([]);

      expect(result.code.length).toBeGreaterThan(0);
    }
  },
  { timeout: 30_000 },
);
