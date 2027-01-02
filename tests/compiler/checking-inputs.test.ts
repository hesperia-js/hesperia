import {
  decodedMappings,
  encodedMappings,
  TraceMap,
  type SourceMapSegment,
} from "@jridgewell/trace-mapping";
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileNameToDocumentURI } from "typescript/unstable/async";
import {
  analyzeBrowserCapabilities,
  matchesMappedDevelopmentDefinitionsEdge,
  readAuthoredStartupUseSite,
  readFinalManagedImportExpressionSites,
  readFinalManagedNativeProducerUseSite,
} from "../../packages/compiler/src/capability-analysis.ts";
import {
  analyzeModule,
  emitAnalysis,
  matchesStartupNormalization,
  readEmittedAnalysisReferenceSource,
} from "../../packages/compiler/src/compilation.ts";
import {
  checkedStyleSourceKeys,
  matchesMappedBootstrapEdge,
  observedStartupToken,
  sameManagedFinalBytesSelection,
  snapshotManagedWorkerResourceInput,
} from "../../packages/compiler/src/compatible-plan.ts";
import {
  developmentStartupSource,
  readDevelopmentStartupReferenceSource,
} from "../../packages/tooling/src/startup.ts";
import { checkedDataEncoding } from "../../packages/compiler/src/checked-emission.ts";
import { CheckingInputSnapshot } from "../../packages/compiler/src/checking-inputs.ts";
import {
  captureBrowserModuleBindings,
  checkProjectModules,
  isCheckingSessionActive,
  openCheckingProject,
  readIssuedBrowserModuleBindings,
  type BrowserModuleBindingsCapture,
} from "../../packages/compiler/src/checking.ts";
import {
  checkedAnalysisOrigin,
  checkedSourceOrigin,
} from "../../packages/compiler/src/checking-origin.ts";
import {
  ModuleResolver,
  captureGeneratedDeclarationPaths,
  captureWorkerdPreFork,
} from "../../packages/compiler/src/module-resolution.ts";
import { generatePageDeclarations } from "../../packages/compiler/src/page-types.ts";
import { emitCheckingSession } from "../../packages/compiler/src/project-compilation.ts";
import { resumeCheckingDeclaration } from "../../packages/compiler/src/render-emission.ts";
import {
  captureStructuralEvidence,
  createStructuralTypeCapture,
  deferredProjectTypingEvidence,
  finalizeCheckingSessionTypingInputCapturePair,
  finalizeDeferredProjectTypingEvidence,
  inspectBrowserCompilationResolution,
  issuedNativeMarkupContextEvidence,
  issuedProjectTypingEvidence,
  readBrowserCompilationResolution,
  readLiveTypingInputCapture,
  registerMappedProjectCompilation,
  requestTypingEvidenceCapture,
  retainBrowserModuleBindings,
  TypingHostObservationRecorder,
} from "../../packages/compiler/src/typing-inputs.ts";
import { normalizeFilename } from "../../packages/compiler/src/utils.ts";

async function openEvidenceSnapshot(root: string) {
  const session = await openCheckingProject(
    [{ filename: join(root, "entry.ts"), source: "export const value = 1;" }],
    requestTypingEvidenceCapture({ root }),
  );
  const origin = checkedSourceOrigin(session, session.result);
  const initialLive = readLiveTypingInputCapture(session);

  if (!origin || !initialLive) {
    await session.dispose();

    throw new Error("Checking session did not retain an authentic live typing-input capture");
  }

  return { session, snapshot: origin.inputSnapshot, initialLive };
}

function currentLiveTypingInput(session: Awaited<ReturnType<typeof openCheckingProject>>) {
  const live = readLiveTypingInputCapture(session);

  if (!live) throw new Error("Checking session lost its live typing-input capture");

  return live;
}

test("structural reads across files preserve signature positions, predicates and index types", async () => {
  const root = join(import.meta.dir, "../..");
  const filename = join(root, "markup-filter.ts");
  const source = `export interface Filter {
  (value: unknown, format: "short" | "long"): value is string;
  <T extends number, U>(value: T, fallback: U): U;
  readonly [key: string]: boolean;
}
export declare const filter: Filter;
export declare const scalar: number;`;
  const consumer = join(root, "markup-consumer.ts");
  const nestedSource = `import type { Filter } from "./markup-filter";
export interface Options { readonly check: Filter }
export declare const options: Options;`;
  const session = await openCheckingProject(
    [
      { filename, source },
      { filename: consumer, source: nestedSource },
    ],
    { root },
  );
  let disposal: Promise<void> | undefined;

  try {
    expect(session.result.diagnostics).toEqual([]);
    const project = session.project;

    if (!project) throw new Error("Missing filter project");

    const file = await project.program.getSourceFile(filename);

    if (!file) throw new Error("Missing filter source");

    const type = await project.checker.getTypeAtPosition(
      { uri: fileNameToDocumentURI(filename) },
      file.text.indexOf("filter:"),
    );

    if (!type) throw new Error("Missing filter type");

    const direct = await captureStructuralEvidence(project, type);
    const capture = createStructuralTypeCapture(project, () => isCheckingSessionActive(session));
    const first = await capture(type);

    expect(first).toStrictEqual(direct);
    expect(await capture(type)).toStrictEqual(direct);

    if (first.kind !== "structural" || first.shape.kind !== "reference")
      throw new Error("Missing structural filter shape");

    const { calls, indexes } = first.shape.surface;

    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({
      parameters: [{ type: { name: "unknown" } }, { type: { kind: "union" } }],
      predicate: { parameterIndex: 0, type: { name: "string" } },
    });
    expect(calls[1]?.typeParameters[0]).toMatchObject({ constraint: { name: "number" } });
    expect(calls[1]?.typeParameters[1]).not.toHaveProperty("constraint");
    expect(calls[1]).not.toHaveProperty("predicate");
    expect(indexes).toMatchObject([
      { key: { name: "string" }, type: { name: "boolean" }, readonly: true },
    ]);

    const nested = await project.checker.getTypeAtPosition(
      { uri: fileNameToDocumentURI(consumer) },
      nestedSource.indexOf("options:"),
    );

    if (!nested) throw new Error("Missing consumer type");
    const second = await capture(nested);

    expect(second).toStrictEqual(await captureStructuralEvidence(project, nested));

    if (second.kind !== "structural" || second.shape.kind !== "reference")
      throw new Error("Missing structural consumer shape");

    const [member] = second.shape.surface.properties;

    expect(member?.name).toBe("check");
    if (member?.type.kind !== "reference") throw new Error("Missing nested Filter identity");
    expect(member.type.declarations).toStrictEqual(first.shape.declarations);
    expect(member.type.surface.calls[0]?.predicate?.parameterIndex).toBe(0);
    expect(await capture(type)).toStrictEqual(direct);

    const scalar = await project.checker.getTypeAtPosition(
      { uri: fileNameToDocumentURI(filename) },
      file.text.indexOf("scalar:"),
    );

    if (!scalar) throw new Error("Missing scalar type");

    expect(await capture(scalar)).toMatchObject({
      kind: "structural",
      shape: { kind: "primitive", name: "number" },
    });

    const pending = capture(scalar);

    disposal = session.dispose();

    await disposal;

    const stale = { kind: "unproved", reason: "checker-error" } as const;

    expect(await pending).toStrictEqual(stale);
    expect(await capture(scalar)).toStrictEqual(stale);
    expect(await capture(type)).toStrictEqual(stale);
    expect(await capture(nested)).toStrictEqual(stale);
  } finally {
    await (disposal ?? session.dispose());
  }
});

