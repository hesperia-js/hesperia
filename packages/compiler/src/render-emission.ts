import { createHash } from "node:crypto";
import type { CheckingSession } from "./checking.ts";
import type { CompileResult, ModuleAnalysis } from "./compilation.ts";
import type { ProjectCompilation } from "./project-compilation.ts";
import type { CompiledRenderPlan } from "./render-plan.ts";
import {
  analysisFingerprint,
  checkedAnalysis,
  checkedDataEncoding,
  checkedSessionOrigin,
  type CheckedSessionOrigin,
} from "./checked-emission.ts";

/** @internal Actual options of the completed server or resume lowering. */
export interface RenderEmissionOptions {
  /** Target actually used by the generator. */
  readonly target: "server" | "resume";
  /** Explicit shared identity used to qualify component and operation occurrences. */
  readonly renderIdentity: string;
  /** Exact runtime import emitted by this lowering. */
  readonly runtimeModule: string;
  /** @internal Exact private native bridge import used by server Graph construction, when supplied. */
  readonly nativeGraphBridgeSpecifier?: string;
}

/** Compiler-owned correspondence for one checked server or resume module. */
export interface CheckedRenderModule extends RenderEmissionOptions {
  /** Version of these source/emission facts. */
  readonly version: 1;
  /** Exact input module key in the originating checking session. */
  readonly filename: string;
  /** SHA-256 identity of the actual authored source, with the `sha256-` prefix. */
  readonly sourceDigest: string;
  /** Canonical semantic hash after checked metadata attachment. */
  readonly semanticHash: string;
  /** SHA-256 identity of the actual emitted executable bytes, with the `sha256-` prefix. */
  readonly codeDigest: string;
  /** Complete generated occurrence plan, including private, nested and anonymous components. */
  readonly renderPlan: CompiledRenderPlan;
  /** Actual generated export names, absent when this module generates none. */
  readonly resumeExports?: CompileResult["resumeExports"];
}

/** Corresponding server and resume emissions of one actual checked source. */
export interface CheckedRenderPairModule {
  /** Exact shared input module key. */
  readonly filename: string;
  /** Shared authored-source identity from the captured checking session. */
  readonly sourceDigest: string;
  /** Shared canonical semantic identity after checked metadata attachment. */
  readonly semanticHash: string;
  /** Complete occurrence plan agreed by both actual emissions. */
  readonly renderPlan: CompiledRenderPlan;
  /** Actual server module correspondence and generated export names. */
  readonly server: CheckedRenderModule;
  /** Actual resume module correspondence and generated export names. */
  readonly resume: CheckedRenderModule;
}

/** Complete paired compiler facts; these do not issue a runtime bootstrap plan. */
export interface CheckedRenderPair {
  /** Version of these paired source/emission facts. */
  readonly version: 1;
  /** Explicit identity used by both actual lowering passes. */
  readonly renderIdentity: string;
  /** Emitted modules in actual analysis order; the private source owner retains non-emitting inputs. */
  readonly modules: readonly CheckedRenderPairModule[];
}

interface RenderEmission extends RenderEmissionOptions {
  readonly sourceOrigin: CheckedSessionOrigin;
  readonly analysis: ModuleAnalysis;
  readonly emissionAnalysis: ModuleAnalysis;
  readonly fingerprint: string;
  readonly code: string;
  readonly semanticHash: string;
  readonly renderPlan: CompiledRenderPlan;
  readonly planEncoding: string;
  readonly planIntegrityEncoding: string;
  readonly resumeExports: CompileResult["resumeExports"];
  readonly exportsEncoding: string;
  readonly capturedPlan: CompiledRenderPlan;
  readonly capturedExports: CompileResult["resumeExports"];
}

interface RenderCompilationModule {
  readonly result: CompileResult;
  readonly emission: RenderEmission;
  readonly facts: CheckedRenderModule;
}

interface RenderCompilationOrigin {
  readonly session: CheckingSession;
  readonly sessionOrigin: CheckedSessionOrigin;
  readonly checking: ProjectCompilation["checking"];
  readonly target: RenderEmissionOptions["target"];
  readonly renderIdentity: string;
  readonly modules: ReadonlyMap<string, RenderCompilationModule>;
}

const emissions = new WeakMap<CompileResult, RenderEmission>();
const compilations = new WeakMap<ProjectCompilation, RenderCompilationOrigin>();

/** @internal Project the actual private resume exports of an unchanged paired emission. */
export function resumeCheckingDeclaration(
  server: ProjectCompilation,
  resume: ProjectCompilation,
  filename: string,
  moduleId: string,
  result: CompileResult,
  runtimeModule: string,
): string | undefined {
  return checkedResumeCheckingDeclarations(
    server,
    resume,
    [{ filename, moduleId, result }],
    runtimeModule,
  )?.declarations[0];
}