test("typing evidence stays tied to the actual emitted module population", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-typing-evidence-"));
  const filename = join(root, "entry.ts");
  let session: Awaited<ReturnType<typeof openCheckingProject>> | undefined;

  try {
    session = await openCheckingProject(
      [{ filename, source: "export const value: string = 'ok';" }],
      requestTypingEvidenceCapture({ root }),
    );
    const result = session.result;
    const origin = checkedSourceOrigin(session, result);
    const analysis = session.analyses.get(filename);

    expect(origin).toBeDefined();
    expect(checkedSourceOrigin(session, { ...result })).toBeUndefined();
    expect(analysis && checkedAnalysisOrigin(analysis)?.origin).toBe(origin);
    const compilation = emitCheckingSession(session);
    const evidence = issuedProjectTypingEvidence(compilation);
    const emitted = compilation.modules.get(filename);

    expect(compilation.checking.diagnostics.filter((item) => item.severity === "error")).toEqual(
      [],
    );
    expect(emitted).toBeDefined();
    expect(evidence).toMatchObject({
      state: "sealed",
      captureState: "incomplete-capture",
      staticProjectPolicy: { kind: "unproved", reason: "missing-policy" },
      modulePopulationJoin: true,
    });
    expect(evidence?.modules.map((item) => item.filename)).toEqual([filename]);
    expect(evidence?.modules[0]?.components).toStrictEqual([]);

    const modules = compilation.modules as Map<string, NonNullable<typeof emitted>>;

    try {
      modules.delete(filename);
      expect(issuedProjectTypingEvidence(compilation)).toBeUndefined();
    } finally {
      modules.set(filename, emitted!);
    }

    expect(issuedProjectTypingEvidence(compilation)).toBe(evidence);

    const originalCode = emitted!.code;

    try {
      expect(Reflect.set(emitted!, "code", originalCode + "\n// changed output")).toBe(true);
      expect(issuedProjectTypingEvidence(compilation)).toBeUndefined();
    } finally {
      Reflect.set(emitted!, "code", originalCode);
    }

    expect(issuedProjectTypingEvidence(compilation)).toBe(evidence);

    const mappedDiagnostics = [...emitted!.diagnostics];
    const mapped = {
      ...compilation,
      checking: {
        ...compilation.checking,
        modules: compilation.checking.modules.map((module) => ({
          ...module,
          diagnostics: [...module.diagnostics],
        })),
      },
      modules: new Map([[filename, { ...emitted!, diagnostics: mappedDiagnostics }]]),
    };

    expect(registerMappedProjectCompilation(compilation, mapped)).toBe(true);
    expect(issuedProjectTypingEvidence(mapped)).toBe(evidence);

    try {
      mappedDiagnostics.push({ code: "HES-TEST", severity: "error", message: "changed" });

      expect(issuedProjectTypingEvidence(mapped)).toBeUndefined();
      expect(issuedProjectTypingEvidence(compilation)).toBe(evidence);
    } finally {
      mappedDiagnostics.pop();
    }

    expect(issuedProjectTypingEvidence(mapped)).toBe(evidence);

    const forgedCode = {
      ...mapped,
      modules: new Map([[filename, { ...emitted!, code: originalCode + "\n// changed output" }]]),
    };

    expect(registerMappedProjectCompilation(compilation, forgedCode)).toBe(false);
    expect(issuedProjectTypingEvidence(forgedCode)).toBeUndefined();

    const injectedDiagnostic = {
      code: "HES-TEST",
      severity: "error" as const,
      message: "A projection cannot invent a diagnostic.",
    };
    const forgedOutputDiagnostics = {
      ...mapped,
      modules: new Map([[filename, { ...emitted!, diagnostics: [injectedDiagnostic] }]]),
    };

    expect(registerMappedProjectCompilation(compilation, forgedOutputDiagnostics)).toBe(false);
    expect(issuedProjectTypingEvidence(forgedOutputDiagnostics)).toBeUndefined();

    const forgedCheckingDiagnostics = {
      ...mapped,
      checking: {
        ...mapped.checking,
        diagnostics: [injectedDiagnostic],
        modules: mapped.checking.modules.map((module) => ({
          ...module,
          diagnostics: [injectedDiagnostic],
        })),
      },
    };

    expect(registerMappedProjectCompilation(compilation, forgedCheckingDiagnostics)).toBe(false);
    expect(issuedProjectTypingEvidence(forgedCheckingDiagnostics)).toBeUndefined();
    await session.dispose();
    expect(checkedSourceOrigin(session, result)).toBe(origin);
    expect(analysis && checkedAnalysisOrigin(analysis)).toBeUndefined();
    session = undefined;
  } finally {
    await session?.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("typing evidence joins same-named modules in different directories in input order", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-typing-joins-"));
  const absolute = join(root, "first/entry.ts");
  const modules = [
    { filename: "second/entry.ts", source: "export const value = 2;" },
    { filename: absolute, source: "export const value = 1;" },
  ];
  let session: Awaited<ReturnType<typeof openCheckingProject>> | undefined;

  try {
    session = await openCheckingProject(modules, requestTypingEvidenceCapture({ root }));

    const compilation = emitCheckingSession(session);
    const evidence = issuedProjectTypingEvidence(compilation);

    expect(compilation.checking.diagnostics).toEqual([]);
    expect(evidence?.modules).toMatchObject([
      {
        filename: "second/entry.ts",
        nativeFilename: join(root, "second/entry.ts"),
        sourceJoin: true,
      },
      { filename: absolute, nativeFilename: absolute, sourceJoin: true },
    ]);
  } finally {
    await session?.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("typing evidence refuses duplicate normalized native module identities", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-typing-alias-"));
  const source = "export const value = 1;";
  let session: Awaited<ReturnType<typeof openCheckingProject>> | undefined;

  try {
    session = await openCheckingProject(
      [{ filename: "entry.ts", source }],
      requestTypingEvidenceCapture({ root }),
    );

    const valid = emitCheckingSession(session);

    expect(issuedProjectTypingEvidence(valid)?.modules).toMatchObject([
      { filename: "entry.ts", sourceJoin: true },
    ]);
    await session.dispose();
    session = undefined;
    session = await openCheckingProject(
      [
        { filename: "entry.ts", source },
        { filename: "./entry.ts", source },
      ],
      requestTypingEvidenceCapture({ root }),
    );

    expect(checkedSourceOrigin(session, session.result)).toBeUndefined();

    const duplicate = emitCheckingSession(session);

    expect(issuedProjectTypingEvidence(duplicate)).toBeUndefined();
  } finally {
    await session?.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("typing evidence preserves object, instantiated and recursive prop contracts", async () => {
  const filename = "checked-structural-props.tsx";
  const source = `import { type Component } from "hesperia";
interface Info { readonly label: string; count: number }
interface Box<T> { value: T }
interface Link<T> { value: T; next?: Link<T> }
interface Lookup { readonly [key: string]: number }
type Handler = <T extends string = "seed">(value: T) => T;
declare class Secret { private hidden: string; visible: string }
export function Page(props: Component.Props<{
  info: Info;
  box: Box<number>;
  stringBox: Box<string>;
  chain: Link<string>;
  lookup: Lookup;
  handler: Handler;
  secret: Secret;
}>) {
  return <main>{props.info().label}</main>;
}`;
  const session = await openCheckingProject(
    [{ filename, source }],
    requestTypingEvidenceCapture({ root: join(import.meta.dir, "../..") }),
  );

  try {
    const compilation = emitCheckingSession(session);
    const evidence = issuedProjectTypingEvidence(compilation);

    expect(compilation.checking.diagnostics.filter((item) => item.severity === "error")).toEqual(
      [],
    );
    expect(compilation.modules.get(filename)?.code).toBeTruthy();
    expect(evidence).toMatchObject({
      state: "sealed",
      captureState: "incomplete-capture",
      checkingResultJoin: true,
      analysisJoin: true,
      modulePopulationJoin: true,
    });
    const module = evidence?.modules.find((item) => item.filename === filename);
    const component = module?.components.find(
      (item) => item.parameterStart === source.indexOf("props: Component"),
    );

    expect(module?.sourceDigest).toBe(
      `sha256-${createHash("sha256").update(source).digest("hex")}`,
    );
    expect(module?.sourceJoin).toBe(true);
    expect(component?.emittedComponentJoin).toBe("matched");
    expect(component?.props.kind).toBe("props");

    if (component?.props.kind !== "props") throw new Error("Expected checked component props");

    const entries = component.props.entries;
    const entry = (name: string) => entries.find((item) => item.name === name)?.mappedType;

    expect(entry("info")).toMatchObject({
      kind: "structural",
      shape: {
        kind: "reference",
        arguments: [],
        surface: {
          properties: expect.arrayContaining([
            expect.objectContaining({
              name: "label",
              readonly: true,
              optional: false,
              type: { kind: "primitive", name: "string" },
            }),
            expect.objectContaining({
              name: "count",
              readonly: false,
              optional: false,
              type: { kind: "primitive", name: "number" },
            }),
          ]),
        },
      },
    });
    const box = entry("box");

    expect(box).toMatchObject({
      kind: "structural",
      shape: {
        kind: "reference",
        arguments: [{ kind: "primitive", name: "number" }],
      },
    });

    if (box?.kind !== "structural" || box.shape.kind !== "reference")
      throw new Error("Expected an instantiated Box reference");

    expect(box.shape.surface.properties.find((item) => item.name === "value")).toMatchObject({
      name: "value",
      type: { kind: "type-parameter", identity: "$/surface/typeparam/0" },
    });

    const stringBox = entry("stringBox");

    expect(stringBox).toMatchObject({
      kind: "structural",
      shape: { kind: "reference", arguments: [{ kind: "primitive", name: "string" }] },
    });

    if (stringBox?.kind !== "structural" || stringBox.shape.kind !== "reference")
      throw new Error("Expected an instantiated Box<string> reference");

    expect(stringBox.shape.surface.properties.find((item) => item.name === "value")).toMatchObject({
      name: "value",
      type: { kind: "type-parameter", identity: "$/surface/typeparam/0" },
    });

    const chain = entry("chain");

    expect(chain).toMatchObject({
      kind: "structural",
      shape: {
        kind: "reference",
        arguments: [{ kind: "primitive", name: "string" }],
      },
    });

    if (chain?.kind !== "structural" || chain.shape.kind !== "reference")
      throw new Error("Expected an instantiated Link reference");

    const next = chain.shape.surface.properties.find((item) => item.name === "next");

    expect(next).toMatchObject({ name: "next", optional: true, type: { kind: "union" } });

    if (next?.type.kind !== "union") throw new Error("Expected an optional recursive link");

    expect(next.type.types).toContainEqual({ kind: "primitive", name: "undefined" });
    expect(next.type.types.find((item) => item.kind === "recursive")).toMatchObject({
      kind: "recursive",
      path: "$/surface",
    });

    const lookup = entry("lookup");

    expect(lookup).toMatchObject({ kind: "structural", shape: { kind: "reference" } });

    if (lookup?.kind !== "structural" || lookup.shape.kind !== "reference")
      throw new Error("Expected a checked Lookup reference");

    expect(lookup.shape.surface.indexes).toHaveLength(1);
    expect(lookup.shape.surface.indexes[0]).toMatchObject({
      readonly: true,
      key: { kind: "primitive", name: "string" },
      type: { kind: "primitive", name: "number" },
    });

    const handler = entry("handler");

    expect(handler).toMatchObject({ kind: "structural", shape: { kind: "reference" } });

    if (handler?.kind !== "structural" || handler.shape.kind !== "reference")
      throw new Error("Expected a checked Handler reference");

    expect(handler.shape.surface.calls).toHaveLength(1);
    const signature = handler.shape.surface.calls[0]!;

    expect(signature.typeParameters).toHaveLength(1);
    expect(signature.typeParameters[0]).toMatchObject({
      kind: "type-parameter",
      constraint: { kind: "primitive", name: "string" },
      default: { kind: "literal", base: "string", value: "seed" },
    });
    expect(signature.parameters).toHaveLength(1);
    expect(signature.parameters[0]).toMatchObject({
      optional: false,
      rest: false,
      type: { kind: "type-parameter" },
    });
    expect(signature.returns).toMatchObject({ kind: "type-parameter" });

    const typeParameter = signature.typeParameters[0];
    const parameter = signature.parameters[0]?.type;
    const returns = signature.returns;

    if (
      typeParameter?.kind !== "type-parameter" ||
      parameter?.kind !== "type-parameter" ||
      returns.kind !== "type-parameter"
    )
      throw new Error("Expected correlated generic signature types");

    expect(parameter.identity).toBe(typeParameter.identity);
    expect(returns.identity).toBe(typeParameter.identity);
    expect(entry("secret")).toEqual({ kind: "unproved", reason: "nominal-origin" });
  } finally {
    await session.dispose();
  }
}, 120_000);

test("typing evidence rejects inconsistent mapped checking diagnostics", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-typing-diagnostics-"));
  const filename = join(root, "entry.ts");
  let session: Awaited<ReturnType<typeof openCheckingProject>> | undefined;

  try {
    session = await openCheckingProject(
      [{ filename, source: "export const value: string = 42;" }],
      requestTypingEvidenceCapture({ root }),
    );
    const checking = session.result;
    const analysis = session.analyses.get(filename);

    expect(checkedSourceOrigin(session, checking)).toBeUndefined();
    expect(analysis && checkedAnalysisOrigin(analysis)).toBeUndefined();
    expect(readLiveTypingInputCapture(session)).toBeUndefined();
    const compilation = emitCheckingSession(session);
    const evidence = issuedProjectTypingEvidence(compilation);

    expect(compilation.checking.diagnostics.some((item) => item.code === "TS2322")).toBe(true);
    expect(compilation.modules.size).toBe(0);
    expect(evidence).toMatchObject({
      checkingHasErrors: true,
      modulePopulationJoin: false,
      certificates: [],
    });
    expect(evidence?.modules[0]).toMatchObject({
      sourceJoin: false,
      emittedModuleAvailable: false,
    });

    expect(evidence?.queryCapsules).toBeUndefined();
    expect(evidence?.browserModuleBindings).toBeUndefined();
    expect(evidence?.staticProjectPolicy.kind).toBe("unproved");
    expect(issuedProjectTypingEvidence(emitCheckingSession(session))).toBeUndefined();

    const checked = compilation.checking.modules.map((module) => ({
      ...module,
      diagnostics: module.diagnostics.map((item) => ({ ...item })),
    }));
    const mapped = {
      ...compilation,
      checking: {
        ...compilation.checking,
        modules: checked,
        diagnostics: checked.flatMap((module) => module.diagnostics.map((item) => ({ ...item }))),
      },
      modules: new Map(compilation.modules),
    };

    expect(registerMappedProjectCompilation(compilation, mapped)).toBe(true);
    expect(issuedProjectTypingEvidence(mapped)).toBe(evidence);

    expect(checkedSourceOrigin(session, mapped.checking)).toBeUndefined();

    const inconsistent = {
      ...mapped,
      checking: {
        ...mapped.checking,
        diagnostics: mapped.checking.diagnostics.map((item, index) =>
          index === 0 ? { ...item, message: `${item.message} (altered)` } : item,
        ),
      },
    };

    expect(registerMappedProjectCompilation(compilation, inconsistent)).toBe(false);
    expect(issuedProjectTypingEvidence(inconsistent)).toBeUndefined();
    expect(issuedProjectTypingEvidence(mapped)).toBe(evidence);
  } finally {
    await session?.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("checked origin retains an emitted JSX component and its checked props", async () => {
  const filename = "checked-origin-component.tsx";
  const source = `import { type Component } from "hesperia";
export function formatTitle(value: string) {
  return value.trim();
}
export function Page(props: Component.Props<{ title: string; serial: bigint }>) {
  return <main>{props.title()}</main>;
}`;
  const session = await openCheckingProject(
    [{ filename, source }],
    requestTypingEvidenceCapture({ root: join(import.meta.dir, "../..") }),
  );

  try {
    const checking = session.result;
    const origin = checkedSourceOrigin(session, checking);
    const analysis = session.analyses.get(filename);
    const inventory = currentLiveTypingInput(session).environment.sourceFiles;
    const program = session.project?.program;

    if (!program) throw new Error("Expected the original checked Program");

    const names = await program.getSourceFileNames();

    expect(inventory.map((file) => file.filename)).toEqual([...names]);
    expect(inventory.length).toBeGreaterThan(128);

    for (const entry of inventory) {
      const file = await program.getSourceFile(entry.filename);
      const metadata = await program.getSourceFileMetadata(entry.filename);

      if (!file || !metadata) throw new Error("Missing original Program source or metadata");

      expect(entry).toStrictEqual({
        filename: entry.filename,
        source: file.text,
        digest: `sha256-${createHash("sha256").update(file.text).digest("hex")}`,
        isDefaultLibrary: metadata.isDefaultLibrary,
        isFromExternalLibrary: metadata.isFromExternalLibrary,
        packageJsonType: metadata.packageJsonType,
        packageJsonDirectory: metadata.packageJsonDirectory,
        impliedNodeFormat: metadata.impliedNodeFormat,
      });
      expect(Object.isFrozen(entry)).toBe(true);
    }

    const styleRuntimeModule = "hesperia:style-plan:typed-props";
    const discovery = emitCheckingSession(session, {
      browserTarget: true,
      deferTypingEvidenceCapture: true,
    });

    expect(discovery.modules.get(filename)?.code).toBeTruthy();
    expect(discovery.modules.get(filename)?.code).not.toContain(styleRuntimeModule);
    expect(issuedProjectTypingEvidence(discovery)).toBeUndefined();
    expect(deferredProjectTypingEvidence(discovery)).toBeUndefined();

    const compilation = emitCheckingSession(session, {
      browserTarget: true,
      styleRuntimeModule,
      styledEntryIds: new Set([filename]),
      deferTypingEvidenceCapture: true,
      captureDeferredTypingEvidence: true,
    });
    const deferred = deferredProjectTypingEvidence(compilation);
    const mapped = { ...compilation, modules: new Map(compilation.modules) };

    expect(issuedProjectTypingEvidence(compilation)).toBeUndefined();
    if (!deferred) throw new Error("The styled output did not retain its deferred capture");

    expect(registerMappedProjectCompilation(compilation, mapped)).toBe(true);
    expect(issuedProjectTypingEvidence(mapped)).toBeUndefined();
    expect(finalizeDeferredProjectTypingEvidence(deferred, mapped)).toBe(true);
    expect(finalizeDeferredProjectTypingEvidence(deferred, mapped)).toBe(false);
    expect(issuedProjectTypingEvidence(mapped)).toBe(issuedProjectTypingEvidence(compilation));
    expect(issuedProjectTypingEvidence(emitCheckingSession(session))).toBeUndefined();
    const evidence = issuedProjectTypingEvidence(compilation);
    const sourceDigest = `sha256-${createHash("sha256").update(source).digest("hex")}`;

    expect(checking.diagnostics.filter((item) => item.severity === "error")).toEqual([]);
    expect(analysis?.componentProps?.diagnostics).toEqual([]);
    expect(Object.keys(analysis?.componentProps?.byParameterStart ?? {})).toHaveLength(1);
    expect(evidence?.environment.sourceFiles).toBe(inventory);
    expect(origin?.analyses.get(filename)?.analysis).toBe(analysis);
    expect(analysis && checkedAnalysisOrigin(analysis)?.origin).toBe(origin);
    expect(origin?.project).toBe(session.project);
    expect(origin?.population).toHaveLength(1);
    expect(origin?.population[0]).toMatchObject({ filename, source, sourceDigest });
    expect(compilation.modules.get(filename)?.code).toContain(styleRuntimeModule);
    expect(evidence).toMatchObject({
      state: "sealed",
      captureState: "incomplete-capture",
      checkingResultJoin: true,
      analysisJoin: true,
      modulePopulationJoin: true,
    });
    expect(evidence?.modules.map((item) => item.filename)).toEqual([filename]);
    const moduleEvidence = evidence?.modules[0];

    expect(moduleEvidence?.sourceDigest).toBe(sourceDigest);
    expect(moduleEvidence?.sourceJoin).toBe(true);

    if (!evidence || !moduleEvidence) throw new Error("Expected sealed component typing");

    const styleInput = { filename, authored: source, current: source };
    const styles = new Map([[filename, styleInput]]);
    const view = inventory.find((item) => item.digest === moduleEvidence.checkingViewDigest);

    expect(checkedStyleSourceKeys(evidence, styles)?.size).toBe(1);

    if (!view) throw new Error("Expected the component checking view");

    expect(view.source).not.toBe(source);

    for (const current of [source + " ", view.source]) {
      expect(
        checkedStyleSourceKeys(evidence, new Map([[filename, { ...styleInput, current }]])),
      ).toBeUndefined();
    }

    const duplicate = new Map(styles);

    duplicate.set(join(import.meta.dir, "../..", filename), styleInput);
    expect(checkedStyleSourceKeys(evidence, duplicate)).toBeUndefined();
    expect(checkedStyleSourceKeys(evidence, new Map([["other.tsx", styleInput]]))).toBeUndefined();

    expect(moduleEvidence?.components).toHaveLength(1);
    const component = moduleEvidence?.components[0];

    expect(component?.emittedComponentJoin).toBe("matched");
    expect(component?.parameterStart).toBe(source.indexOf("props: Component"));
    expect(component?.props).toMatchObject({
      kind: "props",
      entries: [
        {
          name: "serial",
          category: "value",
          optional: false,
          mappedType: { kind: "unproved", reason: "unsupported-type" },
        },
        {
          name: "title",
          category: "value",
          optional: false,
          mappedType: {
            kind: "structural",
            schema: 1,
            algorithm: "ts-shape-v1",
            shape: { kind: "primitive", name: "string" },
          },
        },
      ],
    });
  } finally {
    await session.dispose();
  }
});

test("generated resume imports require declarations from the actual checked pair", async () => {
  const root = join(import.meta.dir, "../..");
  const filename = "resume-checking-paired-view.tsx";
  const session = await openCheckingProject(
    [{ filename, source: "export function Page() { return <main>Resume</main>; }" }],
    { root },
  );

  try {
    const runtime = "hesperia/runtime";
    const renderIdentity = "resume-checking-paired-view";
    const server = emitCheckingSession(session, { renderTarget: "server", renderIdentity });
    const resume = emitCheckingSession(session, { renderTarget: "resume", renderIdentity });
    const selected = resume.modules.get(filename);
    const serverResult = server.modules.get(filename);
    const moduleId = selected?.renderPlan?.moduleId;
    const names = selected?.resumeExports;

    if (!selected || !serverResult || !moduleId || !names?.definitions)
      throw new Error("The checked pair did not emit its resume descriptor and definition exports");

    expect(server.checking.diagnostics).toEqual([]);
    expect(resume.checking.diagnostics).toEqual([]);

    const declaration = resumeCheckingDeclaration(
      server,
      resume,
      filename,
      moduleId,
      selected,
      runtime,
    );

    if (!declaration) throw new Error("The checked resume result did not issue its declaration");

    expect(declaration).toContain("export declare const " + names.descriptors + ":");
    expect(declaration).toContain("export declare const " + names.definitions + ":");
    expect(
      resumeCheckingDeclaration(server, resume, filename, moduleId, serverResult, runtime),
    ).toBeUndefined();

    const consumer = {
      filename: "resume-checking-bound-consumer.mts",
      source: [
        'const selected = await import("./resume-checking-bound-exports.mjs");',
        "export const descriptors = [...selected[" + JSON.stringify(names.descriptors) + "]];",
        "export const definitions = [...selected[" + JSON.stringify(names.definitions) + "]];",
      ].join("\n"),
    };
    const checking = {
      root,
      additionalFiles: [{ filename: "resume-checking-bound-exports.d.mts", source: declaration }],
    };

    expect((await checkProjectModules([consumer], checking)).diagnostics).toEqual([]);
    const mismatched = await checkProjectModules(
      [
        {
          ...consumer,
          source: consumer.source + '\nexport const wrong = selected["unissuedResumeExport"];',
        },
      ],
      checking,
    );

    expect(mismatched.diagnostics.map(({ code }) => code)).toEqual(["TS7053"]);
  } finally {
    await session.dispose();
  }
});

test("managed loader selection requires a unique original Runtime bootstrap edge", () => {
  const root = join(import.meta.dir, "../..");
  const filename = join(root, ".hesperia/generated/startup.js");
  const resolver = new ModuleResolver(
    root,
    new Map([[filename, 'import * as Runtime from "hesperia/runtime"; export { Runtime };']]),
    "development",
  );
  const entry = resolver.resolve(filename, "hesperia/runtime");

  if (entry.kind !== "resolved") throw new Error("Missing public Runtime entry");

  const application = resolver.resolve(entry.filename, "./application.js");

  if (application.kind !== "resolved") throw new Error("Missing Runtime application");

  const bootstrap = {
    issuerFilename: entry.filename,
    issuerDigest: entry.digest,
    requestSpecifier: "./application.js" as const,
    resolvedFilename: application.filename,
    resolvedDigest: application.digest,
    exportName: "bootstrapDevelopmentApplication" as const,
  };
  const incomingEdges = resolver.capturedEdges.filter(
    (edge) => edge.outcome === "resolved" && edge.resolvedFilename === application.filename,
  );
  const mapped = { filename: application.filename, digest: application.digest, incomingEdges };

  expect(matchesMappedBootstrapEdge(bootstrap, mapped)).toBe(true);
  expect(matchesMappedBootstrapEdge({ ...bootstrap, issuerFilename: filename }, mapped)).toBe(
    false,
  );
  expect(matchesMappedBootstrapEdge(bootstrap, { ...mapped, digest: entry.digest })).toBe(false);
  expect(matchesMappedBootstrapEdge(bootstrap, { ...mapped, incomingEdges: [] })).toBe(false);
  expect(
    matchesMappedBootstrapEdge(bootstrap, {
      ...mapped,
      incomingEdges: [...incomingEdges, ...incomingEdges],
    }),
  ).toBe(false);
});

test("the managed definitions import selects the captured browser leaf from the full Runtime", () => {
  const root = join(import.meta.dir, "../..");
  const filename = join(root, ".hesperia/generated/startup.js");
  const sources = new Map([
    [filename, 'import * as Runtime from "hesperia/runtime"; export { Runtime };'],
  ]);
  const request = "#hesperia-development-definitions";
  const browser = new ModuleResolver(root, sources, "development");
  const native = new ModuleResolver(root, sources, "development", {}, new Map(), [
    "node",
    "import",
    "development",
    "default",
  ]);
  const browserEntry = browser.resolve(filename, "hesperia/runtime");
  const nativeEntry = native.resolve(filename, "hesperia/runtime");

  if (browserEntry.kind !== "resolved" || nativeEntry.kind !== "resolved")
    throw new Error("Missing the full development Runtime entry");

  expect(nativeEntry.filename).toBe(browserEntry.filename);
  expect(nativeEntry.digest).toBe(browserEntry.digest);

  const app = browser.resolve(browserEntry.filename, "./application.js");
  const nativeApp = native.resolve(nativeEntry.filename, "./application.js");

  if (app.kind !== "resolved") throw new Error("Missing the browser Runtime application");
  if (nativeApp.kind !== "resolved") throw new Error("Missing the native Runtime application");

  expect(nativeApp.filename).toBe(app.filename);
  expect(nativeApp.digest).toBe(app.digest);

  const browserLoader = browser.resolve(app.filename, request);
  const nativeLoader = native.resolve(nativeApp.filename, request);

  if (browserLoader.kind !== "resolved")
    throw new Error("Browser definitions did not resolve from the captured application", {
      cause: browserLoader,
    });

  if (nativeLoader.kind !== "resolved")
    throw new Error("Native definitions did not resolve from the captured application", {
      cause: nativeLoader,
    });

  const edge = browser.capturedRequestEdge(app.filename, request);
  const nativeEdge = native.capturedRequestEdge(nativeApp.filename, request);
  const manifest = browser.capturedManifests.find(
    (row) => row.filename === browserEntry.provenance.packageManifest,
  );

  if (edge?.outcome !== "resolved") throw new Error("Missing the browser definitions edge");
  if (nativeEdge?.outcome !== "resolved") throw new Error("Missing the native definitions edge");
  if (!manifest) throw new Error("Missing the captured browser Runtime package manifest");

  expect(nativeEdge.from).toBe(nativeApp.filename);
  expect(nativeEdge.resolvedFilename).toBe(nativeLoader.filename);
  expect(nativeEdge.resolvedDigest).toBe(nativeLoader.digest);

  const selection = {
    packageManifest: manifest.filename,
    packageManifestDigest: manifest.digest,
    effectiveConditions: browser.activeConditions,
  };
  const mapped = {
    filename: browserLoader.filename,
    digest: browserLoader.digest,
    incomingEdges: [edge],
  };
  const selectsLeaf = (candidate: typeof mapped) =>
    matchesMappedDevelopmentDefinitionsEdge(app.filename, selection, candidate);

  expect(selectsLeaf(mapped)).toBe(true);
  expect(selectsLeaf({ ...mapped, incomingEdges: [] })).toBe(false);
  expect(selectsLeaf({ ...mapped, incomingEdges: [edge, edge] })).toBe(false);
  expect(selectsLeaf({ ...mapped, incomingEdges: [{ ...edge, from: filename }] })).toBe(false);
  expect(
    selectsLeaf({
      filename: nativeLoader.filename,
      digest: nativeLoader.digest,
      incomingEdges: [nativeEdge],
    }),
  ).toBe(false);

  expect(readFinalManagedImportExpressionSites(app.filename, app.source)).toStrictEqual([]);
  expect(
    readFinalManagedImportExpressionSites(nativeLoader.filename, nativeLoader.source),
  ).toStrictEqual([]);
  expect(
    readFinalManagedImportExpressionSites(browserLoader.filename, browserLoader.source),
  ).toHaveLength(1);
});

test("managed final-byte selection retains its exact result and entry coordinates", () => {
  // This exercises the selection predicate alone. An unproved result never passes the issuer.
  const result = Object.freeze({ kind: "unproved" as const, diagnostics: Object.freeze([]) });
  const selected = Object.freeze({
    result,
    entryUrl: "/app/start.js",
    deploymentBase: "/app/",
  });
  const request: {
    finalBytesResult: typeof result;
    entryUrl: string;
    deploymentBase: string;
  } = {
    finalBytesResult: result,
    entryUrl: selected.entryUrl,
    deploymentBase: selected.deploymentBase,
  };

  expect(sameManagedFinalBytesSelection(request, selected)).toBe(true);
  request.finalBytesResult = Object.freeze({ ...result });
  expect(sameManagedFinalBytesSelection(request, selected)).toBe(false);
  request.finalBytesResult = result;
  request.entryUrl = "/app/other.js";
  expect(sameManagedFinalBytesSelection(request, selected)).toBe(false);
  request.entryUrl = selected.entryUrl;
  request.deploymentBase = "/other/";
  expect(sameManagedFinalBytesSelection(request, selected)).toBe(false);
  request.deploymentBase = selected.deploymentBase;
  expect(sameManagedFinalBytesSelection(request, selected)).toBe(true);
});

test("managed worker keeps original byte and map inputs across fresh snapshots", () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const actualResource = {};
  const filename = "startup.js";
  const source = 'export const label = "é";';
  const fields = {
    version: 3,
    names: [],
    sources: [filename],
    sourcesContent: [source],
    mappings: "AAAA",
  };
  const binding = {
    index: 0,
    sourceOriginKey: "source",
    sourceKind: "emitted-code" as const,
    producerKind: "startup" as const,
    filename,
    sourcePath: filename,
    sourceText: source,
    actualSourceProducer: {},
  };
  const map = {
    resourceOriginKey: "entry",
    actualOutputResource: actualResource,
    artifactPath: "startup.js.map",
    url: "/startup.js.map",
    bytes: encode(JSON.stringify(fields)),
    fields,
    actualMapProducer: {},
    actualMapArtifact: {},
    sourceBindings: [binding],
  };
  const resource = {
    actualResource,
    resourceOriginKey: "entry",
    producerKind: "startup" as const,
    artifactPath: filename,
    url: "/startup.js",
    mediaType: "text/javascript",
    rawBytes: encode(source),
    servedBytes: encode(source),
    rawMap: map,
    servedMap: {
      ...map,
      bytes: map.bytes.slice(),
      sourceBindings: [{ ...binding, sourceKind: "producer-source" as const }],
    },
  };
  const snapshot = () => snapshotManagedWorkerResourceInput(resource);
  const first = snapshot();
  const second = snapshot();

  if (!first?.rawMap || !second?.rawMap || !first.servedMap || !second.servedMap)
    throw new Error("Expected both exact map snapshots");

  expect(checkedDataEncoding(resource.rawBytes, false)).toBeUndefined();
  expect(first.rawMap).not.toBe(second.rawMap);
  expect(first.rawMap.bytes).not.toBe(second.rawMap.bytes);
  expect(first.servedMap.fields).not.toBe(second.servedMap.fields);
  expect(first.fingerprint).toBe(second.fingerprint);
  expect(snapshotManagedWorkerResourceInput({ ...resource })?.fingerprint).not.toBe(
    first.fingerprint,
  );

  const changed = () => expect(snapshot()?.fingerprint).not.toBe(first.fingerprint);

  for (const key of ["rawBytes", "servedBytes"] as const) {
    const bytes = resource[key];

    resource[key] = bytes.slice();
    changed();
    resource[key] = bytes;
    const initial = bytes[0]!;

    bytes[0] = initial ^ 1;
    changed();
    bytes[0] = initial;
    expect(snapshot()?.fingerprint).toBe(first.fingerprint);
  }

  const originalMapBytes = map.bytes;

  map.bytes = originalMapBytes.slice();
  changed();
  map.bytes = originalMapBytes;
  resource.rawMap = { ...map };
  changed();
  resource.rawMap = map;
  const originalFields = map.fields;

  map.fields = { ...fields };
  changed();
  map.fields = originalFields;
  const originalSources = fields.sources;

  fields.sources = [...originalSources];
  changed();
  fields.sources = originalSources;
  const originalProducer = binding.actualSourceProducer;

  binding.actualSourceProducer = {};
  changed();
  binding.actualSourceProducer = originalProducer;
  fields.mappings = "ACAA";
  expect(snapshot()).toBeUndefined();
  fields.mappings = "AAAA";
  expect(snapshot()?.fingerprint).toBe(first.fingerprint);
  const originalArtifact = map.actualMapArtifact;

  map.actualMapArtifact = {};
  changed();
  map.actualMapArtifact = originalArtifact;
  expect(snapshot()?.fingerprint).toBe(first.fingerprint);
  map.bytes[0] = 0;
  expect(snapshot()).toBeUndefined();
});

test("managed startup retains authored loader coordinates through the original emission", () => {
  const filename = join(import.meta.dir, "../../.hesperia/generated/startup.js");
  const input = {
    filename,
    assetAttemptId: "11111111-1111-4111-8111-111111111111",
    publicRuntimeModule: "hesperia/runtime",
  };
  const source = developmentStartupSource(
    true,
    undefined,
    { sendTimeoutMs: 10000, maxPendingSends: 64 },
    "hesperia/internal/compiler-runtime",
    input,
  );
  const reference = readDevelopmentStartupReferenceSource(input, source);

  if (!reference) throw new Error("Missing issued startup sites");

  expect(readDevelopmentStartupReferenceSource({ ...input }, source)).toBeUndefined();
  expect(reference.sites).toHaveLength(3);

  const options = {
    filename,
    browserTarget: true,
    runtimeModule: "hesperia/internal/compiler-runtime",
  };
  const analysis = analyzeModule(source, options);
  const result = emitAnalysis(analysis, options);
  const captured = readEmittedAnalysisReferenceSource(analysis, result);

  if (!captured) throw new Error("Missing actual startup emission");

  expect(readEmittedAnalysisReferenceSource(analysis, { ...result })).toBeUndefined();
  expect(readEmittedAnalysisReferenceSource({ ...analysis }, result)).toBeUndefined();
  expect(captured.authoredSource).toBe(source);
  expect(captured.normalizedSource).not.toBe(source);
  expect(matchesStartupNormalization(filename, source, captured.normalizedSource)).toBe(true);
  expect(matchesStartupNormalization(filename, source, source)).toBe(false);

  const tokens = [
    { role: "attempt", span: reference.assetAttemptSpan, value: input.assetAttemptId },
  ];

  for (const site of reference.sites) {
    const expected = {
      declarationKey: site.declarationKey,
      siteId: site.siteId,
      siteIdSpan: site.siteIdSpan,
      specifier: site.decodedValue,
      specifierSpan: site.span,
      importSpan: site.importSpan,
      callableIdentifier: site.callableIdentifier,
      callableSpan: site.callableSpan,
      nativeUsePortName: site.nativeUsePortName,
      nativeUsePermitName: site.nativeUsePermitName,
    };

    expect(readFinalManagedNativeProducerUseSite(filename, source, expected)).toBe(false);
    expect(readAuthoredStartupUseSite(filename, source, expected)).toBe(true);
    expect(readAuthoredStartupUseSite(filename, captured.normalizedSource, expected)).toBe(false);
    expect(
      readAuthoredStartupUseSite(filename, source, { ...expected, siteId: "0".repeat(64) }),
    ).toBe(false);
    expect(
      readAuthoredStartupUseSite(filename, source, {
        ...expected,
        importSpan: { ...site.importSpan, end: site.importSpan.end - 1 },
      }),
    ).toBe(false);
    tokens.push(
      { role: site.declarationKey, span: site.span, value: site.decodedValue },
      { role: site.declarationKey + "-id", span: site.siteIdSpan, value: site.siteId },
    );
  }

  const fields = JSON.parse(JSON.stringify(captured.emittedMap));
  const missing: string[] = [];

  for (const { role, span, value } of tokens) {
    const projected = observedStartupToken(fields, source, span, captured.emittedCode, value);

    if (!projected) {
      const trace = new TraceMap(fields);
      const indices =
        trace.sourcesContent?.flatMap((text, index) => (text === source ? [index] : [])) ?? [];
      const counts = [span.start, span.end].map((offset) => {
        const rows = source.slice(0, offset).split(/\r\n?|\n/u);
        const column = rows.at(-1)?.length;

        return decodedMappings(trace).reduce(
          (count, line) =>
            count +
            line.filter(
              (segment) =>
                segment.length >= 4 &&
                segment[1] === indices[0] &&
                segment[2] === rows.length - 1 &&
                segment[3] === column,
            ).length,
          0,
        );
      });

      missing.push(role + " source/start/end counts " + [indices.length, ...counts].join("/"));
    }

    expect(
      observedStartupToken(fields, source, span, captured.emittedCode, value + "!"),
    ).toBeUndefined();
    expect(
      observedStartupToken({ ...fields, mappings: "" }, source, span, captured.emittedCode, value),
    ).toBeUndefined();
  }

  expect(missing).toStrictEqual([]);

  const originalMap = result.map;

  expect(Reflect.set(result, "map", structuredClone(originalMap))).toBe(true);
  expect(readEmittedAnalysisReferenceSource(analysis, result)).toBeUndefined();
  expect(Reflect.set(result, "map", originalMap)).toBe(true);
  expect(readEmittedAnalysisReferenceSource(analysis, result)).toBe(captured);
  expect(Reflect.set(result, "code", result.code + " ")).toBe(true);
  expect(readEmittedAnalysisReferenceSource(analysis, result)).toBeUndefined();
});

test("erased type imports and repeated browser imports keep distinct source positions", () => {
  const value = "./shared.ts";
  const specifier = JSON.stringify(value);
  const source = [
    "type Shape = typeof import(" + specifier + ");",
    'export const label = "🪐"; export const first = () => import(' + specifier + ");",
    "export const second = () => import(" + specifier + ");",
  ].join("\r\n");
  const options = { filename: "loaders.ts", browserTarget: true };
  const analysis = analyzeModule(source, options);
  const result = emitAnalysis(analysis, options);
  const captured = readEmittedAnalysisReferenceSource(analysis, result);

  if (!captured) throw new Error("Missing loader emission");

  const fields = JSON.parse(JSON.stringify(captured.emittedMap));
  const offsets = Array.from(source.matchAll(/"\.\/shared\.ts"/gu), (match) => match.index);

  expect(offsets).toHaveLength(3);

  const [erased, first, second] = offsets.map((start) =>
    observedStartupToken(
      fields,
      source,
      { start, end: start + specifier.length },
      captured.emittedCode,
      value,
    ),
  );

  expect(erased).toBeUndefined();

  if (!first || !second) throw new Error("Missing separate runtime imports");

  expect(first.end).toBeLessThan(second.start);
  expect(captured.emittedCode.slice(first.start, first.end)).toBe(specifier);
  expect(captured.emittedCode.slice(second.start, second.end)).toBe(specifier);
});

test("startup token maps need a unique pair of coordinates across UTF-16 and CRLF", () => {
  const prefix = "🪐 ";
  const value = "a🪐b";
  const quoted = JSON.stringify(value);
  const authored = "first\r\n" + prefix + quoted;
  const start = authored.length - quoted.length;
  const span = { start, end: authored.length };
  const emitted = prefix + quoted + "\r\n" + quoted;
  const column = prefix.length;
  const end = column + quoted.length;

  function project(mappings: SourceMapSegment[][]) {
    const trace = new TraceMap({
      version: 3,
      names: [],
      sources: ["source.ts"],
      sourcesContent: [authored],
      mappings,
    });

    return observedStartupToken(
      {
        version: 3,
        sources: trace.sources,
        sourcesContent: trace.sourcesContent,
        mappings: encodedMappings(trace),
      },
      authored,
      span,
      emitted,
      value,
    );
  }

  const left: SourceMapSegment = [column, 0, 1, column];
  const right: SourceMapSegment = [end, 0, 1, end];

  expect(project([[left, right]])).toEqual({ start: column, end });
  expect(project([[left]])).toBeUndefined();
  expect(project([[right]])).toBeUndefined();
  expect(project([[left, right], [[0, 0, 1, column]]])).toBeUndefined();
  expect(project([[left, right], [[quoted.length, 0, 1, end]]])).toBeUndefined();
  expect(project([[[1, 0, 1, column], right]])).toBeUndefined();
  expect(project([[left, [end + 1, 0, 1, end]]])).toBeUndefined();
});

test("browser bindings keep the linked root when a re-export selects its real declaration", async () => {
  const workspace = await mkdtemp(join(realpathSync.native(tmpdir()), "hesperia-linked-"));
  const root = join(workspace, "app");
  const physical = join(workspace, "packages", "linked");
  const alias = join(workspace, "node_modules", "linked");
  const filename = join(root, "entry.ts");
  const source = [
    'import type { Label } from "linked/client";',
    'import type { Label as Route } from "linked/routing";',
    "export type Pair = [Label, Route];",
  ].join("\n");
  const client = join(alias, "dist/client.d.ts");
  const route = join(alias, "dist/routing/index.d.ts");
  const declaration = "export type Label = string; export declare const label: Label;";
  const additionalFiles = [
    { filename: client, source: 'export { label, type Label } from "./routing/index.js";' },
    { filename: route, source: declaration },
  ];

  try {
    await mkdir(root);
    await mkdir(join(physical, "dist/routing"), { recursive: true });
    await mkdir(join(workspace, "node_modules"));
    const link = process.platform === "win32" ? "junction" : "dir";

    await symlink(physical, alias, link);

    for (const name of ["hesperia", "aeolia"]) {
      await symlink(
        realpathSync(join(import.meta.dir, "../../node_modules", name)),
        join(workspace, "node_modules", name),
        link,
      );
    }

    await writeFile(
      join(physical, "package.json"),
      JSON.stringify({
        name: "linked",
        type: "module",
        version: "1.0.0",
        exports: {
          "./client": { types: "./dist/client.d.ts", default: "./dist/client.js" },
          "./routing": { types: "./dist/routing/index.d.ts", default: "./dist/routing/index.js" },
        },
      }),
    );

    for (const file of additionalFiles) await writeFile(file.filename, file.source);

    const real = realpathSync.native(route);

    expect(normalizeFilename(real)).toBe(
      normalizeFilename(join(physical, "dist/routing/index.d.ts")),
    );

    const other = join(workspace, "other", "linked", "dist", "routing", "index.d.ts");

    const open = async (captureRoute: boolean, input = source, executable = false) => {
      const sources = new Map([[filename, input]]);

      for (const file of additionalFiles) {
        const owner = !captureRoute && file.filename === route ? other : file.filename;

        sources.set(owner, file.source);
        sources.set(realpathSync(owner), file.source);
      }

      const resolution = new ModuleResolver(root, sources, "development");

      if (executable)
        expect(resolution.resolve(filename, "linked/client")).toMatchObject({
          kind: "resolved",
          filename: join(physical, "dist/client.js"),
        });

      const session = await openCheckingProject(
        [{ filename, source: input }],
        requestTypingEvidenceCapture({ root, browserTarget: false, resolution, additionalFiles }),
      );

      return { session, resolution };
    };
    const { session } = await open(true);
    let issued: BrowserModuleBindingsCapture;

    try {
      expect(session.result.diagnostics).toStrictEqual([]);

      const project = session.project;

      if (!project) throw new Error("The checker did not open a project");

      const roots = project.rootFiles.map(normalizeFilename);
      const files = (await project.program.getSourceFileNames()).map(normalizeFilename);

      expect(roots).toContain(normalizeFilename(route));
      expect(files).not.toContain(normalizeFilename(route));
      expect(files).toContain(normalizeFilename(real));

      const result = await captureBrowserModuleBindings({ session });

      if (result.kind !== "complete") throw new Error(JSON.stringify(result.issues));

      issued = result.capture;

      const read = await readIssuedBrowserModuleBindings(session, issued);

      if (read.kind !== "complete") throw new Error(JSON.stringify(read.issues));

      const observed = read.evidence.roots.map((row) => normalizeFilename(row.filename));
      const population = read.evidence.programPopulation.map((row) =>
        normalizeFilename(row.filename),
      );

      expect(observed.toSorted()).toEqual(roots.toSorted());
      expect(population.toSorted()).toEqual(files.toSorted());

      const digest = "sha256-" + createHash("sha256").update(declaration).digest("hex");
      const rows = read.evidence.roots.filter(
        (row) => normalizeFilename(row.filename) === normalizeFilename(route),
      );

      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        owner: "additional-file",
        sourceDigest: digest,
        programSourceDigest: digest,
      });
      expect(normalizeFilename(rows[0]!.programFilename!)).toBe(normalizeFilename(real));

      const exports = read.evidence.requests.filter(
        (row) => row.request.specifier === "./routing/index.js",
      );

      expect(exports).toHaveLength(1);

      const reexport = exports[0]!;
      const clientRoot = read.evidence.roots.find(
        (row) => normalizeFilename(row.filename) === normalizeFilename(client),
      );

      expect(clientRoot?.owner).toBe("additional-file");

      const checkedClient = normalizeFilename(clientRoot!.programFilename!);
      const realClient = normalizeFilename(realpathSync.native(client));
      const importer = read.evidence.programPopulation.find(
        (row) => normalizeFilename(row.filename) === checkedClient,
      );

      expect(realClient).toBe(normalizeFilename(join(physical, "dist/client.d.ts")));
      expect([normalizeFilename(client), realClient]).toContain(checkedClient);
      expect(importer?.isDeclarationFile).toBe(true);
      expect(normalizeFilename(reexport.importer.filename)).toBe(checkedClient);
      expect(reexport.request.typeOnly).toBe(false);
      expect(reexport.declarations).toHaveLength(1);
      expect(reexport.declarations[0]!.sourceDigest).toBe(digest);
      expect(reexport.edge).toBeUndefined();
      expect(reexport.selectedSource).toBeUndefined();
    } finally {
      await session.dispose();
    }

    expect((await readIssuedBrowserModuleBindings(session, issued)).kind).toBe("unproved");

    await mkdir(dirname(other), { recursive: true });
    await writeFile(other, declaration);

    const { session: missing, resolution } = await open(false);

    try {
      expect(missing.result.diagnostics).toStrictEqual([]);
      expect((await readIssuedBrowserModuleBindings(missing, issued)).kind).toBe("unproved");

      const otherPath = normalizeFilename(realpathSync.native(other));
      const captured = resolution.capturedPathIdentity(other);

      expect(otherPath).not.toBe(normalizeFilename(real));
      expect(captured && normalizeFilename(captured.canonicalPath)).toBe(otherPath);

      const refused = await captureBrowserModuleBindings({ session: missing });

      if (refused.kind !== "unproved") throw new Error("Accepted an uncaptured alias");

      expect(resolution.capturedPathIdentity(route)).toBeUndefined();
      expect(resolution.capturedPathIdentity(real)).toBeUndefined();
      expect(refused.issues).toContainEqual(
        expect.objectContaining({ code: "BROWSER_GRAPH_INCOMPLETE", filename: route }),
      );
    } finally {
      await missing.dispose();
    }

    await writeFile(join(physical, "dist/client.js"), 'export const label = "runtime";');

    const { session: linked } = await open(
      true,
      source + '\nexport { label } from "linked/client";',
      true,
    );

    try {
      expect(linked.result.diagnostics).toStrictEqual([]);

      const observed = await captureBrowserModuleBindings({ session: linked });

      if (observed.kind !== "complete") throw new Error(JSON.stringify(observed.issues));

      const read = await readIssuedBrowserModuleBindings(linked, observed.capture);

      if (read.kind !== "complete") throw new Error(JSON.stringify(read.issues));

      expect(
        read.evidence.executableModules.map((row) => normalizeFilename(row.filename)),
      ).toStrictEqual([normalizeFilename(join(physical, "dist/client.js"))]);
      expect(await retainBrowserModuleBindings(linked, observed.capture)).toBe(true);
    } finally {
      await linked.dispose();
    }

    const { session: runtime } = await open(
      true,
      source + '\nexport { label } from "linked/client";',
    );

    try {
      expect(runtime.result.diagnostics).toStrictEqual([]);

      const refused = await captureBrowserModuleBindings({ session: runtime });

      if (refused.kind !== "unproved") throw new Error("Accepted a missing runtime edge");

      expect(refused.issues).toContainEqual(
        expect.objectContaining({
          code: "RESOLUTION_EDGE_NOT_CAPTURED",
          specifier: "linked/client",
        }),
      );
    } finally {
      await runtime.dispose();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("browser bindings retain the selected executable package graph separately from its declarations", async () => {
  const workspace = await mkdtemp(join(realpathSync.native(tmpdir()), "hesperia-browser-exports-"));
  const root = join(workspace, "app");
  const folder = join(workspace, "node_modules", "selected");
  const filename = join(root, "entry.ts");
  const source = 'import { label } from "selected/client"; export const output = label;';
  const client = join(folder, "client.js");
  const route = join(folder, "route.js");
  const declaration = join(folder, "client.d.ts");
  const reexport = 'export { label } from "./route.js";';
  const value = 'export const label = "actual";';
  const open = async (complete: boolean) => {
    const resolution = new ModuleResolver(root, new Map([[filename, source]]), "development");

    expect(resolution.resolve(filename, "selected/client")).toMatchObject({
      kind: "resolved",
      filename: client,
    });

    if (complete)
      expect(resolution.resolve(client, "./route.js")).toMatchObject({
        kind: "resolved",
        filename: route,
      });

    const session = await openCheckingProject(
      [{ filename, source }],
      requestTypingEvidenceCapture({ root, browserTarget: false, resolution }),
    );

    return { session, resolution };
  };

  try {
    await mkdir(root);
    await mkdir(folder, { recursive: true });

    for (const name of ["hesperia", "aeolia"]) {
      await symlink(
        realpathSync(join(import.meta.dir, "../../node_modules", name)),
        join(workspace, "node_modules", name),
        process.platform === "win32" ? "junction" : "dir",
      );
    }

    await writeFile(
      join(folder, "package.json"),
      JSON.stringify({
        name: "selected",
        type: "module",
        version: "1.0.0",
        exports: {
          "./client": {
            types: "./client.d.ts",
            development: { import: "./client.js" },
            default: "./same-bytes.js",
          },
        },
      }),
    );

    const types = "export declare const label: string;";

    await writeFile(declaration, types);
    await writeFile(client, reexport);
    await writeFile(join(folder, "same-bytes.js"), reexport);
    await writeFile(route, value);

    const { session, resolution } = await open(true);

    try {
      expect(session.result.diagnostics).toStrictEqual([]);

      const project = session.project;

      if (!project) throw new Error("The checker did not open a project");

      const checked = (await project.program.getSourceFileNames()).map(normalizeFilename);

      expect(checked).toContain(normalizeFilename(declaration));
      expect(checked).not.toContain(normalizeFilename(client));
      expect(checked).not.toContain(normalizeFilename(route));

      const result = await captureBrowserModuleBindings({ session });

      if (result.kind !== "complete") throw new Error(JSON.stringify(result.issues));

      const read = await readIssuedBrowserModuleBindings(session, result.capture);

      if (read.kind !== "complete") throw new Error(JSON.stringify(read.issues));

      const { executableModules, programPopulation } = read.evidence;
      const files = programPopulation.map((row) => normalizeFilename(row.filename));

      expect(files).toContain(normalizeFilename(declaration));
      expect(files).not.toContain(normalizeFilename(client));
      expect(files).not.toContain(normalizeFilename(route));
      expect(executableModules.map((row) => row.filename)).toStrictEqual([client, route]);
      expect(executableModules[0]!.requests).toStrictEqual([
        {
          kind: "re-export",
          start: 0,
          end: reexport.length,
          textDigest: "sha256-" + createHash("sha256").update(reexport).digest("hex"),
          specifier: "./route.js",
          target: route,
          digest: "sha256-" + createHash("sha256").update(value).digest("hex"),
        },
      ]);
      expect(executableModules[1]!.requests).toStrictEqual([]);
      expect(await retainBrowserModuleBindings(session, result.capture)).toBe(true);
      expect(await retainBrowserModuleBindings(session, result.capture)).toBe(false);
      expect(resolution.resolve(client, "./same-bytes.js").kind).toBe("resolved");
      expect((await readIssuedBrowserModuleBindings(session, result.capture)).kind).toBe(
        "unproved",
      );
    } finally {
      await session.dispose();
    }

    const { session: incomplete, resolution: partial } = await open(false);

    try {
      expect(incomplete.result.diagnostics).toStrictEqual([]);
      expect(partial.capturedRequestEdge(client, "./route.js")).toBeUndefined();

      const refused = await captureBrowserModuleBindings({ session: incomplete });

      if (refused.kind !== "unproved") throw new Error("Accepted an incomplete executable graph");

      expect(refused.issues).toContainEqual(
        expect.objectContaining({ code: "PROGRAM_SOURCE_MISSING", specifier: "selected/client" }),
      );
      expect(partial.capturedRequestEdge(client, "./route.js")).toBeUndefined();
    } finally {
      await incomplete.dispose();
    }

    await writeFile(route, value + '\nglobalThis["require"]("./same-bytes.js");');

    const { session: hidden } = await open(true);

    try {
      expect(hidden.result.diagnostics).toStrictEqual([]);

      const refused = await captureBrowserModuleBindings({ session: hidden });

      if (refused.kind !== "unproved") throw new Error("Accepted an untracked runtime request");

      expect(refused.issues).toContainEqual(
        expect.objectContaining({ code: "PROGRAM_SOURCE_MISSING", specifier: "selected/client" }),
      );
    } finally {
      await hidden.dispose();
    }

    await writeFile(route, value);

    const otherFolder = join(root, "other/node_modules/selected");
    const other = join(otherFolder, "client.d.ts");

    await mkdir(otherFolder, { recursive: true });
    await writeFile(
      join(otherFolder, "package.json"),
      await readFile(join(folder, "package.json")),
    );
    await writeFile(other, types);
    await writeFile(
      join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ESNext",
          module: "ESNext",
          moduleResolution: "Bundler",
          types: [],
          skipLibCheck: true,
          paths: { "selected/client": ["./other/node_modules/selected/client.d.ts"] },
        },
      }),
    );

    const { session: wrong } = await open(true);

    try {
      expect(wrong.result.diagnostics).toStrictEqual([]);

      const project = wrong.project;

      if (!project) throw new Error("The checker did not open a project");

      const checked = (await project.program.getSourceFileNames()).map(normalizeFilename);

      expect(checked).toContain(normalizeFilename(other));
      expect(checked).not.toContain(normalizeFilename(declaration));
      expect(normalizeFilename(realpathSync.native(other))).not.toBe(
        normalizeFilename(realpathSync.native(declaration)),
      );

      const refused = await captureBrowserModuleBindings({ session: wrong });

      if (refused.kind !== "unproved") throw new Error("Accepted another package's declaration");

      expect(refused.issues).toContainEqual(
        expect.objectContaining({
          code: "PROGRAM_SOURCE_MISSING",
          filename: client,
          specifier: "selected/client",
        }),
      );
    } finally {
      await wrong.dispose();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("browser bindings retain the checked Page alias instead of the public default", async () => {
  const root = join(import.meta.dir, "../..");
  const filename = join(root, "src/routes/+page.tsx");
  const source = [
    'import type { Page } from "hesperia";',
    "function Screen(props: Page.Props) { return <main>{Object.keys(props.params).length}</main>; }",
    "export { Screen as default };",
  ].join("\n");
  const modules = [{ filename, source }];
  const resolution = new ModuleResolver(root, new Map([[filename, source]]), "development");
  const session = await openCheckingProject(
    modules,
    requestTypingEvidenceCapture({ root, browserTarget: false, resolution }),
  );
  let capture: BrowserModuleBindingsCapture;

  try {
    expect(session.result.diagnostics).toStrictEqual([]);

    const standalone = generatePageDeclarations(modules, { root }).declaration;
    const checked = await session.project?.program.getSourceFile(standalone.filename);

    if (!checked) throw new Error("The actual Program has no Page declaration");

    expect(checked.text).toContain("__hesperia_authored_static_page_props_");
    expect(checked.text).not.toBe(standalone.source);

    const digest = "sha256-" + createHash("sha256").update(checked.text).digest("hex");
    const result = await captureBrowserModuleBindings({ session });

    if (result.kind !== "complete") throw new Error(JSON.stringify(result.issues));

    const read = await readIssuedBrowserModuleBindings(session, result.capture);

    if (read.kind !== "complete") throw new Error(JSON.stringify(read.issues));

    expect(read.evidence.roots.filter((row) => row.sourceDigest === digest)).toEqual([
      expect.objectContaining({ owner: "compiler-generated", programSourceDigest: digest }),
    ]);
    expect(await retainBrowserModuleBindings(session, { ...result.capture })).toBe(false);
    expect(await retainBrowserModuleBindings(session, result.capture)).toBe(true);

    capture = result.capture;
  } finally {
    await session.dispose();
  }

  expect((await readIssuedBrowserModuleBindings(session, capture)).kind).toBe("unproved");
});

test("checking owns the generated JSX path without claiming supplied declaration paths", async () => {
  const root = join(import.meta.dir, "../..");
  const filename = join(root, "checked-declarations.ts");
  const source = "export const value = 1;";
  const page = join(root, "hesperia.d.ts");
  const jsx = join(root, ".hesperia", "jsx.d.ts");
  const other = join(root, "extra-checking-input.d.ts");
  const supplied = "export type ProjectDeclaration = 1;";
  const resolution = new ModuleResolver(root, new Map([[filename, source]]), "development");
  const before = resolution.forkWithGeneratedSources(new Map(), new Map());
  const session = await openCheckingProject(
    [{ filename, source }],
    requestTypingEvidenceCapture({
      root,
      browserTarget: false,
      resolution,
      additionalFiles: [
        { filename: page, source: supplied },
        { filename: other, source: "export type Extra = 2;" },
      ],
    }),
  );

  try {
    expect(session.result.diagnostics).toStrictEqual([]);
    expect((await session.project?.program.getSourceFile(page))?.text).toBe(supplied);
    expect((await session.project?.program.getSourceFile(other))?.text).toBe(
      "export type Extra = 2;",
    );
    expect(resolution.capturedPathIdentity(jsx)).toBeDefined();
    expect(resolution.capturedPathIdentity(page)).toBeUndefined();
    expect(resolution.capturedPathIdentity(other)).toBeUndefined();
    expect(before.capturedPathIdentity(jsx)).toBeUndefined();
    captureGeneratedDeclarationPaths(session);
    captureGeneratedDeclarationPaths({ ...session });
    expect(resolution.capturedPathIdentity(page)).toBeUndefined();

    const fork = resolution.forkWithGeneratedSources(new Map(), new Map());

    expect(fork.capturedPathIdentity(jsx)).toEqual(resolution.capturedPathIdentity(jsx));
    expect(fork.capturedPathIdentity(page)).toBeUndefined();
    expect(fork.capturedPathIdentity(other)).toBeUndefined();
    expect(resolution.capturedSources.some((item) => item.filename === jsx)).toBe(false);
  } finally {
    await session.dispose();
  }
});

async function declarationAliasFixture(prior: boolean) {
  const parent = await mkdtemp(join(tmpdir(), "hesperia-declaration-alias-"));
  const root = join(parent, "app");
  const physical = join(root, ".hesperia");
  const entry = join(root, "index.ts");
  const source = "export const value = 1;";
  const page = join(root, "hesperia.d.ts");
  const jsx = join(physical, "jsx.d.ts");
  const link = join(parent, "outside");
  const other = join(link, "jsx.d.ts");
  const declaration = "export type Clash = 1;";

  try {
    await mkdir(physical, { recursive: true });
    await writeFile(jsx, declaration);
    await symlink(physical, link, process.platform === "win32" ? "junction" : "dir");

    const resolution = new ModuleResolver(root, new Map([[entry, source]]), "development");
    const open = () =>
      openCheckingProject(
        [{ filename: entry, source }],
        requestTypingEvidenceCapture({ root, browserTarget: false, resolution }),
      );

    if (prior) {
      resolution.resolve(other, "../index.ts");
      expect(resolution.capturedPathIdentity(other)?.canonicalPath).toBe(realpathSync(jsx));

      const failure = await open().then(
        (unexpected) => unexpected.dispose(),
        (error: unknown) => error,
      );

      expect(failure).toBeInstanceOf(TypeError);
      expect(failure).toMatchObject({
        message: "A generated declaration aliases another captured path",
      });
      expect(resolution.capturedPathIdentity(jsx)).toBeUndefined();
      expect(resolution.capturedPathIdentity(page)).toBeUndefined();

      return;
    }

    resolution.resolve(page, "./index.ts");
    resolution.resolve(jsx, "../index.ts");

    const checkpoint = captureWorkerdPreFork(resolution, []);
    const retained = resolution.retainWorkerdGeneratedTables(resolution);
    const early = resolution.forkWithGeneratedSources(new Map(), new Map());

    expect(checkpoint?.current()).toBe(true);
    expect(retained?.()).toBe(true);

    const session = await open();

    try {
      expect(session.result.diagnostics).toStrictEqual([]);
      expect(resolution.capturedPathIdentity(page)).toBeDefined();
      expect(resolution.capturedPathIdentity(jsx)?.canonicalPath).toBe(realpathSync(jsx));
      expect(checkpoint?.current()).toBe(false);
      expect(retained?.()).toBe(false);
      expect(early.retainWorkerdGeneratedTables(resolution)).toBeUndefined();

      const fork = resolution.forkWithGeneratedSources(new Map(), new Map());

      expect(fork.retainWorkerdGeneratedTables(resolution)?.()).toBe(true);

      for (const owner of [resolution, fork]) {
        expect(() => owner.resolve(other, "../index.ts")).toThrow(
          "A captured path aliases a generated declaration",
        );
        expect(owner.capturedPathIdentity(other)).toBeUndefined();
      }
    } finally {
      await session.dispose();
    }
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
}

test("the original resolver and its fork reject a later alias of the generated JSX declaration", () =>
  declarationAliasFixture(false));

test("an earlier alias refuses both generated declarations before either is registered", () =>
  declarationAliasFixture(true));

test("a compatible emission seals matching browser and typing evidence on its mapped output", async () => {
  const root = join(import.meta.dir, "../..");
  const filename = join(root, "managed-evidence.tsx");
  const source = "export function Page() { return <main>Compatible</main>; }";
  const resolution = new ModuleResolver(root, new Map([[filename, source]]), "development");
  const session = await openCheckingProject(
    [{ filename, source }],
    requestTypingEvidenceCapture({ root, browserTarget: false, resolution }),
  );

  try {
    const lookup = await captureBrowserModuleBindings({ session });

    if (lookup.kind !== "complete") throw new Error(JSON.stringify(lookup.issues));

    expect(await retainBrowserModuleBindings(session, lookup.capture)).toBe(true);

    const fork = resolution.forkWithGeneratedSources(new Map(), new Map());
    const compilation = emitCheckingSession(session, {
      browserTarget: true,
      compatible: { identity: "managed-app", revision: "candidate-1" },
      resolution: fork,
      assetAttemptId: "11111111-1111-4111-8111-111111111111",
      deferTypingEvidenceCapture: true,
      captureDeferredTypingEvidence: true,
    });
    const deferred = deferredProjectTypingEvidence(compilation);
    const mapped = { ...compilation, modules: new Map(compilation.modules) };

    expect(compilation.checking.diagnostics).toStrictEqual([]);

    if (!deferred) throw new Error("Expected deferred compatible emission");

    expect(registerMappedProjectCompilation(compilation, mapped)).toBe(true);
    expect(finalizeDeferredProjectTypingEvidence(deferred, mapped)).toBe(true);

    const evidence = issuedProjectTypingEvidence(compilation);
    const analyzed = evidence?.browserModuleBindings?.analyses.find(
      (row) => row.filename === filename,
    );

    if (analyzed?.kind !== "analyzed") throw new Error("Lost browser analysis at emission");

    const capsule = evidence?.queryCapsules?.modules.find((row) => row.filename === filename);

    expect(capsule?.analysisFingerprint).toMatch(/^sha256-[0-9a-f]{64}$/u);
    expect(capsule?.checkedAnalysisFingerprint).toBe(analyzed.fingerprint);
    expect(capsule?.sourceDigest).toBe(analyzed.sourceDigest);
    expect(capsule?.queries.map((query) => query.state)).toStrictEqual(["no-parameter"]);
    expect(issuedProjectTypingEvidence(mapped)).toBe(evidence);
  } finally {
    await session.dispose();
  }
});

test("the managed raw emission retains only its own generated browser fork", async () => {
  const root = join(import.meta.dir, "../..");
  const filename = join(root, "managed-fork.tsx");
  const source = "export function Page() { return <main>Fork</main>; }";
  const rows = new Map([[filename, source]]);
  const resolution = new ModuleResolver(root, rows, "development");
  const session = await openCheckingProject(
    [{ filename, source }],
    requestTypingEvidenceCapture({ root, browserTarget: false, resolution }),
  );

  const fork = resolution.forkWithGeneratedSources(new Map(), new Map());
  const sibling = resolution.forkWithGeneratedSources(new Map(), new Map());
  const attempt = "11111111-1111-4111-8111-111111111111";
  let compilation: ReturnType<typeof emitCheckingSession>;

  try {
    const lookup = await captureBrowserModuleBindings({ session });

    if (lookup.kind !== "complete") throw new Error(JSON.stringify(lookup.issues));

    expect(await retainBrowserModuleBindings(session, lookup.capture)).toBe(true);

    compilation = emitCheckingSession(session, {
      browserTarget: true,
      resolution: fork,
      assetAttemptId: attempt,
      deferTypingEvidenceCapture: true,
      captureDeferredTypingEvidence: true,
    });
    const mapped = {
      ...compilation,
      modules: new Map(
        [...compilation.modules].map(
          ([name, output]) =>
            [name, { ...output, diagnostics: [...output.diagnostics], map: output.map }] as const,
        ),
      ),
    };
    const deferred = deferredProjectTypingEvidence(compilation);

    expect(compilation.checking.diagnostics).toStrictEqual([]);
    if (!deferred) throw new Error("Expected a real deferred browser emission");

    expect(readBrowserCompilationResolution(compilation, fork)).toBeUndefined();
    expect(inspectBrowserCompilationResolution(compilation, fork)).toBe(
      "missing mapped projection",
    );
    expect(registerMappedProjectCompilation(compilation, mapped)).toBe(true);
    expect(inspectBrowserCompilationResolution(compilation, fork)).toBe("pending typing seal");
    expect(finalizeDeferredProjectTypingEvidence(deferred, mapped)).toBe(true);

    const evidence = issuedProjectTypingEvidence(compilation);
    const analyzed = evidence?.browserModuleBindings?.analyses.find(
      (row) => row.filename === filename && row.kind === "analyzed",
    );

    if (analyzed?.kind !== "analyzed") throw new Error("Lost browser analysis at emission");

    expect(evidence?.queryCapsules).toBeUndefined();
    expect(issuedProjectTypingEvidence(mapped)).toBe(evidence);
    expect(readBrowserCompilationResolution(compilation, sibling)).toBeUndefined();
    expect(readBrowserCompilationResolution(mapped, fork)).toBeUndefined();
    expect(readBrowserCompilationResolution({ ...compilation }, fork)).toBeUndefined();
    expect(readBrowserCompilationResolution(compilation, fork, "other")).toBeUndefined();
    expect(readBrowserCompilationResolution(compilation, resolution)?.mode).toBe("development");
    expect(readBrowserCompilationResolution(compilation, fork, attempt)?.mode).toBe("development");
    expect(
      readBrowserCompilationResolution(
        compilation,
        fork.forkWithGeneratedSources(new Map(), new Map()),
      ),
    ).toBeUndefined();
  } finally {
    await session.dispose();
  }

  const startup = fork.captureGeneratedSource(
    join(root, ".hesperia/generated/startup.js"),
    "export const ready = true;",
  );
  const snapshot = readBrowserCompilationResolution(compilation, fork, attempt);

  expect(snapshot?.sources.find((row) => row.filename === startup.filename)).toStrictEqual(startup);
  expect(inspectBrowserCompilationResolution(compilation, sibling)).toBe(
    "unregistered generated resolver",
  );
  expect(inspectBrowserCompilationResolution({ ...compilation }, fork)).toBe(
    "unregistered emission",
  );
  expect(inspectBrowserCompilationResolution(compilation, fork, "other")).toBe(
    "different emission attempt",
  );
  expect(readBrowserCompilationResolution(compilation, sibling, attempt)).toBeUndefined();
  expect(readBrowserCompilationResolution({ ...compilation }, fork, attempt)).toBeUndefined();

  const output = compilation.modules.get(filename);

  if (!output) throw new Error("Missing original module");

  expect(Reflect.set(output, "code", output.code + " ")).toBe(true);
  expect(readBrowserCompilationResolution(compilation, fork, attempt)).toBeUndefined();
  expect(inspectBrowserCompilationResolution(compilation, fork)).toBe("stale typing evidence");
});

test("an authored copy of the managed loader still has two unproved imports", () => {
  const filename = "startup.js";
  const source = [
    "export function start(definitionsURL, __rewriteRelativeImportExtension) {",
    "  const first = import(definitionsURL.href);",
    "  return [first, import(__rewriteRelativeImportExtension(definitionsURL.href, true))];",
    "}",
  ].join("\n");
  const diagnostics = analyzeBrowserCapabilities([{ filename, source }], ".", undefined, [
    filename,
  ]);

  expect(diagnostics.map((item) => item.code)).toStrictEqual([
    "HES-CAPABILITY-DYNAMIC",
    "HES-CAPABILITY-DYNAMIC",
  ]);
});

test("deferred browser projection retains declarations without expecting declaration output", async () => {
  const root = join(import.meta.dir, "../..");
  const page = {
    filename: join(root, "deferred-styles.tsx"),
    source: [
      'const label: DeferredStyleLabel = { text: "Styled" };',
      "export function Page() { return <main>{label.text}</main>; }",
    ].join("\n"),
  };
  const theme = {
    filename: join(root, "deferred-theme.ts"),
    source: 'export const theme: DeferredThemeName = "light";',
  };
  const declarations = [
    {
      filename: join(root, "deferred-styles.d.ts"),
      source: 'interface DeferredStyleLabel { readonly text: "Styled"; }\n',
    },
    {
      filename: join(root, "deferred-theme.d.mts"),
      source: 'export {};\ndeclare global { type DeferredThemeName = "light"; }\n',
    },
  ];
  const modules = [page, ...declarations, theme];
  const resolution = new ModuleResolver(
    root,
    new Map(modules.map(({ filename, source }) => [filename, source])),
    "development",
  );
  const session = await openCheckingProject(
    modules,
    requestTypingEvidenceCapture({
      root,
      browserTarget: false,
      resolution,
      checkingRoots: declarations,
    }),
  );

  try {
    const compilation = emitCheckingSession(session, {
      browserTarget: true,
      resolution,
      deferTypingEvidenceCapture: true,
      captureDeferredTypingEvidence: true,
    });
    const deferred = deferredProjectTypingEvidence(compilation);
    const checkingInputs = compilation.checking.checkingInputs;

    expect(compilation.checking.diagnostics).toStrictEqual([]);
    expect([...compilation.modules.keys()]).toEqual([page.filename, theme.filename]);

    if (!deferred) throw new Error("Expected an authentic deferred emission");

    const retainedDeclarations = declarations.map((declaration) => {
      const input = checkingInputs.find(
        (file) => normalizeFilename(file.filename) === normalizeFilename(declaration.filename),
      );

      if (!input) throw new Error("Expected the original checked declaration");

      expect(input.source).toBe(declaration.source);

      return { declaration, input };
    });
    const checked = compilation.checking.modules.map((module) => ({
      ...module,
      diagnostics: [...module.diagnostics],
    }));
    const mapped = {
      ...compilation,
      checking: {
        ...compilation.checking,
        modules: checked,
        diagnostics: checked.flatMap((module) => module.diagnostics),
      },
      modules: new Map(
        [...compilation.modules].map(
          ([name, output]) =>
            [name, { ...output, diagnostics: [...output.diagnostics], map: output.map }] as const,
        ),
      ),
    };
    const themeOutput = mapped.modules.get(theme.filename);

    if (!themeOutput) throw new Error("Expected the second executable output");

    const missing = new Map(mapped.modules);
    const replaced = new Map(mapped.modules).set(page.filename, themeOutput);
    const reordered = new Map([...mapped.modules].reverse());

    expect(missing.delete(page.filename)).toBe(true);

    for (const outputs of [missing, replaced, reordered]) {
      expect(registerMappedProjectCompilation(compilation, { ...mapped, modules: outputs })).toBe(
        false,
      );
    }

    for (const { input } of retainedDeclarations) {
      const changedSource = input.source + "\n// changed declaration bytes\n";
      const changedInput = {
        ...input,
        source: changedSource,
        digest: "sha256-" + createHash("sha256").update(changedSource).digest("hex"),
      };
      const changedInputs = checkingInputs.map((file) => (file === input ? changedInput : file));
      const changedProjection = {
        ...mapped,
        checking: { ...mapped.checking, checkingInputs: changedInputs },
      };

      try {
        expect(Reflect.set(compilation.checking, "checkingInputs", changedInputs)).toBe(true);
        expect(registerMappedProjectCompilation(compilation, changedProjection)).toBe(false);
      } finally {
        Reflect.set(compilation.checking, "checkingInputs", checkingInputs);
      }
    }

    expect(issuedProjectTypingEvidence(compilation)).toBeUndefined();
    expect(registerMappedProjectCompilation(compilation, mapped)).toBe(true);
    expect(finalizeDeferredProjectTypingEvidence(deferred, mapped)).toBe(true);

    const evidence = issuedProjectTypingEvidence(compilation);

    expect(evidence).toMatchObject({ modulePopulationJoin: true });

    for (const { declaration, input } of retainedDeclarations) {
      expect(
        evidence?.modules.find((module) => module.filename === declaration.filename),
      ).toMatchObject({
        sourceDigest: input.digest,
        checkingAnalysisAvailable: false,
        emittedModuleAvailable: false,
      });
    }

    expect(issuedProjectTypingEvidence(mapped)).toBe(evidence);
    expect(issuedNativeMarkupContextEvidence(compilation)).toBeUndefined();
  } finally {
    await session.dispose();
  }
});

test("a changed projection consumes the deferred typing handle without issuing evidence", async () => {
  const filename = "deferred-typing.tsx";
  const source = "export function Page() { return <main>Deferred</main>; }";
  const session = await openCheckingProject(
    [{ filename, source }],
    requestTypingEvidenceCapture({ root: join(import.meta.dir, "../..") }),
  );

  try {
    const compilation = emitCheckingSession(session, {
      browserTarget: true,
      styleRuntimeModule: "hesperia:style-plan:deferred",
      styledEntryIds: new Set([filename]),
      deferTypingEvidenceCapture: true,
      captureDeferredTypingEvidence: true,
    });
    const deferred = deferredProjectTypingEvidence(compilation);
    const output = compilation.modules.get(filename);

    if (!deferred || !output) throw new Error("Expected a deferred checked emission");

    expect(compilation.checking.diagnostics).toStrictEqual([]);
    expect(output.code).toContain("hesperia:style-plan:deferred");

    const projected = { ...output };
    const mapped = { ...compilation, modules: new Map([[filename, projected]]) };

    expect(registerMappedProjectCompilation(compilation, mapped)).toBe(true);
    projected.code += "\n// changed before sealing";
    expect(finalizeDeferredProjectTypingEvidence(deferred, mapped)).toBe(false);
    expect(issuedProjectTypingEvidence(compilation)).toBeUndefined();
    expect(issuedProjectTypingEvidence(mapped)).toBeUndefined();

    projected.code = output.code;
    expect(deferredProjectTypingEvidence(compilation)).toBeUndefined();
    expect(finalizeDeferredProjectTypingEvidence(deferred, mapped)).toBe(false);
    expect(registerMappedProjectCompilation(compilation, mapped)).toBe(false);
    expect(issuedProjectTypingEvidence(mapped)).toBeUndefined();
  } finally {
    await session.dispose();
  }
});

test("paired checking abandons the Program inventory when the other session closes", async () => {
  const root = join(import.meta.dir, "../..");
  const files = [{ filename: "paired-inventory.ts", source: "export const value = 1;" }];
  const browser = await openCheckingProject(
    files,
    requestTypingEvidenceCapture({ root, browserTarget: true }),
  );
  let native: Awaited<ReturnType<typeof openCheckingProject>> | undefined;

  try {
    native = await openCheckingProject(
      files,
      requestTypingEvidenceCapture({ root, browserTarget: false }),
    );

    expect(currentLiveTypingInput(browser).environment.sourceFiles.length).toBeGreaterThan(0);
    expect(currentLiveTypingInput(native).environment.sourceFiles.length).toBeGreaterThan(0);

    const capture = finalizeCheckingSessionTypingInputCapturePair(browser, native);

    await Promise.all([capture, native.dispose()]);

    const remaining = currentLiveTypingInput(browser).environment;

    expect(remaining.state).toBe("incomplete-capture");
    expect(remaining.gaps).toContain("final-program-owner-changed");
    expect(remaining.gaps).toContain("final-program-inventory-abandoned");
    expect(readLiveTypingInputCapture(native)).toBeUndefined();
  } finally {
    await Promise.all([browser.dispose(), native?.dispose()]);
  }
});

test("typing host snapshots isolate appended rows and keep late and delegated reads visible", () => {
  const host = new TypingHostObservationRecorder();
  const files = ["one.ts"];

  host.record({
    operation: "getAccessibleEntries",
    path: "/app",
    result: { files, directories: [] },
  });

  const initial = host.snapshot();

  files.push("two.ts");
  expect(initial.observations[0]?.result).toStrictEqual({ files: ["one.ts"], directories: [] });
  expect(Object.isFrozen(initial.observations)).toBe(true);
  expect(Object.isFrozen(initial.observations[0]?.result)).toBe(true);
  expect(host.snapshot().observations).toBe(initial.observations);

  host.record({ operation: "fileExists", path: "/app/two.ts", result: true });

  const complete = host.snapshot();

  expect(initial.observations).toHaveLength(1);
  expect(complete.observations).toHaveLength(2);
  expect(complete.observations[0]).toBe(initial.observations[0]);
  expect(complete.observations[1]?.result).toBe(true);
  host.close();
  expect(host.ownsClosedObservations(complete.observations)).toBe(true);
  expect(host.ownsClosedObservations(initial.observations)).toBe(false);
  host.record({ operation: "fileExists", path: "/app/three.ts", result: false });
  expect(complete.lateObservation).toBe(false);
  expect(host.snapshot().lateObservation).toBe(true);
  expect(host.snapshot().observations).toHaveLength(2);
  expect(host.ownsClosedObservations(complete.observations)).toBe(false);

  const delegated = new TypingHostObservationRecorder();
  const empty = delegated.snapshot();

  delegated.record({ operation: "readFile", path: "/app/one.ts", result: undefined });
  delegated.close();
  expect(empty.delegated).toBe(false);
  expect(empty.observations).toHaveLength(0);
  expect(delegated.snapshot().delegated).toBe(true);
  expect(delegated.ownsClosedObservations(delegated.snapshot().observations)).toBe(false);
});

test("checking snapshots preserve ordered input ownership across SDK and project reads", () => {
  const root = join(import.meta.dir, "snapshot-inputs");
  const first = join(root, "app.tsx");
  const second = join(root, "node_modules/library/index.d.ts");
  const snapshot = new CheckingInputSnapshot(new Map());

  snapshot.capture(first, "first");

  const baseline = snapshot.captured;

  expect(Object.isFrozen(baseline)).toBe(true);
  expect(Object.isFrozen(baseline[0])).toBe(true);
  expect(snapshot.ownsCaptured(baseline)).toBe(true);
  expect(snapshot.captured).not.toBe(baseline);

  snapshot.capture(join(root, "node_modules/typescript/lib/lib.d.ts"), "lib");
  snapshot.capture(join(root, "node_modules/@typescript/typescript-win32-x64/lib.d.ts"), "native");
  snapshot.capture(first, "replacement");

  expect(snapshot.ownsCaptured(baseline)).toBe(true);
  expect(snapshot.captured[0]).toBe(baseline[0]);
  expect(snapshot.readFile(first)).toBe("first");

  snapshot.capture(second, "second");

  const next = snapshot.captured;

  expect(next.map((input) => input.filename)).toStrictEqual([first, second]);
  expect(next[0]).toBe(baseline[0]);
  expect(snapshot.ownsCaptured(next)).toBe(true);
  expect(snapshot.ownsCaptured(baseline)).toBe(false);
  expect(snapshot.ownsCaptured([...next])).toBe(false);
  expect(snapshot.ownsCaptured(Object.freeze([...next].reverse()))).toBe(false);
  expect(snapshot.ownsCaptured(Object.freeze(next.map((row) => ({ ...row }))))).toBe(false);

  const other = new CheckingInputSnapshot(new Map());

  other.capture(first, "first");
  other.capture(second, "second");
  expect(other.ownsCaptured(next)).toBe(false);
});

test("captures a declaration on first existence check and keeps its bytes immutable", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-checking-inputs-"));
  const physicalRoot = join(root, "physical");
  const aliasRoot = join(root, "alias");
  const declaration = join(physicalRoot, "node_modules/replacement/types/api.d.ts");
  const aliasedDeclaration = join(aliasRoot, "node_modules/replacement/types/api.d.ts");

  try {
    await mkdir(physicalRoot);
    await symlink(physicalRoot, aliasRoot, process.platform === "win32" ? "junction" : "dir");
    await mkdir(join(physicalRoot, "node_modules/replacement/types"), { recursive: true });

    await writeFile(declaration, "export declare const label: string;", { encoding: "utf8" });

    const snapshot = new CheckingInputSnapshot(new Map());

    expect(snapshot.fileExists(declaration)).toBe(true);

    expect(snapshot.captured).toHaveLength(1);

    const captured = snapshot.captured[0]!;

    expect(captured.filename).toBe(declaration);

    expect(captured.source).toContain("label: string");

    await writeFile(declaration, "export declare const label: number;", { encoding: "utf8" });

    expect(snapshot.readFile(declaration)).toBe(captured.source);

    expect(snapshot.readFile(aliasedDeclaration)).toBe(captured.source);

    expect(snapshot.captured[0]!.digest).toBe(captured.digest);

    await rm(declaration);

    expect(snapshot.fileExists(declaration)).toBe(true);

    expect(snapshot.fileExists(aliasedDeclaration)).toBe(true);

    expect(snapshot.readFile(declaration)).toBe(captured.source);

    expect(snapshot.readFile(aliasedDeclaration)).toBe(captured.source);

    const virtual = new CheckingInputSnapshot(
      new Map([
        [normalizeFilename(aliasedDeclaration), "virtual alias source"],
        [normalizeFilename(declaration), "virtual physical source"],
      ]),
    );

    expect(virtual.readFile(declaration)).toBe("virtual physical source");

    expect(virtual.readFile(aliasedDeclaration)).toBe("virtual alias source");

    const lateFiles = new Map<string, string>();
    const lateVirtual = new CheckingInputSnapshot(lateFiles);

    lateFiles.set(normalizeFilename(aliasedDeclaration), "virtual alias source added later");

    expect(lateVirtual.readFile(declaration)).toBe("virtual alias source added later");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("checking keeps a missing leaf while resolving new siblings through a later link", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-checking-inputs-"));
  const target = join(root, "target");
  const link = join(root, "later");
  const first = join(link, "types", "first.d.ts");
  const second = join(link, "types", "second.d.ts");
  const physical = join(target, "types", "second.d.ts");

  try {
    const snapshot = new CheckingInputSnapshot(new Map());

    expect(snapshot.fileExists(first)).toBe(false);
    await mkdir(join(target, "types"), { recursive: true });
    await writeFile(join(target, "types", "first.d.ts"), "export type First = 1;");
    await writeFile(physical, "export type Second = 2;");
    expect(snapshot.fileExists(physical)).toBe(true);
    await writeFile(physical, "export type Second = 3;");
    await symlink(target, link, process.platform === "win32" ? "junction" : "dir");

    expect(snapshot.fileExists(first)).toBe(false);
    expect(snapshot.readFile(first)).toBeNull();
    expect(snapshot.fileExists(second)).toBe(true);
    expect(snapshot.readFile(second)).toBe("export type Second = 2;");
    expect(snapshot.captured).toHaveLength(1);
    expect(snapshot.hasConflicts).toBe(false);
    expect(snapshot.hasIncompleteObservations).toBe(false);

    const fresh = new CheckingInputSnapshot(new Map());

    expect(fresh.fileExists(first)).toBe(true);
    expect(fresh.readFile(first)).toBe("export type First = 1;");
    expect(fresh.readFile(second)).toBe("export type Second = 3;");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("remembers a missing declaration instead of falling back after it appears", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-checking-inputs-"));
  const physicalRoot = join(root, "physical");
  const aliasRoot = join(root, "alias");
  const declaration = join(physicalRoot, "node_modules/replacement/types/api.d.ts");
  const aliasedDeclaration = join(aliasRoot, "node_modules/replacement/types/api.d.ts");

  try {
    await mkdir(physicalRoot);
    await symlink(physicalRoot, aliasRoot, process.platform === "win32" ? "junction" : "dir");

    const snapshot = new CheckingInputSnapshot(new Map());

    expect(snapshot.fileExists(declaration)).toBe(false);

    await mkdir(join(physicalRoot, "node_modules/replacement/types"), { recursive: true });

    await writeFile(declaration, "export declare const label: string;", { encoding: "utf8" });

    expect(snapshot.fileExists(declaration)).toBe(false);

    expect(snapshot.fileExists(aliasedDeclaration)).toBe(false);

    expect(snapshot.readFile(declaration)).toBeNull();

    expect(snapshot.readFile(aliasedDeclaration)).toBeNull();

    expect(snapshot.captured).toStrictEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("checking captures dependencies of the supplied project without opening an extra workspace project", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-checking-project-"));
  const dependency = join(root, "other-types.d.ts");
  const other = {
    filename: join(root, "other.ts"),
    source: 'import type { Other } from "./other-types.d.ts"; export const other: Other = 1;',
  };
  const entry = { filename: join(root, "entry.ts"), source: "export const value = 1;" };

  try {
    await writeFile(dependency, "export type Other = number;");

    await writeFile(other.filename, other.source);

    await writeFile(
      join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ESNext",
          module: "ESNext",
          moduleResolution: "Bundler",
          types: [],
          skipLibCheck: true,
        },
        include: ["other.ts"],
      }),
    );

    const selected = await checkProjectModules([entry], { root });

    expect(selected.diagnostics).toStrictEqual([]);

    expect(selected.checkingInputs.some((input) => input.filename === dependency)).toBe(false);

    const included = await checkProjectModules([entry, other], { root });

    expect(included.diagnostics).toStrictEqual([]);

    expect(included.checkingInputs.some((input) => input.filename === dependency)).toBe(true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("repeated checking retains the captured public type target in dependency records", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-reused-checking-inputs-"));
  const library = join(root, "node_modules/replacement");
  const declaration = join(library, "index.d.ts");
  const entry = {
    filename: join(root, "entry.ts"),
    source: 'import { label } from "chosen-library"; export const display: string = label;',
  };
  const original = "export declare const label: string;";
  const updated = "export declare const label: number;";
  const resolutionOverrides = { browser: { "chosen-library": "replacement" } };

  try {
    await mkdir(library, { recursive: true });

    await writeFile(
      join(library, "package.json"),
      JSON.stringify({
        name: "replacement",
        type: "module",
        exports: { ".": { types: "./index.d.ts", default: "./index.js" } },
      }),
    );

    await writeFile(join(library, "index.js"), 'export const label = "initial";');

    await writeFile(declaration, original);

    const sources = new Map([[entry.filename, entry.source]]);
    const resolution = new ModuleResolver(root, sources, "production", resolutionOverrides.browser);
    const options = { root, resolution, resolutionOverrides, browserTarget: true };
    const initial = await checkProjectModules([entry], options);

    const declarationIdentity = normalizeFilename(realpathSync(declaration));
    const dependency = (result: typeof initial) =>
      result.checkingInputs.find(
        (input) => normalizeFilename(realpathSync(input.filename)) === declarationIdentity,
      );

    expect(initial.diagnostics).toStrictEqual([]);

    expect(dependency(initial)?.source).toBe(original);

    await writeFile(declaration, updated);

    const repeated = await checkProjectModules([entry], options);

    expect(repeated.diagnostics).toStrictEqual([]);

    expect(dependency(repeated)).toStrictEqual(dependency(initial));

    const refreshed = await checkProjectModules([entry], {
      ...options,
      resolution: new ModuleResolver(root, sources, "production", resolutionOverrides.browser),
    });

    expect(refreshed.diagnostics.some((item) => item.code === "TS2322")).toBe(true);

    expect(dependency(refreshed)?.source).toBe(updated);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("each checking project keeps the dependency bytes captured for its own revision", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-checking-revisions-"));
  const dependency = join(root, "dependency.d.ts");
  const entry = join(root, "entry.ts");
  const module = {
    filename: entry,
    source: 'import { value } from "./dependency.d.ts"; export const numeric: number = value;',
  };
  let original: Awaited<ReturnType<typeof openCheckingProject>> | undefined;
  let refreshed: Awaited<ReturnType<typeof openCheckingProject>> | undefined;

  try {
    await writeFile(dependency, "export declare const value: string;");

    original = await openCheckingProject([module], { root });
    const originalInput = original.result.checkingInputs.find(
      (input) =>
        input.filename.replaceAll("\\", "/").toLowerCase() ===
        dependency.replaceAll("\\", "/").toLowerCase(),
    );

    expect(originalInput?.source).toBe("export declare const value: string;");

    expect(original.result.diagnostics.some((item) => item.code === "TS2322")).toBe(true);

    await writeFile(dependency, "export declare const value: number;");

    expect(originalInput?.source).toBe("export declare const value: string;");

    refreshed = await openCheckingProject([module], { root });
    const refreshedInput = refreshed.result.checkingInputs.find(
      (input) =>
        input.filename.replaceAll("\\", "/").toLowerCase() ===
        dependency.replaceAll("\\", "/").toLowerCase(),
    );

    expect(refreshedInput?.source).toBe("export declare const value: number;");

    expect(refreshed.result.diagnostics.some((item) => item.code === "TS2322")).toBe(false);
  } finally {
    await Promise.all([original?.dispose(), refreshed?.dispose()]);

    await rm(root, { recursive: true, force: true });
  }
});

test("an ENOTDIR listing for a regular file does not poison file observations", async () => {
  const parent = await mkdtemp(join(tmpdir(), "hesperia-checking-evidence-"));
  const projectRoot = join(parent, "project");
  const probeRoot = join(parent, "probe");
  const aliasRoot = join(parent, "probe-alias");
  const regularFile = join(probeRoot, "types.d.ts");
  const aliasedFile = join(aliasRoot, "types.d.ts");
  const directory = join(probeRoot, "directory");
  const aliasedDirectory = join(aliasRoot, "directory");
  let session: Awaited<ReturnType<typeof openCheckingProject>> | undefined;

  try {
    await mkdir(projectRoot);

    await mkdir(probeRoot);

    await mkdir(directory);

    await symlink(probeRoot, aliasRoot, process.platform === "win32" ? "junction" : "dir");

    await writeFile(regularFile, "export type Value = string;");

    await writeFile(join(directory, "child.txt"), "child");

    const opened = await openEvidenceSnapshot(projectRoot);

    session = opened.session;

    expect(opened.initialLive.environment.gaps).not.toContain("filesystem-observation-conflict");

    expect(opened.snapshot.getAccessibleEntries(aliasedFile)).toBeUndefined();

    expect(opened.snapshot.fileExists(regularFile)).toBe(true);

    expect(opened.snapshot.readFile(aliasedFile)).toBe("export type Value = string;");

    expect(opened.snapshot.directoryExists(directory)).toBe(true);

    expect(opened.snapshot.getAccessibleEntries(aliasedDirectory)).toStrictEqual({
      files: ["child.txt"],
      directories: [],
    });

    const live = currentLiveTypingInput(session);

    expect(live.environment.gaps).not.toContain("filesystem-observation-conflict");

    expect(live.environment.gaps).not.toContain("filesystem-positive-file-read-unavailable");
  } finally {
    await session?.dispose();

    await rm(parent, { recursive: true, force: true });
  }
});

test("a path changing from directory to file after a negative check is reported", async () => {
  const parent = await mkdtemp(join(tmpdir(), "hesperia-checking-evidence-"));
  const projectRoot = join(parent, "project");
  const probeRoot = join(parent, "probe");
  const aliasRoot = join(parent, "probe-alias");
  const candidate = join(probeRoot, "candidate.d.ts");
  const aliasedCandidate = join(aliasRoot, "candidate.d.ts");
  let session: Awaited<ReturnType<typeof openCheckingProject>> | undefined;

  try {
    await mkdir(projectRoot);

    await mkdir(probeRoot);

    await mkdir(candidate);

    await symlink(probeRoot, aliasRoot, process.platform === "win32" ? "junction" : "dir");

    const opened = await openEvidenceSnapshot(projectRoot);

    session = opened.session;

    expect(opened.initialLive.environment.gaps).not.toContain("filesystem-observation-conflict");

    expect(opened.snapshot.fileExists(aliasedCandidate)).toBe(false);

    expect(currentLiveTypingInput(session).environment.gaps).not.toContain(
      "filesystem-observation-conflict",
    );

    await rm(candidate, { recursive: true });

    await writeFile(candidate, "export type Candidate = string;");

    expect(opened.snapshot.readFile(candidate)).toBe("export type Candidate = string;");

    expect(opened.snapshot.readFile(aliasedCandidate)).toBe("export type Candidate = string;");

    expect(currentLiveTypingInput(session).environment.gaps).toContain(
      "filesystem-observation-conflict",
    );

    expect(opened.snapshot.fileExists(aliasedCandidate)).toBe(false);
  } finally {
    await session?.dispose();

    await rm(parent, { recursive: true, force: true });
  }
});

test("captured directory entries followed by a negative existence check conflict", async () => {
  const parent = await mkdtemp(join(tmpdir(), "hesperia-checking-evidence-"));
  const projectRoot = join(parent, "project");
  const probeRoot = join(parent, "probe");
  const aliasRoot = join(parent, "probe-alias");
  const directory = join(probeRoot, "directory");
  const aliasedDirectory = join(aliasRoot, "directory");
  let session: Awaited<ReturnType<typeof openCheckingProject>> | undefined;

  try {
    await mkdir(projectRoot);

    await mkdir(probeRoot);

    await mkdir(directory);

    await writeFile(join(directory, "child.txt"), "child");

    await symlink(probeRoot, aliasRoot, process.platform === "win32" ? "junction" : "dir");

    const opened = await openEvidenceSnapshot(projectRoot);

    session = opened.session;

    expect(opened.initialLive.environment.gaps).not.toContain("filesystem-observation-conflict");

    expect(opened.snapshot.getAccessibleEntries(aliasedDirectory)).toStrictEqual({
      files: ["child.txt"],
      directories: [],
    });

    expect(currentLiveTypingInput(session).environment.gaps).not.toContain(
      "filesystem-observation-conflict",
    );

    await rm(directory, { recursive: true });

    expect(opened.snapshot.directoryExists(directory)).toBe(false);

    expect(currentLiveTypingInput(session).environment.gaps).toContain(
      "filesystem-observation-conflict",
    );

    expect(opened.snapshot.getAccessibleEntries(aliasedDirectory)).toStrictEqual({
      files: ["child.txt"],
      directories: [],
    });
  } finally {
    await session?.dispose();

    await rm(parent, { recursive: true, force: true });
  }
});

test("a positive directory check followed by missing entries conflicts", async () => {
  const parent = await mkdtemp(join(tmpdir(), "hesperia-checking-evidence-"));
  const projectRoot = join(parent, "project");
  const probeRoot = join(parent, "probe");
  const aliasRoot = join(parent, "probe-alias");
  const directory = join(probeRoot, "directory");
  const aliasedDirectory = join(aliasRoot, "directory");
  let session: Awaited<ReturnType<typeof openCheckingProject>> | undefined;

  try {
    await mkdir(projectRoot);

    await mkdir(probeRoot);

    await mkdir(directory);

    await writeFile(join(directory, "child.txt"), "child");

    await symlink(probeRoot, aliasRoot, process.platform === "win32" ? "junction" : "dir");

    const opened = await openEvidenceSnapshot(projectRoot);

    session = opened.session;

    expect(opened.initialLive.environment.gaps).not.toContain("filesystem-observation-conflict");

    expect(opened.snapshot.directoryExists(directory)).toBe(true);

    expect(currentLiveTypingInput(session).environment.gaps).not.toContain(
      "filesystem-observation-conflict",
    );

    await rm(directory, { recursive: true });

    expect(opened.snapshot.getAccessibleEntries(aliasedDirectory)).toBeUndefined();

    expect(currentLiveTypingInput(session).environment.gaps).toContain(
      "filesystem-observation-conflict",
    );

    expect(opened.snapshot.directoryExists(directory)).toBe(true);
  } finally {
    await session?.dispose();

    await rm(parent, { recursive: true, force: true });
  }
});

test("an unavailable first read stays unavailable after a positive file check", async () => {
  const parent = await mkdtemp(join(tmpdir(), "hesperia-checking-evidence-"));
  const projectRoot = join(parent, "project");
  const probeRoot = join(parent, "probe");
  const candidate = join(probeRoot, "candidate.d.ts");
  let session: Awaited<ReturnType<typeof openCheckingProject>> | undefined;

  try {
    await mkdir(projectRoot);

    await mkdir(probeRoot);

    await mkdir(candidate);

    const opened = await openEvidenceSnapshot(projectRoot);

    session = opened.session;

    expect(opened.initialLive.environment.gaps).not.toContain(
      "filesystem-positive-file-read-unavailable",
    );

    expect(opened.snapshot.readFile(candidate)).toBeUndefined();

    expect(currentLiveTypingInput(session).environment.gaps).not.toContain(
      "filesystem-positive-file-read-unavailable",
    );

    await rm(candidate, { recursive: true });

    await writeFile(candidate, "export type Candidate = string;");

    expect(opened.snapshot.fileExists(candidate)).toBe(true);

    expect(opened.snapshot.readFile(candidate)).toBeUndefined();

    expect(currentLiveTypingInput(session).environment.gaps).toContain(
      "filesystem-positive-file-read-unavailable",
    );
  } finally {
    await session?.dispose();

    await rm(parent, { recursive: true, force: true });
  }
});