interface ResumeCheckingModule {
  readonly filename: string;
  readonly moduleId: string;
  readonly result: CompileResult;
}

/** @internal Verify the pair once for this synchronous declaration population. */
export function checkedResumeCheckingDeclarations(
  server: ProjectCompilation,
  resume: ProjectCompilation,
  modules: readonly ResumeCheckingModule[],
  runtimeModule: string,
):
  | {
      readonly pair: CheckedRenderPair;
      readonly declarations: readonly (string | undefined)[];
    }
  | undefined {
  const origin = compilations.get(resume);

  if (!origin) return undefined;

  const declarations = modules.map((module) =>
    projectResumeCheckingDeclaration(origin, module, runtimeModule),
  );
  const pair = checkedRenderPair(server, resume);

  return pair ? { pair, declarations } : undefined;
}

function projectResumeCheckingDeclaration(
  origin: RenderCompilationOrigin,
  { filename, moduleId, result }: ResumeCheckingModule,
  runtimeModule: string,
): string | undefined {
  const entry = origin.modules.get(filename);
  const names = entry?.emission.capturedExports;

  if (
    !entry ||
    entry.result !== result ||
    entry.emission.renderPlan.moduleId !== moduleId ||
    entry.emission.target !== "resume" ||
    entry.emission.runtimeModule !== runtimeModule ||
    !names ||
    !/^[A-Za-z_$][\w$]*$/u.test(names.descriptors) ||
    (names.definitions !== undefined && !/^[A-Za-z_$][\w$]*$/u.test(names.definitions)) ||
    names.descriptors === names.definitions
  )
    return undefined;

  return [
    `import type { bootstrapFilesystemResume, ComponentResumeDescriptor } from ${JSON.stringify(runtimeModule)};`,
    `export declare const ${names.descriptors}: readonly ComponentResumeDescriptor[];`,
    ...(names.definitions === undefined
      ? []
      : [
          `export declare const ${names.definitions}: readonly Pick<Awaited<ReturnType<Parameters<typeof bootstrapFilesystemResume>[1]["loadDescriptors"]>>["definitions"][number], "componentId" | "definition">[];`,
        ]),
    "",
  ].join("\n");
}

/** @internal Called only after actual server/resume generation and final syntax lowering. */
export function captureRenderModuleEmission(
  result: CompileResult,
  analysis: ModuleAnalysis,
  emissionAnalysis: ModuleAnalysis,
  options: RenderEmissionOptions,
): void {
  emissions.delete(result);

  try {
    const checked = checkedAnalysis(analysis);
    const fingerprint = analysisFingerprint(analysis);
    const planExports = result.renderPlan ? renderPlanExports(result.renderPlan) : undefined;

    if (
      !checked ||
      !checked.origin.isActive() ||
      emissionAnalysis !== checked.fact.emissionAnalysis ||
      !fingerprint ||
      fingerprint !== checked.fact.fingerprint ||
      (options.target !== "server" && options.target !== "resume") ||
      typeof options.renderIdentity !== "string" ||
      !options.renderIdentity.trim() ||
      typeof options.runtimeModule !== "string" ||
      !options.runtimeModule.trim() ||
      (options.nativeGraphBridgeSpecifier !== undefined &&
        (typeof options.nativeGraphBridgeSpecifier !== "string" ||
          !options.nativeGraphBridgeSpecifier.trim() ||
          options.target !== "server")) ||
      !result.code ||
      result.diagnostics.some((item) => item.severity === "error") ||
      !result.renderPlan ||
      result.renderPlan.version !== 1 ||
      result.renderPlan.moduleId !== emissionAnalysis.result.ir.filename ||
      result.renderPlan.semanticHash !== result.semanticHash ||
      !planExports ||
      !validExportNames(result.resumeExports) ||
      (result.renderPlan.components.length > 0 && !result.resumeExports)
    )
      return;

    const planEncoding = checkedDataEncoding(result.renderPlan, false);
    const planIntegrityEncoding = checkedDataEncoding(result.renderPlan, true);
    const exportsEncoding = checkedDataEncoding(result.resumeExports, false);

    if (
      planEncoding === undefined ||
      planIntegrityEncoding === undefined ||
      exportsEncoding === undefined
    )
      return;

    const capturedPlan = freezeRenderPlan(result.renderPlan);

    emissions.set(result, {
      target: options.target,
      renderIdentity: options.renderIdentity,
      runtimeModule: options.runtimeModule,
      ...(options.nativeGraphBridgeSpecifier === undefined
        ? {}
        : { nativeGraphBridgeSpecifier: options.nativeGraphBridgeSpecifier }),
      sourceOrigin: checked.origin,
      analysis,
      emissionAnalysis,
      fingerprint,
      code: result.code,
      semanticHash: result.semanticHash,
      renderPlan: result.renderPlan,
      planEncoding,
      planIntegrityEncoding,
      resumeExports: result.resumeExports,
      exportsEncoding,
      capturedPlan,
      capturedExports:
        result.resumeExports === undefined ? undefined : Object.freeze({ ...result.resumeExports }),
    });
  } catch {
    emissions.delete(result);
  }
}

/** @internal Bind every emitted analysis in order to its full private input population and live native session. */
export function captureRenderCompilation(
  compilation: ProjectCompilation,
  session: CheckingSession,
): ProjectCompilation {
  compilations.delete(compilation);

  try {
    const checking = compilation.checking;
    const captured = checkedSessionOrigin(session, checking);
    const expectedNames = captured ? [...captured.analyses.keys()] : [];

    if (
      !captured ||
      !captured.isActive() ||
      !unchangedSession(session, checking, captured) ||
      checking.diagnostics.some((item) => item.severity === "error") ||
      compilation.modules.size === 0 ||
      compilation.modules.size !== expectedNames.length ||
      !sameMapOrder(compilation.modules, expectedNames)
    )
      return compilation;

    const modules = new Map<string, RenderCompilationModule>();
    let target: RenderEmissionOptions["target"] | undefined;
    let renderIdentity: string | undefined;

    for (const [filename, result] of compilation.modules) {
      const origin = captured.analyses.get(filename);
      const emitted = emissions.get(result);

      if (
        !origin ||
        !emitted ||
        emitted.sourceOrigin !== captured ||
        emitted.analysis !== origin.analysis ||
        emitted.emissionAnalysis !== origin.emissionAnalysis ||
        emitted.fingerprint !== origin.fingerprint ||
        analysisFingerprint(origin.analysis) !== origin.fingerprint ||
        !unchangedEmission(result, emitted) ||
        (target !== undefined && emitted.target !== target) ||
        (renderIdentity !== undefined && emitted.renderIdentity !== renderIdentity)
      )
        return compilation;

      target = emitted.target;
      renderIdentity = emitted.renderIdentity;

      modules.set(filename, {
        result,
        emission: emitted,
        facts: Object.freeze({
          version: 1,
          filename,
          target: emitted.target,
          renderIdentity: emitted.renderIdentity,
          sourceDigest: origin.sourceDigest,
          semanticHash: emitted.semanticHash,
          codeDigest: "sha256-" + digest(emitted.code),
          runtimeModule: emitted.runtimeModule,
          ...(emitted.nativeGraphBridgeSpecifier === undefined
            ? {}
            : { nativeGraphBridgeSpecifier: emitted.nativeGraphBridgeSpecifier }),
          renderPlan: emitted.capturedPlan,
          ...(emitted.capturedExports === undefined
            ? {}
            : { resumeExports: emitted.capturedExports }),
        }),
      });
    }

    if (target !== undefined && renderIdentity !== undefined)
      compilations.set(compilation, {
        session,
        sessionOrigin: captured,
        checking,
        target,
        renderIdentity,
        modules,
      });
  } catch {
    compilations.delete(compilation);
  }

  return compilation;
}
/**
 * Verify consumed code against the complete original checked render emission.
 * @param compilation Raw result emitted from the actual retained checking session.
 * @param emitted Actual input module key, executable bytes and semantic hash consumed by tooling.
 * @returns Frozen correspondence or `undefined` for changed, copied or unissued inputs.
 * The facts establish no target capability, resolver attestation, runtime plan or host behavior.
 */
export function checkedRenderModule(
  compilation: ProjectCompilation,
  emitted: {
    readonly filename: string;
    readonly code: string;
    readonly semanticHash: string;
  },
): CheckedRenderModule | undefined {
  try {
    const origin = compilations.get(compilation);
    const entry = origin?.modules.get(emitted.filename);

    if (
      !origin ||
      !entry ||
      !unchangedCompilation(compilation, origin) ||
      emitted.code !== entry.emission.code ||
      emitted.semanticHash !== entry.facts.semanticHash ||
      "sha256-" + digest(emitted.code) !== entry.facts.codeDigest
    )
      return undefined;

    return entry.facts;
  } catch {
    return undefined;
  }
}

/** Join server and resume emissions of the same actual checked session and complete input origin. */
export function checkedRenderPair(
  serverCompilation: ProjectCompilation,
  resumeCompilation: ProjectCompilation,
): CheckedRenderPair | undefined {
  try {
    const server = compilations.get(serverCompilation);
    const resume = compilations.get(resumeCompilation);

    if (
      !server ||
      !resume ||
      server.target !== "server" ||
      resume.target !== "resume" ||
      server.session !== resume.session ||
      server.sessionOrigin !== resume.sessionOrigin ||
      server.renderIdentity !== resume.renderIdentity ||
      server.modules.size !== resume.modules.size ||
      !unchangedCompilation(serverCompilation, server) ||
      !unchangedCompilation(resumeCompilation, resume)
    )
      return undefined;

    const modules: CheckedRenderPairModule[] = [];

    for (const filename of server.sessionOrigin.analyses.keys()) {
      const left = server.modules.get(filename);
      const right = resume.modules.get(filename);

      if (
        !left ||
        !right ||
        left.facts.sourceDigest !== right.facts.sourceDigest ||
        left.facts.semanticHash !== right.facts.semanticHash ||
        left.emission.planEncoding !== right.emission.planEncoding
      )
        return undefined;

      modules.push(
        Object.freeze({
          filename,
          sourceDigest: left.facts.sourceDigest,
          semanticHash: left.facts.semanticHash,
          renderPlan: left.facts.renderPlan,
          server: left.facts,
          resume: right.facts,
        }),
      );
    }

    return Object.freeze({
      version: 1,
      renderIdentity: server.renderIdentity,
      modules: Object.freeze(modules),
    });
  } catch {
    return undefined;
  }
}
function unchangedSession(
  session: CheckingSession,
  checking: ProjectCompilation["checking"],
  origin: CheckedSessionOrigin,
): boolean {
  return (
    checkedSessionOrigin(session, checking) === origin &&
    !checking.diagnostics.some((item) => item.severity === "error") &&
    sameMapOrder(session.analyses, [...origin.analyses.keys()])
  );
}

function unchangedEmission(result: CompileResult, origin: RenderEmission): boolean {
  try {
    return (
      emissions.get(result) === origin &&
      !result.diagnostics.some((item) => item.severity === "error") &&
      result.code === origin.code &&
      result.semanticHash === origin.semanticHash &&
      result.renderPlan === origin.renderPlan &&
      checkedDataEncoding(result.renderPlan, true) === origin.planIntegrityEncoding &&
      result.resumeExports === origin.resumeExports &&
      checkedDataEncoding(result.resumeExports, false) === origin.exportsEncoding
    );
  } catch {
    return false;
  }
}

function unchangedCompilation(
  compilation: ProjectCompilation,
  origin: RenderCompilationOrigin,
): boolean {
  try {
    if (
      compilation.checking !== origin.checking ||
      checkedSessionOrigin(origin.session, origin.checking) !== origin.sessionOrigin ||
      compilation.checking.diagnostics.some((item) => item.severity === "error") ||
      compilation.modules.size !== origin.modules.size ||
      !sameMapOrder(compilation.modules, [...origin.modules.keys()]) ||
      !unchangedSession(origin.session, origin.checking, origin.sessionOrigin)
    )
      return false;

    for (const [filename, entry] of origin.modules)
      if (
        compilation.modules.get(filename) !== entry.result ||
        !unchangedEmission(entry.result, entry.emission)
      )
        return false;

    return true;
  } catch {
    return false;
  }
}

function sameMapOrder<T>(map: ReadonlyMap<string, T>, keys: readonly string[]): boolean {
  if (map.size !== keys.length) return false;
  let index = 0;

  for (const key of map.keys()) if (key !== keys[index++]) return false;
  return true;
}

function validExportNames(value: CompileResult["resumeExports"]): boolean {
  try {
    if (value === undefined) return true;
    if (typeof value !== "object" || value === null) return false;
    const descriptors = Object.getOwnPropertyDescriptor(value, "descriptors");
    const definitions = Object.getOwnPropertyDescriptor(value, "definitions");

    return Boolean(
      descriptors &&
      "value" in descriptors &&
      typeof descriptors.value === "string" &&
      descriptors.value.trim() &&
      (!definitions ||
        ("value" in definitions &&
          (definitions.value === undefined ||
            (typeof definitions.value === "string" && definitions.value.trim())))),
    );
  } catch {
    return false;
  }
}

function renderPlanExports(
  plan: CompiledRenderPlan,
): readonly { readonly exported: string; readonly componentId: string }[] | undefined {
  try {
    const componentDescriptor = Object.getOwnPropertyDescriptor(plan, "components");
    const exportDescriptor = Object.getOwnPropertyDescriptor(plan, "exports");

    if (
      !componentDescriptor ||
      !("value" in componentDescriptor) ||
      !Array.isArray(componentDescriptor.value) ||
      !exportDescriptor ||
      !("value" in exportDescriptor) ||
      !Array.isArray(exportDescriptor.value)
    )
      return undefined;

    const componentLength = Object.getOwnPropertyDescriptor(
      componentDescriptor.value,
      "length",
    )?.value;
    const exportLength = Object.getOwnPropertyDescriptor(exportDescriptor.value, "length")?.value;

    if (
      typeof componentLength !== "number" ||
      typeof exportLength !== "number" ||
      !Number.isSafeInteger(componentLength) ||
      !Number.isSafeInteger(exportLength)
    )
      return undefined;

    const componentIds = new Set<string>();

    for (let index = 0; index < componentLength; index++) {
      const row = Object.getOwnPropertyDescriptor(componentDescriptor.value, String(index));

      if (!row || !("value" in row) || typeof row.value !== "object" || row.value === null)
        return undefined;

      const id = Object.getOwnPropertyDescriptor(row.value, "id");

      if (
        !id ||
        !("value" in id) ||
        typeof id.value !== "string" ||
        !id.value.trim() ||
        componentIds.has(id.value)
      )
        return undefined;

      componentIds.add(id.value);
    }

    const exportNames = new Set<string>();
    const exports: { readonly exported: string; readonly componentId: string }[] = [];

    for (let index = 0; index < exportLength; index++) {
      const row = Object.getOwnPropertyDescriptor(exportDescriptor.value, String(index));

      if (!row || !("value" in row) || typeof row.value !== "object" || row.value === null)
        return undefined;

      const exported = Object.getOwnPropertyDescriptor(row.value, "exported");
      const componentId = Object.getOwnPropertyDescriptor(row.value, "componentId");

      if (
        !exported ||
        !("value" in exported) ||
        typeof exported.value !== "string" ||
        !exported.value.trim() ||
        !componentId ||
        !("value" in componentId) ||
        typeof componentId.value !== "string" ||
        !componentIds.has(componentId.value) ||
        exportNames.has(exported.value)
      )
        return undefined;

      exportNames.add(exported.value);
      exports.push(Object.freeze({ exported: exported.value, componentId: componentId.value }));
    }

    return Object.freeze(exports);
  } catch {
    return undefined;
  }
}
function freezeRenderPlan(plan: CompiledRenderPlan): CompiledRenderPlan {
  const exports = renderPlanExports(plan);

  if (!exports) throw new TypeError("The render plan has no valid compiler-owned export table.");
  return Object.freeze({
    ...plan,
    components: Object.freeze(
      plan.components.map((component) =>
        Object.freeze({
          ...component,
          continuations: Object.freeze(
            component.continuations.map((continuation) =>
              Object.freeze({
                ...continuation,
                captures: Object.freeze(
                  continuation.captures.map((capture) =>
                    Object.freeze({
                      ...capture,
                      ...(capture.renderedArrayAlias
                        ? {
                            renderedArrayAlias: Object.freeze({
                              ...capture.renderedArrayAlias,
                              elementOccurrences: Object.freeze([
                                ...capture.renderedArrayAlias.elementOccurrences,
                              ]),
                            }),
                          }
                        : {}),
                    }),
                  ),
                ),
                sourceUses: Object.freeze(continuation.sourceUses.map(freezeSourceUse)),
                unresolvedOperations: Object.freeze(
                  continuation.unresolvedOperations.map(freezeUnresolvedOperation),
                ),
              }),
            ),
          ),
          operations: Object.freeze(
            component.operations.map((operation) => Object.freeze({ ...operation })),
          ),
        }),
      ),
    ),
    exports,
    graphCreations: Object.freeze(plan.graphCreations.map((entry) => Object.freeze({ ...entry }))),
    sourceUses: Object.freeze(plan.sourceUses.map(freezeSourceUse)),
    unresolvedOperations: Object.freeze(plan.unresolvedOperations.map(freezeUnresolvedOperation)),
  });
}

function freezeSourceUse(
  use: CompiledRenderPlan["sourceUses"][number],
): CompiledRenderPlan["sourceUses"][number] {
  return Object.freeze({ ...use, span: Object.freeze({ ...use.span }) });
}

function freezeUnresolvedOperation(
  operation: CompiledRenderPlan["unresolvedOperations"][number],
): CompiledRenderPlan["unresolvedOperations"][number] {
  return Object.freeze({ ...operation, span: Object.freeze({ ...operation.span }) });
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
