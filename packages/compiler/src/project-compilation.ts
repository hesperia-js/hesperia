import { configuredRequestWalker, type ConfiguredNativeWalk } from "./configured-native-walk.ts";
import {
  analyzeModule,
  emitPreparedAnalysis,
  emitAnalysis,
  prepareAnalysisEmission,
  preparedAnalysisImportEdges,
  preparedAnalysisAuthoredSpan,
  preparedAnalysisRequestImportDescriptorReexports,
  preparedAnalysisRequestImportBootstrap,
  preparedAnalysisRequestImportSites,
  preparedAnalysisResumeExports,
  preparedAnalysisOutcome,
  preparedAnalysisOptions,
  preparedBrowserStyleOwners,
  prospectiveBrowserOptionKey,
  readEmittedAnalysisReferenceSource,
  type CompileOptions,
  type CompileResult,
  type ModuleAnalysis,
  type PreparedAnalysisEmission,
} from "./compilation.ts";
import {
  openCheckingProject,
  captureOrdinaryPageDiscovery,
  openVerifiedConfiguredNativeProject,
  snapshotConfiguredNativeDispatch,
  type ConfiguredNativePageDispatch,
  readWorkerdBindingScope,
  type NativeModuleBindingReadInput,
  type CheckedWorkerdBindingScope,
  captureCheckedStaticEntriesBinding,
  checkedStaticEntriesBindingProjection,
  checkedStaticEntriesBindingOrigin,
  assertCheckedStaticEntriesNamespaces,
  type CheckedStaticEntriesBinding,
  type CheckedStaticEntriesProjectionV1,
  checkedSessionModuleResolver,
  originalBrowserCheckingResolver,
  hasNativeFactoryCaptures,
  isCheckingSessionActive,
  nativeFactoryTypeContextForEmission,
  type NativeFactoryCaptureTyping,
  type CheckingSession,
  type ProjectCheckingOptions,
  type ProjectCheckingResult,
  type VirtualModule,
} from "./checking.ts";
import { relative, resolve } from "node:path";
import { parseSync } from "oxc-parser";
import {
  analysisFingerprint,
  checkedAnalysis,
  checkedDataEncoding,
  checkedOutputDataEncoding,
  checkedSessionOrigin,
} from "./checked-emission.ts";
import {
  captureRenderCompilation,
  captureRenderModuleEmission,
  checkedRenderPair,
  resumeCheckingDeclaration,
} from "./render-emission.ts";
import {
  captureProjectTypingEvidenceModuleOption,
  deferProjectTypingEvidenceCapture,
  deferredProjectTypingEvidence,
  retainWorkerdDeferredOwner,
  retainWorkerdEmissionFork,
  observeWorkerdFirstProjection,
  hasProjectTypingEvidenceCapture,
  sealProjectTypingEvidence,
} from "./typing-inputs.ts";
import { checkedObjectProfileDiagnostics, inheritTarget, targetFor } from "./terminal-cli.ts";
import {
  withNativeFactoryTypeContext,
  type GeneratedNativeImportEdge,
  type GeneratedRequestImportDescriptorReexport,
  type GeneratedRequestImportBootstrap,
  type GeneratedRequestImportSite,
  type RequestImportDescriptorReexportV1,
  type RequestImportRootV1,
} from "./generate.ts";
import type { SourceSpan } from "./ir.ts";
import type { CheckedSourceOrigin } from "./checking-origin.ts";
import {
  retainStyleForkFacts,
  type SelectedStyleResolverFacts,
  copyModuleResolutionEdgeV2,
  sameModuleResolutionEdgeV2,
  type WorkerdPreForkCheckpoint,
  type WorkerdEnrolledResolverInvocation,
  type CapturedGeneratedAliasOrigin,
  type CapturedModuleSource,
  type CapturedPackageManifest,
  type ModuleResolutionEdge,
  captureWorkerdPreFork,
  type ModuleResolver,
} from "./module-resolution.ts";
import { normalizeFilename } from "./utils.ts";

const requestImportCarrierPackage = "hesperia/internal/native-request-import-carrier";

type CompatibleCompileOptions = NonNullable<CompileOptions["compatible"]>;
type CapturedPathIdentity = NonNullable<ReturnType<ModuleResolver["capturedPathIdentity"]>>;

/** @internal Project emission options for Tooling's render and update producer. */
export type ProjectCompilationOptions = ProjectCheckingOptions & {
  /** @internal Original managed browser attempt used to identify emitted native import sites. */
  readonly assetAttemptId?: CompileOptions["assetAttemptId"];
  /** Fallback update identity for modules without a per-module selection. */
  readonly compatible?: CompatibleCompileOptions;
  /** Actual input module keys mapped to their update identities and required CSS. */
  readonly compatibleByModule?: ReadonlyMap<string, CompatibleCompileOptions>;
  /** @internal Generated alias for the Native Owner's checked request-import carrier. */
  readonly nativeRequestImportCarrierSpecifier?: string;
  /** @internal Exact selected Page roots from the checked route compositions. */
  readonly requestImportRoots?: readonly RequestImportRootV1[];
  /** @internal Post-check direct re-exports of paired Page descriptor bindings. */
  readonly requestImportDescriptorReexports?: readonly RequestImportDescriptorReexportV1[];
  /** @internal Exact checked generated sources for the private request-import bootstrap. */
  readonly requestImportBootstrap?: {
    readonly entry: VirtualModule;
    readonly bridge: VirtualModule;
    readonly nativeOwner: { readonly filename: string; readonly digest: string };
  };
  /** @internal Exact framework leaf selected for a private request-import resolver fork. */
  readonly requestImportCarrierOrigin?: {
    readonly issuerFilename: string;
    readonly filename: string;
    readonly digest: string;
    readonly source: string;
  };
  /** Leave the one-shot private capture for a later final emission; omission seals here. */
  readonly deferTypingEvidenceCapture?: boolean;
  /** @internal Retain an opaque finalizer for this exact deferred emission. */
  readonly captureDeferredTypingEvidence?: boolean;
};

declare const workerdEmissionAssociationBrand: unique symbol;

/** @internal Compiler output identities only. Bundle membership is checked by Tooling and Hosting. */
export interface WorkerdEmissionAssociation {
  readonly [workerdEmissionAssociationBrand]: true;
}

export interface WorkerdEmissionSelection {
  readonly browser: ProjectCompilation;
  readonly mappedBrowser: ProjectCompilation;
  readonly prepared: PreparedNativeEmission;
  readonly edges: readonly PreparedNativeImportEdge[];
  readonly server: ProjectCompilation;
  readonly resume: ProjectCompilation;
}

export type {
  WorkerdEnrolledResolverInvocation,
  WorkerdPreForkCheckpoint,
} from "./module-resolution.ts";
const emissionResolverOwners = new WeakMap<WorkerdEmissionAssociation, ModuleResolver>();

interface SelectedWorkerdBrowserOutput {
  readonly resolver: ModuleResolver;
  readonly raw: ProjectCompilation;
  readonly rawSnapshot: EmittedCompilationSnapshot;
  readonly forkCurrent: () => boolean;
  mapped?: { compilation: ProjectCompilation; snapshot: EmittedCompilationSnapshot };
}
const enrolledWorkerdForks = new WeakMap<
  ModuleResolver,
  {
    readonly checkpoint: WorkerdPreForkCheckpoint;
    readonly invocation: WorkerdEnrolledResolverInvocation;
    readonly input: NativeModuleBindingReadInput;
    readonly scope: CheckedWorkerdBindingScope;
    readonly roots: NativeModuleBindingReadInput["browserRoots"];
    readonly current: () => boolean;
  }
>();

/** @internal Enroll the actual final Tooling body and alias overlay on the original browser resolver. */
export function forkWorkerdEmissionResolver(
  input: NativeModuleBindingReadInput,
  scope: CheckedWorkerdBindingScope,
  resolver: ModuleResolver,
  sources: ReadonlyMap<string, string>,
  aliases: ReadonlyMap<string, string>,
  projectBodies: readonly {
    readonly id: string;
    readonly filename: string;
    readonly source: string;
  }[],
): ModuleResolver | undefined {
  try {
    if (checkedSessionModuleResolver(input.browserSession) !== resolver) return undefined;
    const roots = input.browserRoots;
    const pair = readWorkerdBindingScope(input, scope);

    if (
      !pair ||
      input.browserRoots !== roots ||
      checkedSessionModuleResolver(input.browserSession) !== resolver
    )
      return undefined;

    const checkedRoots = Object.freeze(
      pair.roots.map(({ filename, sourceDigest }) =>
        Object.freeze({ filename, digest: sourceDigest }),
      ),
    );
    const before = captureWorkerdPreFork(resolver, checkedRoots);

    if (!before) return undefined;
    const observed: { roots?: WorkerdEnrolledResolverInvocation["checkedRoots"] } = {};
    const fork = before.enroll(sources, aliases, projectBodies, () => {
      const evidence = input.browserRoots === roots && readWorkerdBindingScope(input, scope);

      if (
        !evidence ||
        checkedSessionModuleResolver(input.browserSession) !== resolver ||
        !before.current() ||
        evidence.roots.length !== checkedRoots.length ||
        !evidence.roots.every(
          ({ filename, sourceDigest }, i) =>
            filename === checkedRoots[i]!.filename && sourceDigest === checkedRoots[i]!.digest,
        )
      )
        return false;

      observed.roots = Object.freeze(
        evidence.roots.map(({ filename, sourceDigest }) =>
          Object.freeze({ filename, digest: sourceDigest }),
        ),
      );
      return true;
    });

    if (!fork || !before.owns(fork.resolver, fork.invocation) || input.browserRoots !== roots)
      return undefined;

    const current = () => fork.current() && before.current();

    if (!current()) return undefined;
    if (!observed.roots) return undefined;
    const invocation = Object.freeze({ ...fork.invocation, checkedRoots: observed.roots });

    enrolledWorkerdForks.set(fork.resolver, {
      input,
      scope,
      roots,
      current,
      invocation,
      checkpoint: before.checkpoint,
    });
    return fork.resolver;
  } catch {
    return undefined;
  }
}

const workerdBrowserOutputs = new WeakMap<
  CheckedWorkerdBindingScope,
  SelectedWorkerdBrowserOutput
>();
const workerdEmissionReads = new WeakMap<
  WorkerdEmissionAssociation,
  (
    scope: CheckedWorkerdBindingScope,
    roots: NativeModuleBindingReadInput["browserRoots"],
    selected: WorkerdEmissionSelection,
  ) => boolean
>();

/** @internal Use for both ordinary and styled emission when a live paired scope was issued. */
export function emitWorkerdScopedBrowser(
  input: NativeModuleBindingReadInput,
  scope: CheckedWorkerdBindingScope,
  options: ProjectCompilationOptions,
): ProjectCompilation {
  workerdBrowserOutputs.delete(scope);

  if (
    !readWorkerdBindingScope(input, scope) ||
    options.browserTarget !== true ||
    options.renderTarget !== undefined
  )
    throw new TypeError("The original Workerd browser checking scope is unavailable");

  const resolver = options.resolution;

  if (!resolver) throw new TypeError("Missing scoped Workerd emitter resolver");
  const enrollment = enrolledWorkerdForks.get(resolver);
  const retained = retainWorkerdEmissionFork(input.browserSession, resolver);
  const forkCurrent = () =>
    !!retained &&
    enrollment?.scope === scope &&
    enrollment.input === input &&
    enrollment.roots === input.browserRoots &&
    enrollment.current() &&
    retained();

  if (!forkCurrent())
    throw new TypeError("The final browser emitter has an unproved resolver population");

  const raw = emitCheckingSession(input.browserSession, {
    ...options,
    resolution: resolver,
    deferTypingEvidenceCapture: true,
    captureDeferredTypingEvidence: true,
  });

  if (!deferredProjectTypingEvidence(raw) || !readWorkerdBindingScope(input, scope))
    throw new TypeError("The Workerd browser emission lost its original checking scope");

  const rawSnapshot = captureWorkerdOutput(raw);

  if (!rawSnapshot || !forkCurrent()) throw new TypeError("Unretained Workerd browser output");
  const selected: SelectedWorkerdBrowserOutput = { raw, rawSnapshot, forkCurrent, resolver };

  observeWorkerdFirstProjection(raw, (mapped) => {
    const snapshot = captureWorkerdOutput(mapped);

    if (snapshot) selected.mapped = { compilation: mapped, snapshot };
  });
  workerdBrowserOutputs.set(scope, selected);
  return raw;
}

/** @internal Seal once the selected browser projection and both native emissions exist, before typing finalization. */
export function captureWorkerdEmissionAssociation(
  input: NativeModuleBindingReadInput,
  scope: CheckedWorkerdBindingScope,
  selected: WorkerdEmissionSelection,
): WorkerdEmissionAssociation | undefined {
  try {
    const { browser, mappedBrowser, prepared, edges, server, resume } = selected;
    const rawSelection = workerdBrowserOutputs.get(scope);
    const native = preparedNativeEmissions.get(prepared);
    const evidence = readWorkerdBindingScope(input, scope);
    const pair = checkedRenderPair(server, resume);

    if (
      !evidence ||
      !native ||
      native.session !== input.nativeSession ||
      native.edges !== edges ||
      native.completedCompilation !== server ||
      native.completedResumeCompilation !== resume ||
      !native.resumeExpectation ||
      !native.capturedResolution ||
      capturedNativeEmissionResolution(server) !== native.capturedResolution ||
      rawSelection?.raw !== browser ||
      rawSelection.mapped?.compilation !== mappedBrowser ||
      !rawSelection.forkCurrent() ||
      !pair
    )
      return undefined;

    assertPreparedNativeRenderPair(prepared, server, resume, native.resumeExpectation);
    const browserCurrent = retainWorkerdDeferredOwner(input.browserSession, browser, mappedBrowser);
    const nativeCurrent = retainWorkerdDeferredOwner(input.nativeSession, resume);

    if (!browserCurrent || !nativeCurrent) return undefined;

    for (const root of evidence.roots) {
      const analysis = input.browserSession.analyses.get(root.filename);
      const emitted = browser.modules.get(root.filename);
      const ref = analysis && emitted && readEmittedAnalysisReferenceSource(analysis, emitted);
      const pairedRoot = pair.modules.find((item) => item.filename === root.filename);

      if (
        !pairedRoot ||
        pairedRoot.sourceDigest !== root.sourceDigest ||
        !ref ||
        ref.filename !== root.filename ||
        ref.authoredSource !== root.source ||
        ref.emittedCode !== emitted?.code
      )
        return undefined;
    }

    const outputs = [browser, mappedBrowser, server, resume];
    const snapshots = [
      rawSelection.rawSnapshot,
      rawSelection.mapped.snapshot,
      captureWorkerdOutput(server),
      captureWorkerdOutput(resume),
    ];
    const edgesEncoding = checkedDataEncoding(edges, true);
    const roots = input.browserRoots;
    const rootEncoding = checkedDataEncoding(roots, true);

    if (
      snapshots.some(
        (state, index) =>
          !state || !capturedNativeEmissionCompilationIntact(outputs[index]!, state),
      ) ||
      edgesEncoding === undefined ||
      rootEncoding === undefined ||
      readWorkerdBindingScope(input, scope) !== evidence
    )
      return undefined;

    const association = Object.freeze({}) as WorkerdEmissionAssociation;
    const resolution = native.capturedResolution;

    workerdEmissionReads.set(association, (presentedScope, presentedRoots, presented) => {
      if (
        presentedScope !== scope ||
        presentedRoots !== roots ||
        checkedDataEncoding(roots, true) !== rootEncoding ||
        presented.browser !== browser ||
        presented.mappedBrowser !== mappedBrowser ||
        presented.prepared !== prepared ||
        presented.edges !== edges ||
        presented.server !== server ||
        presented.resume !== resume ||
        workerdBrowserOutputs.get(scope) !== rawSelection ||
        !checkedRenderPair(server, resume) ||
        capturedNativeEmissionResolution(server) !== resolution ||
        checkedDataEncoding(edges, true) !== edgesEncoding
      )
        return false;

      if (
        !outputs.every((output, index) => {
          const snapshot = snapshots[index];

          return !!snapshot && capturedNativeEmissionCompilationIntact(output, snapshot);
        })
      )
        return false;

      return browserCurrent() && nativeCurrent() && rawSelection.forkCurrent();
    });
    emissionResolverOwners.set(association, rawSelection.resolver);
    return association;
  } catch {
    return undefined;
  }
}

/** @internal Read this operation at its original position in the live Tooling invocation history. */
export function readLiveWorkerdResolverInvocation(
  input: NativeModuleBindingReadInput,
  scope: CheckedWorkerdBindingScope,
  resolver: ModuleResolver,
): WorkerdEnrolledResolverInvocation | undefined {
  try {
    const owner = enrolledWorkerdForks.get(resolver);

    if (
      !owner ||
      owner.input !== input ||
      owner.scope !== scope ||
      owner.roots !== input.browserRoots ||
      !readWorkerdBindingScope(input, scope) ||
      !owner.current()
    )
      return undefined;

    return owner.invocation;
  } catch {
    return undefined;
  }
}

/** @internal Read the same issued row for the actual selected outputs after both sessions retire. */
export function readEmittedWorkerdResolverInvocation(
  association: WorkerdEmissionAssociation,
  scope: CheckedWorkerdBindingScope,
  roots: NativeModuleBindingReadInput["browserRoots"],
  output: WorkerdEmissionSelection,
  resolver: ModuleResolver,
): WorkerdEnrolledResolverInvocation | undefined {
  if (
    emissionResolverOwners.get(association) !== resolver ||
    !readWorkerdEmissionAssociation(association, scope, roots, output)
  )
    return undefined;

  const owner = enrolledWorkerdForks.get(resolver);

  return owner?.scope === scope && owner.roots === roots ? owner.invocation : undefined;
}

/** @internal Independent pre-enrollment witness for the same live checked selection. */
export function readLiveWorkerdPreForkCheckpoint(
  input: NativeModuleBindingReadInput,
  scope: CheckedWorkerdBindingScope,
  resolver: ModuleResolver,
): WorkerdPreForkCheckpoint | undefined {
  if (!readLiveWorkerdResolverInvocation(input, scope, resolver)) return undefined;
  return enrolledWorkerdForks.get(resolver)?.checkpoint;
}

/** @internal Recover the same immutable witness for the selected retired emission. */
export function readEmittedWorkerdPreForkCheckpoint(
  association: WorkerdEmissionAssociation,
  scope: CheckedWorkerdBindingScope,
  roots: NativeModuleBindingReadInput["browserRoots"],
  output: WorkerdEmissionSelection,
  resolver: ModuleResolver,
): WorkerdPreForkCheckpoint | undefined {
  if (!readEmittedWorkerdResolverInvocation(association, scope, roots, output, resolver))
    return undefined;

  return enrolledWorkerdForks.get(resolver)?.checkpoint;
}

function captureWorkerdOutput(
  compilation: ProjectCompilation,
): EmittedCompilationSnapshot | undefined {
  if (
    !isPlainOutputModuleMap(compilation.modules) ||
    hasErrorDiagnostics(compilation.checking.diagnostics) !== false
  )
    return undefined;

  const checkingEncoding = checkedDataEncoding(compilation.checking, true);

  if (checkingEncoding === undefined) return undefined;
  const moduleEntries: EmittedCompilationSnapshot["moduleEntries"][number][] = [];

  for (const [filename, result] of compilation.modules) {
    const entry = capturedNativeEmissionModuleEntry(filename, result);

    if (!entry) return undefined;
    moduleEntries.push(entry);
  }

  return {
    checking: compilation.checking,
    checkingEncoding,
    modules: compilation.modules,
    moduleEntries,
  };
}

/** @internal Recheck the private association after both typing seals and checking-session retirement. */
export function readWorkerdEmissionAssociation(
  association: WorkerdEmissionAssociation,
  scope: CheckedWorkerdBindingScope,
  roots: NativeModuleBindingReadInput["browserRoots"],
  selected: WorkerdEmissionSelection,
): boolean {
  try {
    return workerdEmissionReads.get(association)?.(scope, roots, selected) === true;
  } catch {
    return false;
  }
}

declare const preparedNativeEmissionBrand: unique symbol;

/** @internal One-use server emission handle issued from an active checked session. */
export interface PreparedNativeEmission {
  /** Internal nominal brand; runtime state is held outside this object. */
  readonly [preparedNativeEmissionBrand]: never;
}

/** @internal A prepared server emission or its structured blocking diagnostics. */
export type PreparedNativeEmissionResult =
  | {
      /** A one-use handle for the actual prepared server Programs. */
      readonly kind: "ready";
      /** Opaque authority to inspect requests and finalize these Programs once. */
      readonly prepared: PreparedNativeEmission;
    }
  | {
      /** No prepared handle is issued when structured blocking diagnostics exist. */
      readonly kind: "diagnostics";
      /** Existing checking and emission diagnostics grouped by module. */
      readonly checking: ProjectCheckingResult;
    };

/** @internal Immutable source and resolution data retained from the checking session resolver. */
export interface CapturedNativeEmissionResolution {
  /** Canonically sorted effective conditions from the actual retained resolver. */
  readonly conditions: readonly string[];
  /** Exact source bytes and digests captured by that resolver. */
  readonly sources: readonly CapturedModuleSource[];
  /** Exact package manifest bytes and digests captured by that resolver. */
  readonly manifests: readonly CapturedPackageManifest[];
  /** Requests observed by that resolver, including resolution outcomes and condition paths. */
  readonly edges: readonly ModuleResolutionEdge[];
  /** Generated aliases bound by this resolver to its captured package requests. */
  readonly generatedAliasOrigins: readonly CapturedGeneratedAliasOrigin[];
}

/** @internal Import requests observed in the exact prepared Program. */
export type PreparedNativeImportEdge = GeneratedNativeImportEdge & {
  /** Exact compiler-input location when both normalized source-map boundaries are proved. */
  readonly authoredLocation?: {
    readonly filename: string;
    readonly span: SourceSpan;
  };
};

/** @internal One generated request-import site joined to its exact prepared server source. */
export interface PreparedNativeRequestImportSite extends GeneratedRequestImportSite {
  readonly sourceFilename: string;
  readonly sourceDigest: string;
  /** Original checked-source offsets when both source-map boundaries are proven. */
  readonly authoredLocation?: {
    readonly filename: string;
    readonly span: SourceSpan;
  };
}

/** @internal Compiler-generated direct re-export joined to its checked Page import. */
export interface PreparedNativeRequestImportDescriptorReexport extends GeneratedRequestImportDescriptorReexport {
  readonly compositionSourceDigest: string;
  /** Original checked-source offsets when both map boundaries are proven. */
  readonly authoredLocation?: {
    readonly filename: string;
    readonly span: SourceSpan;
  };
}

/** @internal Output objects consumed from the exact prepared Program that issued these sites.
 * The site AST references are retained beside this result, code, and map; this record does not
 * assert that each pre-print AST node has a corresponding final-code node.
 */
export interface CompletedNativeRequestImportModuleV1 {
  readonly sourceFilename: string;
  readonly sourceDigest: string;
  readonly sites: readonly PreparedNativeRequestImportSite[];
  readonly descriptorReexports: readonly PreparedNativeRequestImportDescriptorReexport[];
  readonly bootstrap?: GeneratedRequestImportBootstrap;
  /** Final descriptor binding reported by this exact emitted Page result, when present. */
  readonly resumeDescriptorExport?: string;
  readonly actualAnalysis: ModuleAnalysis;
  readonly actualCompileResult: CompileResult;
  readonly code: string;
  readonly map: unknown;
  /** Map encoding is evidence only when it is closed plain data. */
  readonly mapStatus: "encoded" | "unavailable";
  readonly mapEncoding?: string;
}

interface InternalProjectModuleOptions {
  readonly compileOptions: CompileOptions;
  readonly resolver: ModuleResolver | undefined;
}

interface PreparedNativeModule {
  readonly filename: string;
  readonly analysis: ModuleAnalysis;
  readonly analysisFingerprint: string;
  readonly emissionAnalysis: ModuleAnalysis;
  readonly emissionFingerprint: string;
  readonly options: CompileOptions;
  readonly resolver: ModuleResolver | undefined;
  readonly prepared: PreparedAnalysisEmission;
  readonly moduleEdges?: readonly PreparedNativeImportEdge[];
  readonly requestImportSites: readonly PreparedNativeRequestImportSite[];
  readonly requestImportSitesEncoding?: string;
  readonly descriptorReexports: readonly PreparedNativeRequestImportDescriptorReexport[];
  readonly descriptorReexportsEncoding?: string;
  readonly bootstrap?: GeneratedRequestImportBootstrap;
}

interface PreparedNativeEmissionState {
  readonly session: CheckingSession;
  readonly origin: CheckedSourceOrigin;
  readonly checking: ProjectCheckingResult;
  readonly sessionResolver: ModuleResolver | undefined;
  readonly resolver: ModuleResolver | undefined;
  readonly resumeExpectation: ModuleResolver["resumeCheckingExpectation"];
  readonly entries: readonly (readonly [string, ModuleAnalysis])[];
  readonly modules: readonly PreparedNativeModule[];
  readonly edges: readonly PreparedNativeImportEdge[];
  capturedResolution?: CapturedNativeEmissionResolution;
  capturedPathIdentities?: readonly CapturedPathIdentity[];
  completedCompilation?: ProjectCompilation;
  completedResumeCompilation?: ProjectCompilation;
  completedRequestImportModules?: readonly {
    readonly evidence: CompletedNativeRequestImportModuleV1;
    readonly mapEncoding?: string;
  }[];
  consumed: boolean;
  staticEntries?: Set<PreparedStaticEntriesCapture>;
}

interface CapturedNativeEmissionCompilationState extends EmittedCompilationSnapshot {
  readonly resolution: CapturedNativeEmissionResolution;
}

interface EmittedCompilationSnapshot {
  readonly checking: ProjectCheckingResult;
  readonly modules: ReadonlyMap<string, CompileResult>;
  readonly checkingEncoding: string;
  readonly moduleEntries: readonly {
    readonly filename: string;
    readonly result: CompileResult;
    readonly code: string;
    readonly map: unknown;
    readonly mapPrototype: object | null | undefined;
    readonly resultEncoding: string;
  }[];
}

const configuredDiscoverySessions = new WeakSet<CheckingSession>();
const preparedNativeEmissions = new WeakMap<object, PreparedNativeEmissionState>();
const capturedNativeEmissionCompilations = new WeakMap<
  object,
  CapturedNativeEmissionCompilationState
>();

/**
 * Compile one module, obtaining declared prop mappings from the native TypeScript checker.
 *
 * @param source Authored TypeScript or TSX module source.
 * @param options Filename and compiler behavior for this module.
 * @returns A promise for emitted code and diagnostics after the native checker has been disposed.
 * The promise rejects if native checking fails; a cleanup failure is combined with a checking
 * failure in an `AggregateError`.
 */
export async function compile(
  source: string,
  options: CompileOptions = {},
): Promise<CompileResult> {
  const filename = options.filename ?? "module.tsx";
  const checkingOptions = {
    allowUnsafeHTML: options.allowUnsafeHTML,
    channelDefaults: options.channelDefaults,
    documentShell: options.documentShell,
  };

  inheritTarget(options, checkingOptions);

  const session = await openCheckingProject([{ filename, source }], checkingOptions);

  try {
    return emitAnalysis(session.analyses.get(filename) ?? analyzeModule(source, options), options);
  } finally {
    await session.dispose();
  }
}

/** One immutable, checked application snapshot and its emitted TSX modules. */
export interface ProjectCompilation {
  /** Authored diagnostics and checking views from the shared project snapshot. */
  readonly checking: ProjectCheckingResult;
  /** Per-source compiler results keyed by the input filename; inspect diagnostics before using code. */
  readonly modules: ReadonlyMap<string, CompileResult>;
}

/**
 * Check once and emit from the same resolved project snapshot; errors prohibit project emission.
 *
 * @param modules Authored modules checked together in one project snapshot.
 * @param options Project root and compiler, routing, and resolution options.
 * @returns A promise for authored diagnostics and emitted modules. No modules are emitted when
 * checking reports an error; emission diagnostics are merged into the checking result.
 * @throws Rejects when native TypeScript setup, queries, or cleanup fail.
 */
export async function compileProjectModules(
  modules: readonly VirtualModule[],
  options: ProjectCompilationOptions = {},
): Promise<ProjectCompilation> {
  const session = await openCheckingProject(modules, options);

  try {
    return emitCheckingSession(session, options);
  } finally {
    await session.dispose();
  }
}

declare const retainedStyleResolverBrand: unique symbol;

/** @internal Selected cache facts from the original browser checking resolver and its actual immediate graph fork. */
export interface BrowserStyleResolverInput {
  readonly [retainedStyleResolverBrand]: never;
}

const styleResolverInputs = new WeakMap<
  BrowserStyleResolverInput,
  {
    readonly session: CheckingSession;
    readonly checkingResolver: ModuleResolver;
    readonly topologyResolver: ModuleResolver;
    readonly proof: NonNullable<ReturnType<typeof retainStyleForkFacts>>;
  }
>();

/** @internal This cache-only issuer does not enroll Compiler analysis rows or determine static syntax. */
export function captureBrowserStyleResolverInput(
  session: CheckingSession,
  checkingResolver: ModuleResolver,
  topologyResolver: ModuleResolver,
  sources: readonly BrowserStyleSourceInput[],
): BrowserStyleResolverInput | undefined {
  try {
    if (
      !isCheckingSessionActive(session) ||
      originalBrowserCheckingResolver(session) !== checkingResolver ||
      !sources.length
    )
      return undefined;

    const proof = retainStyleForkFacts(checkingResolver, topologyResolver, sources);

    if (
      !proof ||
      !isCheckingSessionActive(session) ||
      originalBrowserCheckingResolver(session) !== checkingResolver ||
      !proof.current()
    )
      return undefined;

    const input = Object.freeze({}) as BrowserStyleResolverInput;

    styleResolverInputs.set(input, { session, checkingResolver, topologyResolver, proof });
    return input;
  } catch {
    return undefined;
  }
}

/** @internal Read only selected resolver cache evidence; the checked analysis and resume dependency have separate owners. */
export function readBrowserStyleResolverFacts(
  input: BrowserStyleResolverInput,
  session: CheckingSession,
  topologyResolver: ModuleResolver,
) {
  try {
    const state = styleResolverInputs.get(input);

    if (
      state?.session !== session ||
      state.topologyResolver !== topologyResolver ||
      !isCheckingSessionActive(session) ||
      originalBrowserCheckingResolver(session) !== state.checkingResolver ||
      !state.proof.current()
    )
      return undefined;

    return state.proof.rows;
  } catch {
    return undefined;
  }
}

function sameStyleGraphScope(
  rows: readonly SelectedStyleResolverFacts[],
  sources: readonly BrowserStyleSource[],
) {
  return (
    rows.length === sources.length &&
    rows.every((row, i) => {
      const source = sources[i]!;

      return (
        row.filename === source.filename &&
        row.canonical === source.canonicalPath &&
        row.digest === source.sourceDigest &&
        row.occurrences.length === source.edges.length &&
        row.occurrences.every(
          (occurrence, j) =>
            occurrence.specifier === source.edges[j]!.specifier &&
            sameModuleResolutionEdgeV2(occurrence.edge, source.edges[j]!.saved),
        )
      );
    })
  );
}

/** @internal Re-read the selected graph on the precise ticketed raw emission; this does not validate the complete style owners. */
export function readEmittedBrowserStyleResolverFacts(
  graph: BrowserStyleResolverInput,
  input: BrowserStyleInput,
  session: CheckingSession,
  raw: ProjectCompilation,
) {
  const state = browserStyleInputs.get(input);
  const output = state?.output;

  if (
    !state ||
    state.graph !== graph ||
    state.session !== session ||
    !baselineStyleOptions(state.options) ||
    state.options.resolution !== state.topologyResolver ||
    !output ||
    output.compilation !== raw ||
    output.checking !== raw.checking ||
    output.modules !== raw.modules
  )
    return undefined;

  const selected = new Set(state.sources.map((row) => row.filename));
  const order = [...raw.modules.keys()].filter((filename) => selected.has(filename));

  if (order.length !== state.sources.length) return undefined;

  for (const [i, { source, result }] of output.rows.entries()) {
    if (
      source.filename !== order[i] ||
      session.analyses.get(source.filename) !== source.analysis ||
      raw.modules.get(source.filename) !== result
    )
      return undefined;

    const ref = readEmittedAnalysisReferenceSource(source.analysis, result);

    if (
      !ref ||
      ref.filename !== source.filename ||
      ref.authoredSource !== source.source ||
      checkedDataEncoding(ref.options, false) !== source.optionsKey ||
      prospectiveBrowserOptionKey(
        projectModuleOptions(source.filename, state.options, state.checkingResolver).compileOptions,
      ) !== source.optionsKey
    )
      return undefined;
  }

  return readBrowserStyleResolverFacts(graph, session, state.topologyResolver);
}

declare const browserStyleInputBrand: unique symbol;

/** @internal Scoped to the supplied generator inputs and one unstyled browser emission. */
export interface BrowserStyleInput {
  readonly [browserStyleInputBrand]: never;
}

type StyleRows = NonNullable<CompileResult["styleOwners"]>;
interface BrowserStyleSourceInput extends VirtualModule {
  readonly specifiers: readonly string[];
}
interface BrowserStyleSource {
  readonly filename: string;
  readonly source: string;
  readonly analysis: ModuleAnalysis;
  readonly canonicalPath: string;
  readonly sourceDigest: string;
  readonly optionsKey: string;
  readonly edges: readonly {
    readonly specifier: string;
    readonly original: ModuleResolutionEdge;
    readonly saved: ModuleResolutionEdge;
  }[];
}
interface BrowserStyleInputState {
  readonly graph?: BrowserStyleResolverInput;
  readonly session: CheckingSession;
  readonly origin: CheckedSourceOrigin;
  readonly checkingResolver: ModuleResolver;
  readonly topologyResolver: ModuleResolver;
  readonly options: ProjectCompilationOptions;
  readonly sources: readonly BrowserStyleSource[];
  used: boolean;
  output?: {
    readonly compilation: ProjectCompilation;
    readonly checking: ProjectCheckingResult;
    readonly modules: ProjectCompilation["modules"];
    readonly rows: readonly {
      readonly source: BrowserStyleSource;
      readonly result: CompileResult;
      readonly owners: StyleRows;
    }[];
  };
}
const browserStyleInputs = new WeakMap<BrowserStyleInput, BrowserStyleInputState>();

function baselineStyleOptions(options: ProjectCompilationOptions): boolean {
  return (
    options.browserTarget === true &&
    targetFor(options).kind === "browser" &&
    options.deferTypingEvidenceCapture === true &&
    options.captureDeferredTypingEvidence !== true &&
    options.renderTarget === undefined &&
    options.styleRuntimeModule === undefined &&
    options.styledEntryIds === undefined &&
    options.styleShellEntryId === undefined &&
    options.compatible === undefined &&
    options.compatibleByModule === undefined
  );
}

function styleInputCurrent(state: BrowserStyleInputState): boolean {
  const { session, origin, checkingResolver, topologyResolver, options } = state;

  if (
    !baselineStyleOptions(options) ||
    !origin.isActive() ||
    origin.session !== session ||
    session.project !== origin.project ||
    originalBrowserCheckingResolver(session) !== checkingResolver ||
    options.resolution !== topologyResolver
  )
    return false;

  const checkedSources = new Map(
    checkingResolver.capturedSources.map((row) => [row.filename, row] as const),
  );

  return (
    state.sources.every(
      ({ filename, source, analysis, canonicalPath, sourceDigest, optionsKey, edges }) => {
        const bound = checkedAnalysis(analysis);
        const fact = origin.analyses.get(filename);
        const checked = checkedSources.get(canonicalPath);

        return (
          !!bound &&
          !!fact &&
          bound.origin === origin &&
          bound.fact === fact &&
          fact.analysis === analysis &&
          fact.sourceDigest === sourceDigest &&
          session.analyses.get(filename) === analysis &&
          checkingResolver.capturedPathIdentity(filename)?.canonicalPath === canonicalPath &&
          checked?.source === source &&
          checked.digest === sourceDigest &&
          edges.every(
            ({ specifier, original, saved }) =>
              checkingResolver.capturedRequestEdge(filename, specifier) === original &&
              sameModuleResolutionEdgeV2(original, saved),
          ) &&
          prospectiveBrowserOptionKey(
            projectModuleOptions(filename, options, checkingResolver).compileOptions,
          ) === optionsKey
        );
      },
    ) &&
    (!state.graph ||
      readBrowserStyleResolverFacts(state.graph, session, topologyResolver) !== undefined)
  );
}

/** @internal Join selected prospective source bytes to their original live browser Project before emission. */
export function captureBrowserStyleInput(
  session: CheckingSession,
  checkingResolver: ModuleResolver,
  options: ProjectCompilationOptions,
  prospective: readonly BrowserStyleSourceInput[],
  graph?: BrowserStyleResolverInput,
): BrowserStyleInput | undefined {
  const topologyResolver = options.resolution;

  if (
    !topologyResolver ||
    !baselineStyleOptions(options) ||
    prospective.length === 0 ||
    originalBrowserCheckingResolver(session) !== checkingResolver
  )
    return undefined;

  const sources: BrowserStyleSource[] = [];
  let origin: CheckedSourceOrigin | undefined;

  for (const { filename, source, specifiers } of prospective) {
    const analysis = session.analyses.get(filename);
    const binding = analysis && checkedAnalysis(analysis);

    if (!analysis || !binding || (origin && binding.origin !== origin)) return undefined;
    origin = binding.origin;
    const original = origin.population.find((row) => row.filename === filename);
    const canonicalPath = checkingResolver.capturedPathIdentity(filename)?.canonicalPath;
    const optionsKey = prospectiveBrowserOptionKey(
      projectModuleOptions(filename, options, checkingResolver).compileOptions,
    );

    if (!original || original.source !== source || !canonicalPath || optionsKey === undefined)
      return undefined;

    const edges: BrowserStyleSource["edges"][number][] = [];

    for (const specifier of specifiers) {
      const edge = checkingResolver.capturedRequestEdge(filename, specifier);

      if (!edge || edge.from !== canonicalPath || edge.specifier !== specifier) return undefined;
      edges.push(
        Object.freeze({ specifier, original: edge, saved: copyModuleResolutionEdgeV2(edge) }),
      );
    }

    sources.push(
      Object.freeze({
        filename,
        source,
        analysis,
        canonicalPath,
        sourceDigest: original.sourceDigest,
        optionsKey,
        edges: Object.freeze(edges),
      }),
    );
  }

  if (!origin || new Set(sources.map((row) => row.canonicalPath)).size !== sources.length)
    return undefined;

  if (graph) {
    const rows = readBrowserStyleResolverFacts(graph, session, topologyResolver);

    if (!rows || !sameStyleGraphScope(rows, sources)) return undefined;
  }

  const state: BrowserStyleInputState = {
    session,
    origin,
    checkingResolver,
    topologyResolver,
    options,
    ...(graph ? { graph } : {}),
    sources: Object.freeze(sources),
    used: false,
  };

  if (!styleInputCurrent(state)) return undefined;
  const input = Object.freeze({}) as BrowserStyleInput;

  browserStyleInputs.set(input, state);
  return input;
}

/** @internal Read the selected original checking edges in supplied occurrence order. Tooling owns AST coverage and fork comparisons. */
export function readBrowserStyleInputEdges(
  input: BrowserStyleInput,
  session: CheckingSession,
  filename: string,
): readonly ModuleResolutionEdge[] | undefined {
  const state = browserStyleInputs.get(input);

  if (!state || state.session !== session || !styleInputCurrent(state)) return undefined;
  const source = state.sources.find((row) => row.filename === filename);

  return source && Object.freeze(source.edges.map((edge) => edge.saved));
}

function beginStyleInput(
  input: BrowserStyleInput,
  session: CheckingSession,
  checking: ProjectCheckingResult,
  options: ProjectCompilationOptions,
): BrowserStyleInputState {
  const state = browserStyleInputs.get(input);

  if (!state || state.used || state.session !== session || state.options !== options)
    throw new TypeError("Invalid browser style input");

  state.used = true;

  if (checkedSessionOrigin(session, checking) !== state.origin || !styleInputCurrent(state))
    throw new TypeError("Stale browser style input");

  return state;
}

/** @internal Read only the named original raw emission while the selected Project and inputs remain active. */
export function readBrowserStyleInputOwners(
  input: BrowserStyleInput,
  session: CheckingSession,
  raw: ProjectCompilation,
): readonly { readonly filename: string; readonly owners: StyleRows }[] | undefined {
  const state = browserStyleInputs.get(input);
  const output = state?.output;

  if (
    !state ||
    state.session !== session ||
    !output ||
    output.compilation !== raw ||
    output.modules !== raw.modules ||
    output.checking !== raw.checking ||
    checkedSessionOrigin(session, raw.checking) !== state.origin ||
    !styleInputCurrent(state)
  )
    return undefined;

  const selected = new Set(state.sources.map((row) => row.filename));
  const actualOrder = [...raw.modules.keys()].filter((filename) => selected.has(filename));

  if (actualOrder.length !== state.sources.length) return undefined;

  for (const [index, { source, result, owners }] of output.rows.entries()) {
    if (actualOrder[index] !== source.filename || raw.modules.get(source.filename) !== result)
      return undefined;

    const ref = readEmittedAnalysisReferenceSource(source.analysis, result);

    if (
      !ref ||
      ref.filename !== source.filename ||
      ref.authoredSource !== source.source ||
      checkedDataEncoding(ref.options, false) !== source.optionsKey ||
      !result.styleOwners ||
      owners.length !== result.styleOwners.length ||
      !owners.every(
        (row, i) =>
          row.id === result.styleOwners![i]?.id && row.name === result.styleOwners![i]?.name,
      )
    )
      return undefined;
  }

  return Object.freeze(
    output.rows.map(({ source, owners }) => Object.freeze({ filename: source.filename, owners })),
  );
}

/** Emit from a retained checking session without taking ownership of its disposal. */
export function emitCheckingSession(
  session: CheckingSession,
  options: ProjectCompilationOptions = {},
  styleInput?: BrowserStyleInput,
): ProjectCompilation {
  if (options.captureDeferredTypingEvidence && !options.deferTypingEvidenceCapture)
    throw new TypeError("Deferred typing evidence capture requires deferred sealing");

  const profileDiagnostics = checkedObjectProfileDiagnostics(session, options);
  const initialChecking = session.result;
  const checking = profileDiagnostics.length
    ? { ...initialChecking, diagnostics: [...initialChecking.diagnostics, ...profileDiagnostics] }
    : initialChecking;
  const observed = styleInput && beginStyleInput(styleInput, session, initialChecking, options);
  const selected =
    observed && new Map(observed.sources.map((source) => [source.filename, source] as const));
  const detached = observed && new Map<string, StyleRows>();
  const preparedModules = checking.diagnostics.some((item) => item.severity === "error")
    ? []
    : (function* (): IterableIterator<PreparedNativeModule> {
        for (const [filename, analysis] of session.analyses) {
          const module = prepareProjectModule(
            session,
            initialChecking,
            filename,
            analysis,
            options,
          );
          const source = selected?.get(filename);

          if (
            source &&
            module.analysis === source.analysis &&
            module.emissionAnalysis === source.analysis &&
            module.resolver === observed?.checkingResolver &&
            checkedDataEncoding(module.options, false) === source.optionsKey
          ) {
            const owners = preparedBrowserStyleOwners(module.prepared);

            if (owners) detached?.set(filename, owners);
          }

          yield module;
        }
      })();
  const compilation = finalizeProjectCompilation(
    session,
    checking,
    preparedModules,
    options.deferTypingEvidenceCapture === true,
    options.captureDeferredTypingEvidence === true,
    options.captureDeferredTypingEvidence && options.browserTarget && options.assetAttemptId
      ? options.resolution
      : undefined,
  );

  if (
    observed &&
    detached &&
    detached.size === observed.sources.length &&
    compilation.checking === initialChecking
  ) {
    const rows: { source: BrowserStyleSource; result: CompileResult; owners: StyleRows }[] = [];

    for (const source of observed.sources) {
      const owners = detached.get(source.filename);
      const result = compilation.modules.get(source.filename);

      if (!result || !owners) break;
      rows.push({ source, result, owners });
    }

    if (
      rows.length === observed.sources.length &&
      (!observed.graph ||
        readBrowserStyleResolverFacts(observed.graph, session, observed.topologyResolver))
    )
      observed.output = {
        compilation,
        checking: initialChecking,
        modules: compilation.modules,
        rows,
      };
  }

  return compilation;
}

/** @internal Prepare final server Programs against the exact active checked session.
 * @param session Active checked session that owns the canonical analyses.
 * @param options Final server options, with typing evidence capture deferred.
 * @returns A one-use handle for every prepared Program or merged diagnostics when a Program could
 * not be produced.
 * @throws TypeError synchronously if the session is inactive, changed, or invalid.
 */
export function prepareNativeEmission(
  session: CheckingSession,
  options: ProjectCompilationOptions & {
    readonly browserTarget: false;
    readonly renderTarget: "server";
    readonly deferTypingEvidenceCapture: true;
  },
): PreparedNativeEmissionResult {
  if (
    options.browserTarget !== false ||
    options.renderTarget !== "server" ||
    options.deferTypingEvidenceCapture !== true
  )
    throw new TypeError("Prepared native emission requires deferred server output");

  if (!isCheckingSessionActive(session))
    throw new TypeError("Prepared native emission requires an active checking session");

  const checking = session.result;

  if (checking.diagnostics.some((item) => item.severity === "error"))
    return Object.freeze({ kind: "diagnostics" as const, checking });

  const origin = checkedSessionOrigin(session, checking);

  if (!origin || !origin.isActive())
    throw new TypeError("Prepared native emission requires an active error-free checked session");

  const sessionResolver = checkedSessionModuleResolver(session);
  const carrierOrigin = options.requestImportCarrierOrigin;
  let resolver = sessionResolver;

  if (options.nativeRequestImportCarrierSpecifier !== undefined && !carrierOrigin)
    throw new TypeError("A request-import carrier alias has no checked package origin");

  if (carrierOrigin) {
    const alias = options.nativeRequestImportCarrierSpecifier;
    const nativeOwner = options.requestImportBootstrap?.nativeOwner;

    if (!sessionResolver || !alias || !options.requestImportRoots?.length || !nativeOwner)
      throw new TypeError(
        "A request-import resolver fork requires its checked session, Native Owner and Page roots",
      );

    const issuer = sessionResolver.capturedPathIdentity(nativeOwner.filename)?.canonicalPath;
    const target = sessionResolver.capturedPathIdentity(carrierOrigin.filename)?.canonicalPath;
    const edge = issuer && sessionResolver.capturedRequestEdge(issuer, requestImportCarrierPackage);
    const source = sessionResolver.capturedSources.find((item) => item.filename === target);

    if (
      !issuer ||
      issuer !== carrierOrigin.issuerFilename ||
      !target ||
      target !== carrierOrigin.filename ||
      !edge ||
      edge.from !== issuer ||
      edge.specifier !== requestImportCarrierPackage ||
      edge.outcome !== "resolved" ||
      edge.resolvedFilename !== target ||
      edge.resolvedDigest !== carrierOrigin.digest ||
      edge.provenance?.packageName !== "hesperia" ||
      edge.provenance.packageSubpath !== "./internal/native-request-import-carrier" ||
      !source ||
      source.digest !== carrierOrigin.digest ||
      source.source !== carrierOrigin.source
    )
      throw new TypeError(
        "The original session resolver has no matching Native Owner carrier package edge",
      );

    resolver = sessionResolver.forkWithGeneratedSources(new Map(), new Map([[alias, target]]));
    resolver.bindGeneratedAliasToFrameworkPackageRequest(
      issuer,
      requestImportCarrierPackage,
      alias,
      {
        packageName: "hesperia",
        packageSubpath: "./internal/native-request-import-carrier",
        filename: target,
        digest: source.digest,
      },
    );

    const bound = resolver.capturedGeneratedAliasOrigins.find(
      (item) => item.aliasSpecifier === alias,
    );

    if (
      bound?.selectionKind !== "framework-package" ||
      bound.issuerFilename !== issuer ||
      bound.issuerSourceDigest !== nativeOwner.digest ||
      bound.packageManifest !== edge.provenance.packageManifest ||
      !sameModuleResolutionEdgeV2(bound.normalRequestEdge, edge)
    )
      throw new TypeError("The prepared carrier alias lost the checked Native Owner package edge");

    if (!resolver.preservesGeneratedForkOf(sessionResolver))
      throw new TypeError("A request-import resolver is not the checked session's generated fork");
  }

  validateRequestImportRoots(session, origin, options.requestImportRoots);

  if (options.requestImportBootstrap) {
    if (!carrierOrigin || !options.requestImportRoots?.length)
      throw new TypeError("A request-import bootstrap requires its private carrier and Page roots");

    const { entry, bridge } = options.requestImportBootstrap;

    if (entry.filename === bridge.filename)
      throw new TypeError("The request-import entry and bridge must be distinct checked modules");

    for (const selected of [entry, bridge]) {
      const matching = origin.population.filter((module) => module.filename === selected.filename);

      if (
        matching.length !== 1 ||
        matching[0]?.source !== selected.source ||
        !origin.analyses.has(selected.filename) ||
        !session.analyses.has(selected.filename)
      )
        throw new TypeError("A request-import bootstrap differs from its checked source module");
    }
  }

  validateRequestImportDescriptorReexports(
    session,
    origin,
    resolver,
    options.requestImportRoots,
    options.requestImportDescriptorReexports,
  );
  const entries = Object.freeze([...session.analyses].map((entry) => Object.freeze(entry)));
  const preparedModules: PreparedNativeModule[] = [];
  const emissionDiagnostics = new Map<string, CompileResult["diagnostics"]>();

  for (const [filename, analysis] of entries) {
    const currentFingerprint = analysisFingerprint(analysis);

    if (currentFingerprint === undefined)
      throw new TypeError(`Prepared native emission rejected changed analysis: ${filename}`);

    const emissionAnalysis = checkedAnalysis(analysis)?.fact.emissionAnalysis ?? analysis;
    const emissionFingerprint = analysisFingerprint(emissionAnalysis);

    if (emissionFingerprint === undefined)
      throw new TypeError(
        `Prepared native emission rejected changed emission analysis: ${filename}`,
      );

    const authoredSource = origin.population.find((module) => module.filename === filename);
    const moduleOptions = projectModuleOptions(filename, options, resolver);
    const prepared = prepareAnalysisEmission(
      emissionAnalysis,
      moduleOptions.compileOptions,
      true,
      authoredSource ? { analysis, source: authoredSource.source } : undefined,
    );
    const optionsSnapshot = preparedAnalysisOptions(prepared);
    const outcome = preparedAnalysisOutcome(prepared);

    if (outcome.kind === "diagnostics") {
      if (!outcome.diagnostics.some((item) => item.severity === "error"))
        throw new TypeError(
          `Prepared native emission has no Program or blocking diagnostic: ${filename}`,
        );

      emissionDiagnostics.set(filename, outcome.diagnostics);
      continue;
    }

    const generatedModuleEdges = preparedAnalysisImportEdges(prepared);
    const moduleEdges = Object.freeze(
      generatedModuleEdges.map((edge) => {
        const authoredSpan = edge.span
          ? preparedAnalysisAuthoredSpan(prepared, edge.span)
          : undefined;

        if (authoredSpan === undefined) return edge;

        return Object.freeze({
          ...edge,
          authoredLocation: Object.freeze({
            filename,
            span: authoredSpan,
          }),
        });
      }),
    );
    const requestImportSites = preparedNativeRequestImportSitesForModule(
      prepared,
      analysis,
      filename,
      origin,
    );

    if (
      requestImportSites.some((site) => {
        const matches = (edge: GeneratedNativeImportEdge): boolean =>
          generatedModuleEdges.includes(edge) &&
          edge.kind === "dynamic-finite" &&
          edge.importer === site.sourceFilename &&
          edge.specifiers.length === 1 &&
          edge.specifiers[0] === site.specifier &&
          edge.span.start === site.span.start &&
          edge.span.end === site.span.end;

        return !matches(site.actualThunkEdge) || !matches(site.actualFallbackEdge);
      })
    )
      throw new TypeError("A prepared request-import site lost its actual generated import edges");

    const requestImportSitesEncoding = encodePreparedRequestImportSites(requestImportSites);
    const descriptorReexports = preparedNativeRequestImportDescriptorReexportsForModule(
      prepared,
      analysis,
      filename,
      origin,
    );
    const descriptorReexportsEncoding =
      encodePreparedRequestImportDescriptorReexports(descriptorReexports);
    const bootstrap = preparedAnalysisRequestImportBootstrap(prepared);

    if (bootstrap?.role !== moduleOptions.compileOptions.requestImportBootstrapRole)
      throw new TypeError("A request-import bootstrap lost its selected checked Program");

    preparedModules.push(
      Object.freeze({
        filename,
        analysis,
        analysisFingerprint: currentFingerprint,
        emissionAnalysis,
        emissionFingerprint,
        options: optionsSnapshot,
        resolver: moduleOptions.resolver,
        prepared,
        moduleEdges,
        requestImportSites,
        ...(requestImportSitesEncoding === undefined ? {} : { requestImportSitesEncoding }),
        descriptorReexports,
        ...(bootstrap ? { bootstrap } : {}),
        ...(descriptorReexportsEncoding === undefined ? {} : { descriptorReexportsEncoding }),
      }),
    );
  }

  if (emissionDiagnostics.size)
    return Object.freeze({
      kind: "diagnostics" as const,
      checking: mergeEmissionDiagnostics(checking, emissionDiagnostics),
    });

  if (preparedModules.length !== entries.length)
    throw new TypeError(
      "Prepared native emission did not retain a Program for every checked module",
    );

  if (options.requestImportBootstrap) {
    const { entry, bridge, nativeOwner } = options.requestImportBootstrap;
    const entryProgram = preparedModules.find((module) => module.filename === entry.filename);
    const bridgeProgram = preparedModules.find((module) => module.filename === bridge.filename);

    if (
      !resolver ||
      entryProgram?.bootstrap?.role !== "entry" ||
      bridgeProgram?.bootstrap?.role !== "bridge"
    )
      throw new TypeError("The private Native bootstrap has no complete checked Programs");

    const bridgeTarget = resolver.resolve(entry.filename, entryProgram.bootstrap.importSpecifier);
    const ownerTarget = resolver.resolve(bridge.filename, bridgeProgram.bootstrap.importSpecifier);
    const capturedOwners = resolver.capturedSources.filter(
      (item) =>
        normalizeFilename(item.filename) === normalizeFilename(nativeOwner.filename) &&
        item.digest === nativeOwner.digest,
    );

    if (
      bridgeTarget.kind !== "resolved" ||
      normalizeFilename(bridgeTarget.filename) !== normalizeFilename(bridge.filename) ||
      bridgeTarget.source !== bridge.source ||
      ownerTarget.kind !== "resolved" ||
      ownerTarget.filename !== carrierOrigin?.issuerFilename ||
      normalizeFilename(ownerTarget.filename) !== normalizeFilename(nativeOwner.filename) ||
      ownerTarget.digest !== nativeOwner.digest ||
      capturedOwners.length !== 1 ||
      capturedOwners[0]?.source !== ownerTarget.source
    )
      throw new TypeError(
        "The private Native bootstrap imports differ from the selected bridge or owner leaf",
      );

    const ownerProgram = parseSync(ownerTarget.filename, ownerTarget.source, {
      sourceType: "module",
    });
    const readerImports = ownerProgram.program.body.filter(
      (node) =>
        node.type === "ImportDeclaration" &&
        node.importKind !== "type" &&
        node.source.value === requestImportCarrierPackage &&
        node.specifiers.some(
          (binding) =>
            binding.type === "ImportSpecifier" &&
            binding.importKind !== "type" &&
            requestImportName(binding.imported) === "readNativeRequestImportCarrier",
        ),
    );

    if (ownerProgram.errors.length || readerImports.length !== 1)
      throw new TypeError("The checked Native Owner does not import the carrier reader");
  }

  assertPreparedRequestImportDescriptorBindings(preparedModules, options.requestImportRoots);

  const modules: readonly PreparedNativeModule[] = Object.freeze(preparedModules);
  const edges = Object.freeze(preparedModules.flatMap((module) => module.moduleEdges ?? []));
  const handle = Object.freeze({}) as PreparedNativeEmission;

  preparedNativeEmissions.set(handle, {
    session,
    origin,
    checking,
    sessionResolver,
    resolver,
    resumeExpectation: sessionResolver?.resumeCheckingExpectation,
    entries,
    modules,
    edges,
    consumed: false,
  });

  return Object.freeze({ kind: "ready" as const, prepared: handle });
}

/**
 * @internal Return immutable requests from the exact prepared server Programs without consuming
 * the handle.
 * @param session Exact session used to issue the handle.
 * @param prepared Opaque prepared server emission handle.
 * @param requestInput Optional original request root that must belong to this prepared Program.
 * @returns The immutable requests collected from its generated Programs.
 * @throws TypeError if the handle or its required request input is invalid or has changed.
 */
export function preparedNativeImportEdges(
  session: CheckingSession,
  prepared: PreparedNativeEmission,
  requestInput?: {
    readonly module: VirtualModule;
    readonly resolver: ModuleResolver;
    readonly runtimeModule: string;
  },
): readonly PreparedNativeImportEdge[] {
  const state = validatePreparedNativeEmission(session, prepared);

  if (requestInput) {
    const { filename, source } = requestInput.module;
    const authored = state.origin.population.find((input) => input.filename === filename);
    const fact = state.origin.analyses.get(filename);
    const module = state.modules.find((candidate) => candidate.filename === filename);
    const resolver = state.sessionResolver;
    const identity = resolver?.capturedPathIdentity(filename);
    const resolverInput = identity
      ? resolver?.capturedSources.find((input) => input.filename === identity.canonicalPath)
      : undefined;

    if (
      !authored ||
      authored.source !== source ||
      !fact ||
      fact.sourceDigest !== authored.sourceDigest ||
      session.views.get(authored.nativeKey) !== fact.checkingView ||
      fact.checkingView.source !== fact.checkingViewSource ||
      !module ||
      module.analysis !== fact.analysis ||
      module.emissionAnalysis !== fact.emissionAnalysis ||
      module.options.filename !== filename ||
      module.options.browserTarget !== false ||
      module.options.renderTarget !== "server" ||
      module.options.runtimeModule !== requestInput.runtimeModule ||
      preparedAnalysisOutcome(module.prepared).kind !== "program" ||
      resolver !== requestInput.resolver ||
      state.resolver !== resolver ||
      module.resolver !== resolver ||
      !resolverInput ||
      resolverInput.source !== authored.source ||
      resolverInput.digest !== authored.sourceDigest
    )
      throw new TypeError("The native request input differs from its original checked Program");
  }

  return state.edges;
}

/** @internal Return the request-import-only resolver fork owned by this prepared emission. */
export function preparedNativeRequestImportResolver(
  session: CheckingSession,
  prepared: PreparedNativeEmission,
): ModuleResolver {
  const state = validatePreparedNativeEmission(session, prepared);

  if (
    !state.resolver ||
    !state.sessionResolver ||
    state.resolver === state.sessionResolver ||
    !state.resolver.preservesGeneratedForkOf(state.sessionResolver)
  )
    throw new TypeError("The prepared request-import resolver fork is unavailable");

  return state.resolver;
}

/** @internal Read generated request-import sites from the exact prepared server Programs. */
export function preparedNativeRequestImportSites(
  session: CheckingSession,
  prepared: PreparedNativeEmission,
): readonly PreparedNativeRequestImportSite[] {
  const state = validatePreparedNativeEmission(session, prepared);

  assertPreparedRequestImportSitesUnchanged(state.modules);

  return Object.freeze(state.modules.flatMap((module) => module.requestImportSites));
}

/** @internal Read checked Page descriptor re-exports from the exact prepared server Programs. */
export function preparedNativeRequestImportDescriptorReexports(
  session: CheckingSession,
  prepared: PreparedNativeEmission,
): readonly PreparedNativeRequestImportDescriptorReexport[] {
  const state = validatePreparedNativeEmission(session, prepared);

  assertPreparedRequestImportSitesUnchanged(state.modules);

  return Object.freeze(state.modules.flatMap((module) => module.descriptorReexports));
}

function preparedNativeRequestImportSitesForModule(
  prepared: PreparedAnalysisEmission,
  analysis: ModuleAnalysis,
  filename: string,
  origin: CheckedSourceOrigin,
): readonly PreparedNativeRequestImportSite[] {
  const generatedSites = preparedAnalysisRequestImportSites(prepared);

  if (generatedSites.length === 0) return Object.freeze([]);

  const checked = checkedAnalysis(analysis);

  if (
    !checked ||
    checked.origin !== origin ||
    checked.fact.filename !== filename ||
    checked.fact.sourceDigest !== analysis.authoredSourceDigest
  )
    throw new TypeError("A prepared request-import site has no exact checked source digest");

  return Object.freeze(
    generatedSites.map((site) => {
      if (!site.actualOriginalSource || !site.actualOriginalComponent)
        throw new TypeError("A prepared request-import site has no checked original-node join");

      const authoredSpan = preparedAnalysisAuthoredSpan(prepared, site.span);

      return Object.freeze({
        ...site,
        sourceFilename: filename,
        sourceDigest: `sha256-${checked.fact.sourceDigest}`,
        ...(authoredSpan
          ? {
              authoredLocation: Object.freeze({
                filename,
                span: authoredSpan,
              }),
            }
          : {}),
      });
    }),
  );
}

function preparedNativeRequestImportDescriptorReexportsForModule(
  prepared: PreparedAnalysisEmission,
  analysis: ModuleAnalysis,
  filename: string,
  origin: CheckedSourceOrigin,
): readonly PreparedNativeRequestImportDescriptorReexport[] {
  const generatedReexports = preparedAnalysisRequestImportDescriptorReexports(prepared);

  if (generatedReexports.length === 0) return Object.freeze([]);

  const checked = checkedAnalysis(analysis);

  if (
    !checked ||
    checked.origin !== origin ||
    checked.fact.filename !== filename ||
    checked.fact.sourceDigest !== analysis.authoredSourceDigest
  )
    throw new TypeError("A Page descriptor re-export has no exact checked composition digest");

  return Object.freeze(
    generatedReexports.map((reexport) => {
      if (
        reexport.compositionFilename !== filename ||
        reexport.compositionSourceDigest !== `sha256-${checked.fact.sourceDigest}` ||
        !reexport.actualPageImport ||
        !reexport.actualOriginalPageImport ||
        !reexport.actualOriginalPageImportSpecifier ||
        !reexport.actualReexport ||
        !reexport.actualReexportEdge ||
        reexport.actualReexportEdge.kind !== "re-export" ||
        reexport.actualReexportEdge.importer !== filename ||
        reexport.actualReexportEdge.specifier !== reexport.pageImportSpecifier
      )
        throw new TypeError(
          "A Page descriptor re-export has no exact checked import and edge join",
        );

      const authoredSpan = preparedAnalysisAuthoredSpan(prepared, reexport.normalizedImportSpan);

      return Object.freeze({
        ...reexport,
        compositionSourceDigest: `sha256-${checked.fact.sourceDigest}`,
        ...(authoredSpan
          ? {
              authoredLocation: Object.freeze({
                filename,
                span: authoredSpan,
              }),
            }
          : {}),
      });
    }),
  );
}

function encodePreparedRequestImportSites(
  sites: readonly PreparedNativeRequestImportSite[],
): string | undefined {
  if (sites.length === 0) return undefined;

  const encoding = checkedOutputDataEncoding(sites, true);

  if (encoding === undefined)
    throw new TypeError("Prepared request-import site evidence is not closed plain data");

  return encoding;
}

function encodePreparedRequestImportDescriptorReexports(
  reexports: readonly PreparedNativeRequestImportDescriptorReexport[],
): string | undefined {
  if (reexports.length === 0) return undefined;

  const encoding = checkedOutputDataEncoding(reexports, true);

  if (encoding === undefined)
    throw new TypeError("Prepared Page descriptor re-export evidence is not closed plain data");

  return encoding;
}

function assertPreparedRequestImportSitesUnchanged(modules: readonly PreparedNativeModule[]): void {
  for (const module of modules) {
    if (
      module.requestImportSites.length > 0 &&
      (module.requestImportSitesEncoding === undefined ||
        checkedOutputDataEncoding(module.requestImportSites, true) !==
          module.requestImportSitesEncoding)
    )
      throw new TypeError("Prepared request-import site AST references changed before emission");

    if (
      module.descriptorReexports.length > 0 &&
      (module.descriptorReexportsEncoding === undefined ||
        checkedOutputDataEncoding(module.descriptorReexports, true) !==
          module.descriptorReexportsEncoding)
    )
      throw new TypeError(
        "Prepared Page descriptor re-export AST references changed before emission",
      );
  }
}

/** @internal Capture resolver-owned source material after prepared requests have been resolved.
 * @param session Exact active session used to issue the handle.
 * @param prepared Opaque prepared server emission handle.
 * @returns Immutable conditions, sources, manifests, requests, and generated-alias origins from
 * the session resolver or its request-import-only generated fork. This snapshot does not assert graph completeness.
 * @throws TypeError synchronously if the session, handle, resolver, or request correspondence is
 * invalid, inactive, changed, consumed, or missing.
 */
export function capturePreparedNativeResolution(
  session: CheckingSession,
  prepared: PreparedNativeEmission,
): CapturedNativeEmissionResolution {
  const state = validatePreparedNativeEmission(session, prepared);
  const resolver = state.resolver;

  if (
    !resolver ||
    !state.sessionResolver ||
    checkedSessionModuleResolver(session) !== state.sessionResolver ||
    (resolver !== state.sessionResolver &&
      !resolver.preservesGeneratedForkOf(state.sessionResolver))
  )
    throw new TypeError("Prepared native emission has no session-owned module resolver");

  if (!state.capturedResolution) {
    const origins = resolver.capturedGeneratedAliasOrigins;
    const nativeKeysByFilename = new Map<string, string>();

    for (const input of state.origin.population) {
      nativeKeysByFilename.set(input.filename, input.nativeKey);
      nativeKeysByFilename.set(normalizeFilename(input.filename), input.nativeKey);
      nativeKeysByFilename.set(normalizeFilename(input.nativeKey), input.nativeKey);
    }

    for (const module of state.modules) {
      const specifier = module.options.runtimeModule;
      const alias = origins.find(
        (origin) =>
          origin.aliasSpecifier === specifier &&
          origin.selectionKind === "framework-package" &&
          origin.requestSpecifier === "hesperia/runtime" &&
          origin.packageName === "hesperia" &&
          origin.packageSubpath === "./runtime",
      );

      if (
        !specifier ||
        !alias ||
        !module.moduleEdges?.some(
          (edge) =>
            edge.kind === "compiler-generated" &&
            edge.importer === module.filename &&
            edge.specifier === specifier,
        )
      )
        continue;

      const nativeKey =
        nativeKeysByFilename.get(module.filename) ??
        nativeKeysByFilename.get(normalizeFilename(module.filename));

      if (nativeKey === undefined) continue;
      const identity = resolver.capturedPathIdentity(nativeKey);

      if (!identity) continue;

      const previous = resolver.capturedRequestEdge(nativeKey, specifier);
      const selected = resolver.resolve(identity.canonicalPath, specifier);
      const currentIdentity = resolver.capturedPathIdentity(nativeKey);
      const current = resolver.capturedRequestEdge(nativeKey, specifier);

      if (
        selected.kind !== "resolved" ||
        selected.filename !== alias.resolvedFilename ||
        selected.digest !== alias.resolvedDigest ||
        !currentIdentity ||
        currentIdentity.lexicalPath !== identity.lexicalPath ||
        currentIdentity.canonicalPath !== identity.canonicalPath ||
        !current ||
        normalizeFilename(current.from) !== normalizeFilename(identity.canonicalPath) ||
        current.specifier !== specifier ||
        current.outcome !== "resolved" ||
        current.resolvedFilename !== alias.resolvedFilename ||
        current.resolvedDigest !== alias.resolvedDigest ||
        (previous !== undefined && !sameModuleResolutionEdgeV2(previous, current))
      )
        throw new TypeError("Prepared native runtime request changed its captured origin or path");
    }
  }

  const snapshot = snapshotModuleResolution(resolver);
  const pathIdentities = preparedRequestsObserved(
    state.edges,
    state.origin.population,
    snapshot.edges,
    resolver,
  );

  if (!pathIdentities)
    throw new TypeError("Prepared native requests are absent from the session resolver snapshot");

  if (state.capturedResolution && !sameModuleResolution(state.capturedResolution, snapshot))
    throw new TypeError("Prepared native resolver snapshot changed after capture");

  if (
    state.capturedPathIdentities &&
    !sameCapturedPathIdentities(state.capturedPathIdentities, pathIdentities)
  )
    throw new TypeError("Prepared native resolver path identities changed after capture");

  state.capturedResolution ??= snapshot;
  state.capturedPathIdentities ??= pathIdentities;

  return state.capturedResolution;
}

class StaticEntriesEmissionCapture {
  readonly #prepared: PreparedNativeEmission;

  constructor(prepared: PreparedNativeEmission) {
    this.#prepared = prepared;
  }

  belongsTo(prepared: PreparedNativeEmission): boolean {
    return this.#prepared === prepared;
  }
}

/** @internal Actual checked callback ownership attached to one prepared native emission. */
export type PreparedStaticEntriesCapture = StaticEntriesEmissionCapture;

/** @internal Emitted source correspondence; the opaque capture retains native authority. */
export interface CapturedStaticEntriesEmissionV1 extends CheckedStaticEntriesProjectionV1 {
  readonly entryModule: { readonly filename: string; readonly code: string };
  readonly compilerGeneratedImports: readonly PreparedNativeImportEdge[];
  readonly routeModule: { readonly filename: string; readonly code: string };
  readonly importerModule: { readonly filename: string; readonly code: string };
  readonly resolution: CapturedNativeEmissionResolution;
}

interface StaticEntriesEmissionState {
  readonly session: CheckingSession;
  readonly prepared: PreparedNativeEmission;
  readonly preparedState: PreparedNativeEmissionState;
  readonly binding: CheckedStaticEntriesBinding;
  readonly routeModule: PreparedNativeModule;
  readonly importerModule: PreparedNativeModule;
  readonly entryModule: PreparedNativeModule;
  readonly entryEdges: readonly PreparedNativeImportEdge[];
  readonly projection: CheckedStaticEntriesProjectionV1;
  compilation?: ProjectCompilation;
  routeResult?: CompileResult;
  importerResult?: CompileResult;
  entryResult?: CompileResult;
  emission?: CapturedStaticEntriesEmissionV1;
}

const staticEntriesEmissions = new WeakMap<
  PreparedStaticEntriesCapture,
  StaticEntriesEmissionState
>();

/** @internal Bind a same-Program own callback/importer to the exact still-active prepared emission. */
export async function capturePreparedStaticEntries(
  session: CheckingSession,
  prepared: PreparedNativeEmission,
  input: {
    readonly routeFilename: string;
    readonly importerFilename: string;
    readonly entryFilename: string;
  },
): Promise<PreparedStaticEntriesCapture> {
  const state = validatePreparedNativeEmission(session, prepared);
  const binding = await captureCheckedStaticEntriesBinding(
    session,
    input.routeFilename,
    input.importerFilename,
  );
  const projection = checkedStaticEntriesBindingProjection(session, binding);

  if (
    validatePreparedNativeEmission(session, prepared) !== state ||
    checkedStaticEntriesBindingOrigin(session, binding) !== state.origin
  )
    throw new TypeError("The entries callback belongs to a different native emission owner");

  const routeModule = state.modules.find((module) => module.filename === projection.routeFilename);
  const importerModule = state.modules.find(
    (module) => module.filename === projection.importerFilename,
  );
  const entryModule = state.modules.find(
    (module) => normalizeFilename(module.filename) === normalizeFilename(input.entryFilename),
  );

  if (
    !routeModule ||
    !importerModule ||
    !entryModule ||
    routeModule.analysis !== session.analyses.get(projection.routeFilename) ||
    importerModule.analysis !== session.analyses.get(projection.importerFilename) ||
    entryModule.analysis !== session.analyses.get(entryModule.filename)
  )
    throw new TypeError("The prepared native emission does not own the checked entries modules");

  const entryEdges = Object.freeze(
    state.edges.filter(
      (edge) =>
        edge.kind === "compiler-generated" &&
        normalizeFilename(edge.importer) === normalizeFilename(entryModule.filename),
    ),
  );

  if (entryEdges.length === 0)
    throw new TypeError(
      "The prepared entries role has no original compiler-generated Runtime request",
    );

  const capture = new StaticEntriesEmissionCapture(prepared);

  Object.freeze(capture);

  staticEntriesEmissions.set(capture, {
    session,
    prepared,
    preparedState: state,
    binding,
    routeModule,
    importerModule,
    entryModule,
    entryEdges,
    projection,
  });
  (state.staticEntries ??= new Set()).add(capture);

  return capture;
}

function retainStaticEntriesEmission(
  compilation: ProjectCompilation,
  state: PreparedNativeEmissionState,
): void {
  for (const capture of state.staticEntries ?? []) {
    const record = staticEntriesEmissions.get(capture);

    if (
      !record ||
      record.preparedState !== state ||
      record.compilation ||
      checkedStaticEntriesBindingOrigin(record.session, record.binding) !== state.origin
    )
      throw new TypeError("The entries emission capture is foreign, inactive or already emitted");

    const routeResult = compilation.modules.get(record.routeModule.filename);
    const importerResult = compilation.modules.get(record.importerModule.filename);
    const entryResult = compilation.modules.get(record.entryModule.filename);

    if (!routeResult || !importerResult || !entryResult)
      throw new TypeError("The native emission omitted an owned entries route or importer");

    const resolution = capturedNativeEmissionResolution(compilation);

    record.compilation = compilation;
    record.routeResult = routeResult;
    record.importerResult = importerResult;
    record.entryResult = entryResult;
    record.emission = Object.freeze({
      ...record.projection,
      entryModule: Object.freeze({ filename: record.entryModule.filename, code: entryResult.code }),
      compilerGeneratedImports: record.entryEdges,
      routeModule: Object.freeze({ filename: record.routeModule.filename, code: routeResult.code }),
      importerModule: Object.freeze({
        filename: record.importerModule.filename,
        code: importerResult.code,
      }),
      resolution,
    });
  }
}

/** @internal Read immutable emission correspondence only while its actual checking owner remains live. */
export function capturedStaticEntriesEmission(
  compilation: ProjectCompilation,
  capture: PreparedStaticEntriesCapture,
): CapturedStaticEntriesEmissionV1 {
  const record = staticEntriesEmissions.get(capture);

  if (
    !record ||
    !capture.belongsTo(record.prepared) ||
    record.compilation !== compilation ||
    !record.emission ||
    record.preparedState.session !== record.session ||
    checkedStaticEntriesBindingOrigin(record.session, record.binding) !==
      record.preparedState.origin ||
    compilation.modules.get(record.routeModule.filename) !== record.routeResult ||
    compilation.modules.get(record.importerModule.filename) !== record.importerResult ||
    compilation.modules.get(record.entryModule.filename) !== record.entryResult ||
    record.entryResult?.code !== record.emission.entryModule.code ||
    record.emission.compilerGeneratedImports !== record.entryEdges ||
    record.routeResult?.code !== record.emission.routeModule.code ||
    record.importerResult?.code !== record.emission.importerModule.code ||
    capturedNativeEmissionResolution(compilation) !== record.emission.resolution
  )
    throw new TypeError("The captured entries emission or original native owner changed");

  return record.emission;
}

/** @internal Join original loaded namespaces and callback to the same live prepared/emitted Program. */
export function assertCapturedStaticEntriesNamespaces(
  compilation: ProjectCompilation,
  capture: PreparedStaticEntriesCapture,
  source: {
    readonly routeImporterNamespace: object;
    readonly routeNamespace: object;
    readonly routeConfiguration: object;
    readonly entriesCallback: () => unknown;
  },
): void {
  capturedStaticEntriesEmission(compilation, capture);

  const record = staticEntriesEmissions.get(capture);

  if (!record) throw new TypeError("The entries callback has no retained native emission");

  assertCheckedStaticEntriesNamespaces(record.session, record.binding, source);
}

/** @internal Consume and emit the exact Programs previously exposed to the resolver gate.
 * @param session Exact active session used to issue the handle.
 * @param prepared Opaque prepared server emission handle.
 * @returns The finalized checking result and emitted modules.
 * The handle stays consumed if printing or lowering throws.
 * @throws TypeError synchronously if the handle is invalid, inactive, changed, or consumed.
 */
export function emitPreparedNativeEmission(
  session: CheckingSession,
  prepared: PreparedNativeEmission,
): ProjectCompilation {
  const state = validatePreparedNativeEmission(session, prepared);

  assertPreparedRequestImportSitesUnchanged(state.modules);
  state.consumed = true;
  const compilation = finalizeProjectCompilation(
    state.session,
    state.checking,
    state.modules,
    true,
  );

  assertPreparedRequestImportSitesUnchanged(state.modules);
  state.completedCompilation = compilation;
  state.completedRequestImportModules = completedRequestImportModuleStates(
    state.modules,
    compilation,
    state.origin,
  );

  if (state.capturedResolution) retainCapturedNativeEmissionResolution(compilation, state);

  retainStaticEntriesEmission(compilation, state);

  return compilation;
}

/**
 * @internal Open the ordinary discovery-to-final Native checking continuation.
 * The traversal takes its root roster from the live prepared server Program.
 */
export async function openConfiguredNativeCheckingProject(
  session: CheckingSession,
  prepared: PreparedNativeEmission,
  input: {
    readonly dispatcher: VirtualModule;
    readonly resolver: ModuleResolver;
    readonly runtimeModule: string;
    readonly additionalRoots: readonly string[];
  },
) {
  const state = validatePreparedNativeEmission(session, prepared);
  const { dispatcher, resolver, runtimeModule } = input;
  const request = Object.freeze({ filename: dispatcher.filename, source: dispatcher.source });
  const roots = Object.freeze([request.filename, ...input.additionalRoots]);

  preparedNativeImportEdges(session, prepared, { module: request, resolver, runtimeModule });

  if (
    configuredDiscoverySessions.has(session) ||
    roots.some((root) => !state.modules.some((module) => module.filename === root))
  )
    throw new TypeError("Configured discovery requires unique custody of prepared request roots");

  configuredDiscoverySessions.add(session);
  let cancelled = false;
  const cancel = () => {
    cancelled = true;
  };
  const current = () => !cancelled && state.origin.isActive() && !state.consumed;
  const discovery = await captureOrdinaryPageDiscovery(session, request, resolver, current);

  validatePreparedNativeEmission(session, prepared);
  let rootsTaken = false;
  let sealed = false;

  const walker = configuredRequestWalker(
    discovery.root,
    roots,
    request.filename,
    discovery.firstComposition,
    runtimeModule,
    resolver,
    state.edges,
    state.entries.map(([filename]) => filename),
    state.origin.population,
    () => current() && !sealed,
    () => rootsTaken,
  );
  let transferred = false;

  return Object.freeze({
    createResolver: walker.createResolver,
    walk: walker.walk,
    cancel() {
      if (!transferred) cancel();
    },
    takeRoots(): readonly string[] {
      validatePreparedNativeEmission(session, prepared);

      if (!current() || rootsTaken)
        throw new TypeError("Configured discovery roots are unavailable");

      rootsTaken = true;
      return roots;
    },
    seal(server: ProjectCompilation, resume: ProjectCompilation, traversal: ConfiguredNativeWalk) {
      if (cancelled || !rootsTaken || sealed)
        throw new TypeError("Configured discovery has no consumed request roster to seal");

      if (!walker.owns(traversal))
        throw new TypeError("Configured discovery requires its completed Native walk");

      sealed = true;
      const traversedRoots = traversal.requestRoots;
      const visited = new Set(traversal.requestModules.map(normalizeFilename));

      if (
        traversedRoots !== roots ||
        !roots.every(
          (root, i) => root === traversedRoots[i] && visited.has(normalizeFilename(root)),
        ) ||
        !discovery.pages.every(
          (page) =>
            visited.has(page.composition) &&
            visited.has(page.page) &&
            page.actions.every(
              (action) => visited.has(action.route) && visited.has(action.artifact),
            ),
        ) ||
        cancelled
      )
        throw new TypeError(
          "The completed native traversal lost its configured Page roots or loaders",
        );

      sealPreparedNativeRenderPair(session, prepared, server, resume);
      if (cancelled) throw new TypeError("Configured discovery was cancelled during sealing");
      transferred = true;
      let reserved = false;
      const intact = () =>
        state.completedCompilation === server &&
        state.completedResumeCompilation === resume &&
        checkedRenderPair(server, resume) !== undefined &&
        !cancelled;

      return Object.freeze({
        cancel,
        reserve<T extends ProjectCheckingOptions>(ingredients: T) {
          if (cancelled || reserved)
            throw new TypeError("Configured discovery has no available final reservation");

          reserved = true;

          if (targetFor(ingredients).kind === "terminal-cli")
            throw new TypeError("Configured discovery cannot reserve terminal checking options");

          const options = Object.freeze({ ...ingredients });

          inheritTarget(ingredients, options);

          if (
            normalizeFilename(resolve(options.root ?? process.cwd())) !==
              normalizeFilename(discovery.root) ||
            options.browserTarget !== false ||
            !options.resolution ||
            options.renderTarget === "resume" ||
            targetFor(options).kind === "terminal-cli" ||
            !intact()
          )
            throw new TypeError("Configured discovery cannot reserve these final native options");

          let armed = false;

          return Object.freeze({
            options,
            cancel,
            arm(modules: readonly VirtualModule[], selected: ConfiguredNativePageDispatch) {
              if (cancelled || armed)
                throw new TypeError("Configured final checking is no longer available to arm");

              armed = true;
              const roster = modules.map((module) => ({
                module,
                filename: module.filename,
                source: module.source,
              }));
              const selection = snapshotConfiguredNativeDispatch(selected);

              if (
                !matchesDiscoveredPageSelection(discovery, request.source, selection) ||
                !intact()
              )
                throw new TypeError("The final Page selection differs from checked discovery");

              let spent = false;

              return async (
                presentedModules: readonly VirtualModule[],
                presentedOptions: ProjectCheckingOptions,
              ) => {
                if (
                  presentedOptions !== options ||
                  presentedModules !== modules ||
                  spent ||
                  cancelled
                )
                  throw new TypeError(
                    "Configured final checking requires its unspent original inputs",
                  );

                spent = true;

                if (
                  roster.length !== modules.length ||
                  !roster.every(
                    (row, i) =>
                      modules[i] === row.module &&
                      row.module.filename === row.filename &&
                      row.module.source === row.source,
                  ) ||
                  !intact()
                )
                  throw new TypeError(
                    "Configured discovery or the original final module roster changed",
                  );

                const opened = await openVerifiedConfiguredNativeProject(
                  modules,
                  options,
                  selection,
                );

                if (!intact()) {
                  await opened.dispose();
                  throw new TypeError("Configured discovery was superseded during the final open");
                }

                return opened;
              };
            },
          });
        },
      });
    },
  });
}

function matchesDiscoveredPageSelection(
  discovery: Awaited<ReturnType<typeof captureOrdinaryPageDiscovery>>,
  dispatcherSource: string,
  selection: ConfiguredNativePageDispatch,
): boolean {
  const key = (filename: string) => normalizeFilename(resolve(discovery.root, filename));

  return !(
    key(selection.dispatcher.filename) !== discovery.dispatcher ||
    selection.dispatcher.source !== dispatcherSource ||
    selection.pages.length !== discovery.pages.length ||
    !discovery.pages.every((original, index) => {
      const page = selection.pages[index];

      return (
        page &&
        original.routeId === page.routeId &&
        original.composition === key(page.composition.filename) &&
        original.compositionSpecifier === page.compositionSpecifier &&
        original.page === key(page.page.filename) &&
        original.source === page.page.source &&
        original.pageSpecifier === page.pageSpecifier &&
        original.actions.length === page.actions.length &&
        original.actions.every((action, i) => {
          const final = page.actions[i];

          return (
            final &&
            final.routeId === action.routeId &&
            key(final.sourceFilename) === action.route &&
            final.sourceDigest === action.digest &&
            key(final.module.filename) === action.artifact &&
            final.module.source === action.source &&
            final.dispatcherSpecifier === action.specifier
          );
        })
      );
    })
  );
}

/** @internal Bind the actual resume compilation to the server emitted by this prepared handle. */
export function sealPreparedNativeRenderPair(
  session: CheckingSession,
  prepared: PreparedNativeEmission,
  server: ProjectCompilation,
  resume: ProjectCompilation,
): void {
  const state = preparedNativeEmissions.get(prepared);

  if (
    !state ||
    !state.consumed ||
    state.session !== session ||
    !state.origin.isActive() ||
    (state.resumeExpectation !== undefined &&
      (!state.sessionResolver ||
        state.sessionResolver.resumeCheckingExpectation !== state.resumeExpectation ||
        !state.sessionResolver.resumeCheckingIntact())) ||
    state.completedCompilation !== server ||
    state.completedResumeCompilation !== undefined ||
    !checkedRenderPair(server, resume) ||
    (state.resumeExpectation !== undefined &&
      !preparedResumeDeclarationsMatch(state.resumeExpectation, server, resume))
  )
    throw new TypeError("Prepared native render pair is invalid or changed");

  state.completedResumeCompilation = resume;
}

/** @internal Verify exact final compilations still belong to their prepared server handle. */
export function assertPreparedNativeRenderPair(
  prepared: PreparedNativeEmission,
  server: ProjectCompilation,
  resume: ProjectCompilation,
  expectation: ModuleResolver["resumeCheckingExpectation"],
): void {
  const state = preparedNativeEmissions.get(prepared);

  if (
    !state ||
    !state.sessionResolver ||
    expectation === undefined ||
    state.resumeExpectation !== expectation ||
    state.sessionResolver.resumeCheckingExpectation !== expectation ||
    !state.sessionResolver.resumeCheckingIntact() ||
    state.completedCompilation !== server ||
    state.completedResumeCompilation !== resume ||
    !checkedRenderPair(server, resume) ||
    !preparedResumeDeclarationsMatch(expectation, server, resume)
  )
    throw new TypeError("Prepared native render pair is unavailable or changed");
}

function preparedResumeDeclarationsMatch(
  expectation: NonNullable<ModuleResolver["resumeCheckingExpectation"]>,
  server: ProjectCompilation,
  resume: ProjectCompilation,
): boolean {
  const runtimeModule = expectation.runtimeAliasSelection.aliasSpecifier;

  for (const module of expectation.modules) {
    const finalResult = resume.modules.get(module.filename);

    if (!finalResult) return false;

    const consumed = resumeCheckingDeclaration(
      expectation.pair.server,
      expectation.pair.resume,
      module.filename,
      module.moduleId,
      module.result,
      runtimeModule,
    );
    const final = resumeCheckingDeclaration(
      server,
      resume,
      module.filename,
      module.moduleId,
      finalResult,
      runtimeModule,
    );

    if (consumed === undefined || final === undefined || consumed !== final) return false;
  }

  return true;
}

/** @internal Read exact completed outputs paired with the consumed prepared request-site facts.
 * The result, code, and map are from the same `emitPreparedNativeEmission` call. The reader does
 * not claim that a prepared AST node appears at any particular position in the final code.
 */
export function completedNativeRequestImportModules(
  session: CheckingSession,
  prepared: PreparedNativeEmission,
  compilation: ProjectCompilation,
): readonly CompletedNativeRequestImportModuleV1[] {
  const state = preparedNativeEmissions.get(prepared);

  if (
    !state ||
    !state.consumed ||
    state.session !== session ||
    state.completedCompilation !== compilation ||
    state.completedRequestImportModules === undefined ||
    checkedSessionOrigin(session, state.checking) !== state.origin ||
    checkedSessionModuleResolver(session) !== state.sessionResolver ||
    (state.resolver !== state.sessionResolver &&
      (!state.resolver ||
        !state.sessionResolver ||
        !state.resolver.preservesGeneratedForkOf(state.sessionResolver))) ||
    (state.capturedPathIdentities !== undefined &&
      (!state.resolver ||
        !capturedPathIdentitiesMatch(state.resolver, state.capturedPathIdentities))) ||
    (state.capturedResolution !== undefined &&
      (!state.resolver || !resolverMatchesSnapshot(state.resolver, state.capturedResolution))) ||
    !state.origin.isActive() ||
    !isPlainOutputModuleMap(compilation.modules) ||
    hasErrorDiagnostics(compilation.checking.diagnostics) !== false
  )
    throw new TypeError("Completed request-import evidence is unavailable or changed");

  assertPreparedRequestImportSitesUnchanged(state.modules);

  const descriptorTargetFilenames = new Set(
    state.modules.flatMap((module) =>
      module.descriptorReexports.map((reexport) => reexport.pageFilename),
    ),
  );
  const expectedModules = state.modules.filter(
    (module) =>
      module.requestImportSites.length > 0 ||
      module.descriptorReexports.length > 0 ||
      module.bootstrap !== undefined ||
      descriptorTargetFilenames.has(module.filename),
  );

  if (state.completedRequestImportModules.length !== expectedModules.length)
    throw new TypeError("Completed request-import evidence is incomplete");

  for (const [index, entry] of state.completedRequestImportModules.entries()) {
    const expected = expectedModules[index];
    const result: CompileResult | undefined = Map.prototype.get.call(
      compilation.modules,
      entry.evidence.sourceFilename,
    );
    const code = result ? ownDataProperty(result, "code") : { ok: false as const };
    const map = result ? ownDataProperty(result, "map") : { ok: false as const };
    const resumeDescriptorExport = result ? emittedResumeDescriptorExport(result) : undefined;
    const currentMapEncoding = map.ok ? checkedOutputDataEncoding(map.value, true) : undefined;

    if (
      !expected ||
      !result ||
      !code.ok ||
      typeof code.value !== "string" ||
      !map.ok ||
      expected.filename !== entry.evidence.sourceFilename ||
      expected.requestImportSites !== entry.evidence.sites ||
      expected.descriptorReexports !== entry.evidence.descriptorReexports ||
      expected.bootstrap !== entry.evidence.bootstrap ||
      expected.emissionAnalysis !== entry.evidence.actualAnalysis ||
      result !== entry.evidence.actualCompileResult ||
      code.value !== entry.evidence.code ||
      map.value !== entry.evidence.map ||
      resumeDescriptorExport !== entry.evidence.resumeDescriptorExport ||
      code.value.length === 0 ||
      result.diagnostics.some((diagnostic) => diagnostic.severity === "error") ||
      (entry.evidence.mapStatus === "encoded"
        ? currentMapEncoding !== entry.evidence.mapEncoding
        : currentMapEncoding !== undefined)
    )
      throw new TypeError("A completed request-import result, code, or map changed");

    assertCompletedRequestImportBindings(entry.evidence, expected.options);
  }

  return Object.freeze(state.completedRequestImportModules.map((entry) => entry.evidence));
}

function requestImportNode(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function requestImportExpression(value: unknown): Record<string, unknown> | undefined {
  let node = requestImportNode(value);

  while (node?.type === "ParenthesizedExpression") node = requestImportNode(node.expression);
  return node;
}

function requestImportName(value: unknown): string | undefined {
  const node = requestImportExpression(value);

  return node?.type === "Identifier" && typeof node.name === "string" ? node.name : undefined;
}

function requestImportLiteral(value: unknown): string | undefined {
  const node = requestImportExpression(value);

  return node?.type === "Literal" && typeof node.value === "string" ? node.value : undefined;
}

function requestImportMember(value: unknown, property: string): string | undefined {
  const node = requestImportExpression(value);

  return node?.type === "MemberExpression" &&
    node.computed !== true &&
    requestImportName(node.property) === property
    ? requestImportName(node.object)
    : undefined;
}

function requestImportItems(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

function requestImportBindingHas(value: unknown, names: ReadonlySet<string>): boolean {
  const node = requestImportNode(value);

  if (!node) return false;
  const name = requestImportName(node);

  if (name !== undefined) return names.has(name);

  if (node.type === "AssignmentPattern" || node.type === "RestElement")
    return requestImportBindingHas(node.left ?? node.argument, names);

  if (node.type === "ArrayPattern")
    return requestImportItems(node.elements).some((element) =>
      requestImportBindingHas(element, names),
    );

  if (node.type === "ObjectPattern")
    return requestImportItems(node.properties).some((item) => {
      const property = requestImportNode(item);

      return requestImportBindingHas(
        property?.type === "RestElement" ? property.argument : property?.value,
        names,
      );
    });

  return false;
}

function requestImportNodes(
  value: unknown,
  predicate: (node: Record<string, unknown>) => boolean,
): Record<string, unknown>[] {
  const matches: Record<string, unknown>[] = [];
  const visit = (item: unknown): void => {
    if (Array.isArray(item)) {
      for (const child of item) visit(child);
      return;
    }

    const node = requestImportNode(item);

    if (!node) return;
    if (predicate(node)) matches.push(node);
    for (const child of Object.values(node)) if (child && typeof child === "object") visit(child);
  };

  visit(value);
  return matches;
}

function requestImportComponentNodes(
  value: unknown,
  owner: string,
  runtime: string,
  predicate: (node: Record<string, unknown>) => boolean,
): Record<string, unknown>[] {
  const matches: Record<string, unknown>[] = [];
  const visit = (item: unknown, parent?: Record<string, unknown>, generatorDepth = 0): void => {
    if (Array.isArray(item)) {
      for (const child of item) visit(child, parent, generatorDepth);
      return;
    }

    const node = requestImportNode(item);

    if (!node) return;

    if (
      node.type === "ArrowFunctionExpression" ||
      node.type === "FunctionDeclaration" ||
      node.type === "FunctionExpression"
    ) {
      const args = parent?.type === "CallExpression" ? requestImportItems(parent.arguments) : [];

      if (
        generatorDepth !== 0 ||
        node.type !== "FunctionExpression" ||
        node.generator !== true ||
        !parent ||
        requestImportMember(parent.callee, "runAsyncBody") !== runtime ||
        args.length !== 2 ||
        requestImportName(args[0]) !== owner ||
        args[1] !== item
      )
        return;
    }

    if (predicate(node)) matches.push(node);
    const depth = node.type === "FunctionExpression" ? generatorDepth + 1 : generatorDepth;

    for (const child of Object.values(node))
      if (child && typeof child === "object") visit(child, node, depth);
  };

  visit(value);
  return matches;
}

function assertCompletedRequestImportBootstrap(
  program: readonly unknown[],
  bootstrap: GeneratedRequestImportBootstrap,
): void {
  const one = (
    values: readonly Record<string, unknown>[],
    label: string,
  ): Record<string, unknown> => {
    if (values.length !== 1)
      throw new TypeError(`The completed Native bootstrap has no unique ${label}`);

    return values[0]!;
  };
  const declarations = (value: unknown, binding: string): Record<string, unknown>[] =>
    requestImportNodes(
      value,
      (node) => node.type === "VariableDeclarator" && requestImportName(node.id) === binding,
    );
  const args = (node: Record<string, unknown>, expected: readonly string[]): boolean => {
    const actual = requestImportItems(node.arguments);

    return (
      actual.length === expected.length &&
      expected.every((name, index) => requestImportName(actual[index]) === name)
    );
  };
  const anchors = bootstrap.actualGeneratedAnchors.map(requestImportNode);
  const added = bootstrap.actualAddedNodes.map(requestImportNode);

  if (bootstrap.actualCheckedStatements.some((item) => !requestImportNode(item)))
    throw new TypeError("A completed Native bootstrap lost its checked statement");

  if (bootstrap.role === "bridge") {
    if (
      bootstrap.actualCheckedStatements.length !== 2 ||
      anchors.length !== 4 ||
      added.length !== 2 ||
      anchors[3]?.type !== "ImportDeclaration" ||
      requestImportLiteral(anchors[3]?.source) !== bootstrap.importSpecifier
    )
      throw new TypeError("The completed Native bridge lost its generated anchors");

    for (const [index, exported] of [
      "isNativeRequestImportOwner",
      "requestOwnedModuleImport",
    ].entries()) {
      const generated = added[index];
      const generatedDeclaration = requestImportNode(generated?.declaration);
      const generatedItem = one(
        declarations(generatedDeclaration, exported),
        `${exported} generated binding`,
      );

      if (
        generated?.type !== "ExportNamedDeclaration" ||
        requestImportMember(generatedItem.init, exported) !== "bridge"
      )
        throw new TypeError("A generated Native bridge export lost its facade binding");

      const emitted = one(
        program.flatMap((value) => {
          const statement = requestImportNode(value);

          return statement?.type === "ExportNamedDeclaration"
            ? declarations(statement.declaration, exported)
            : [];
        }),
        `${exported} emitted export`,
      );

      if (requestImportMember(emitted.init, exported) !== "bridge")
        throw new TypeError("An emitted Native bridge export lost its facade binding");
    }

    const facade = one(declarations(program, "bridge"), "bridge facade");
    const call = requestImportNode(facade.init);

    if (
      call?.type !== "CallExpression" ||
      (requestImportName(call.callee) !== "createNativeModuleEntryBridge" &&
        requestImportMember(call.callee, "createNativeModuleEntryBridge") !== "nativeOwner")
    )
      throw new TypeError("The completed Native bridge facade changed");

    const direct = requestImportName(call.callee) === "createNativeModuleEntryBridge";

    assertCompletedBootstrapImport(
      program,
      bootstrap.importSpecifier,
      direct ? "createNativeModuleEntryBridge" : "nativeOwner",
      direct ? "ImportSpecifier" : "ImportNamespaceSpecifier",
    );
    return;
  }

  if (
    bootstrap.actualCheckedStatements.length !== 4 ||
    anchors.length !== 9 ||
    added.length !== 5 ||
    anchors[8]?.type !== "ImportDeclaration" ||
    requestImportLiteral(anchors[8]?.source) !== bootstrap.importSpecifier
  )
    throw new TypeError("The completed Native entry lost its generated anchors");

  const [
    ,
    generatedCreate,
    ,
    generatedConstructor,
    generatedCallback,
    generatedForward,
    generatedMake,
    generatedEntry,
  ] = anchors;

  if (
    !generatedConstructor ||
    !generatedCallback ||
    !generatedForward ||
    !generatedMake ||
    !generatedEntry ||
    requestImportItems(generatedConstructor.params)[2] !== added[0] ||
    requestImportItems(generatedCallback.params)[2] !== added[1] ||
    requestImportItems(generatedForward.arguments)[2] !== added[2] ||
    requestImportItems(generatedMake.arguments)[1] !== added[3] ||
    requestImportItems(generatedCreate?.arguments)[2] !== generatedCallback ||
    !requestImportItems(requestImportNode(generatedConstructor.body)?.body).includes(added[4]) ||
    !declarations(generatedEntry, "entry").some((item) => item.init === generatedMake)
  )
    throw new TypeError("The generated Native entry lost its sealer forwarding nodes");

  const createInput = one(declarations(program, "createInput"), "input factory");
  const inputArrow = requestImportNode(createInput.init);
  const assignments = requestImportNodes(
    inputArrow,
    (node) =>
      node.type === "AssignmentExpression" &&
      node.operator === "=" &&
      requestImportName(node.left) === "constructEntry",
  );
  const constructor = requestImportNode(one(assignments, "constructor assignment").right);
  const entry = one(
    program.flatMap((item) => {
      const statement = requestImportNode(item);
      const variable =
        statement?.type === "VariableDeclaration"
          ? statement
          : statement?.type === "ExportNamedDeclaration"
            ? requestImportNode(statement.declaration)
            : undefined;

      return requestImportItems(variable?.declarations)
        .map(requestImportNode)
        .filter(
          (declarator): declarator is Record<string, unknown> =>
            declarator?.type === "VariableDeclarator" &&
            requestImportName(declarator.id) === "entry",
        );
    }),
    "outer entry",
  );
  const awaited = requestImportNode(entry.init);
  const create =
    awaited?.type === "AwaitExpression" ? requestImportNode(awaited.argument) : undefined;
  const createArgs = requestImportItems(create?.arguments);
  const callback = requestImportNode(createArgs[2]);
  const sealer = "__hesperiaRequestImportHostSeal";
  const params = (node: Record<string, unknown> | undefined): boolean => {
    const values = requestImportItems(node?.params);

    return (
      node?.type === "ArrowFunctionExpression" &&
      values.length === 3 &&
      ["input", "pair", sealer].every((item, index) => requestImportName(values[index]) === item)
    );
  };

  if (
    create?.type !== "CallExpression" ||
    requestImportMember(create.callee, "createEntry") !== "bridge" ||
    createArgs.length !== 3 ||
    !params(constructor) ||
    !params(callback)
  )
    throw new TypeError("The completed Native entry has no fixed sealer callback chain");

  assertCompletedBootstrapImport(
    program,
    bootstrap.importSpecifier,
    "bridge",
    "ImportNamespaceSpecifier",
  );
  const forward = one(
    requestImportNodes(
      callback,
      (node) =>
        node.type === "CallExpression" && requestImportName(node.callee) === "constructEntry",
    ),
    "constructor call",
  );
  const make = one(
    requestImportNodes(
      constructor,
      (node) =>
        node.type === "CallExpression" &&
        requestImportMember(node.callee, "createFilesystemServerEntry") === "requestRuntime",
    ),
    "filesystem entry call",
  );

  if (!args(forward, ["input", "pair", sealer]) || !args(make, ["requestInput", sealer]))
    throw new TypeError("The completed Native entry did not forward the captured sealer");

  const body = requestImportItems(requestImportNode(constructor?.body)?.body);
  const entryIndex = body.findIndex((item) =>
    declarations(item, "entry").some((decl) => decl.init === make),
  );
  const guard = requestImportNode(body[entryIndex - 1]);
  const test = requestImportNode(guard?.test);
  const thrown = requestImportNode(requestImportNode(guard?.consequent)?.argument);

  if (
    entryIndex < 1 ||
    guard?.type !== "IfStatement" ||
    test?.type !== "UnaryExpression" ||
    test.operator !== "!" ||
    requestImportName(test.argument) !== sealer ||
    thrown?.type !== "NewExpression" ||
    requestImportName(thrown.callee) !== "TypeError" ||
    requestImportLiteral(requestImportItems(thrown.arguments)[0]) !==
      "The Native request entry has no captured Host sealer"
  )
    throw new TypeError("The completed Native entry has no fixed missing-sealer refusal");
}

function assertCompletedBootstrapImport(
  program: readonly unknown[],
  specifier: string,
  local: string,
  kind: "ImportSpecifier" | "ImportNamespaceSpecifier",
): void {
  const matching = program.map(requestImportNode).filter(
    (node) =>
      node?.type === "ImportDeclaration" &&
      requestImportLiteral(node.source) === specifier &&
      requestImportItems(node.specifiers).some((value) => {
        const binding = requestImportNode(value);

        return (
          binding?.type === kind &&
          requestImportName(binding.local) === local &&
          (kind !== "ImportSpecifier" || requestImportName(binding.imported) === local)
        );
      }),
  );

  if (matching.length !== 1) throw new TypeError("The completed Native bootstrap import changed");
}

function assertCompletedRequestImportBindings(
  module: CompletedNativeRequestImportModuleV1,
  options: CompileOptions,
): void {
  if (module.sites.length === 0 && module.descriptorReexports.length === 0 && !module.bootstrap)
    return;

  const parsed = parseSync(module.sourceFilename.replace(/\.[^.]+$/u, ".js"), module.code, {
    lang: "js",
    sourceType: "module",
  });

  if (parsed.errors.length)
    throw new TypeError("A completed request-import module is not valid emitted JavaScript");

  const program = parsed.program.body;

  if (module.bootstrap) assertCompletedRequestImportBootstrap(program, module.bootstrap);

  for (const site of module.sites) {
    const thunkName = requestImportName(site.actualThunkBinding);
    const ownerName = requestImportName(site.actualOwnerParameter);
    const actualClassification = requestImportNode(site.actualOwnerClassification);
    const actualRegistration = requestImportNode(site.actualRegisteredImport);
    const actualSeal = requestImportNode(site.actualCarrierSeal);
    const actualThunkDeclaration = requestImportNode(site.actualThunkDeclaration);
    const actualThunkDeclarators = requestImportItems(actualThunkDeclaration?.declarations);
    const actualThunkDeclarator = requestImportNode(actualThunkDeclarators[0]);
    const actualThunk = requestImportNode(site.actualThunk);
    const actualDescriptorExport = requestImportNode(site.actualDescriptorExport);
    const actualDescriptorDeclaration = requestImportNode(actualDescriptorExport?.declaration);
    const actualDescriptorDeclarators = requestImportItems(
      actualDescriptorDeclaration?.declarations,
    );
    const actualDescriptor = requestImportNode(actualDescriptorDeclarators[0]);
    const actualSealArgs = requestImportItems(actualSeal?.arguments);
    const actualCarrier = requestImportNode(site.actualThunkArray);
    const actualRegisteredArgs = requestImportItems(actualRegistration?.arguments);
    const actualBranch = requestImportNode(actualRegisteredArgs[0]);
    const actualOwned = requestImportNode(site.actualOwnedImport);
    const actualFallback = requestImportNode(site.actualFallbackImport);
    const actualThunkImport = requestImportNode(site.actualThunkImport);
    const actualClassificationArgs = requestImportItems(actualClassification?.arguments);
    const actualOwnedArgs = requestImportItems(actualOwned?.arguments);
    const bridgeName = requestImportMember(
      actualClassification?.callee,
      "isNativeRequestImportOwner",
    );
    const runtimeName = requestImportMember(actualRegistration?.callee, "registerModuleImport");
    const sealName = requestImportMember(actualSeal?.callee, "sealNativeRequestImportCarrier");

    if (
      !thunkName ||
      !ownerName ||
      !bridgeName ||
      !runtimeName ||
      !sealName ||
      site.ownerParameterIndex !== 0 ||
      new Set([ownerName, thunkName, bridgeName, runtimeName]).size !== 4 ||
      actualThunkDeclaration?.type !== "VariableDeclaration" ||
      actualThunkDeclaration.kind !== "const" ||
      actualThunkDeclarators.length !== 1 ||
      actualThunkDeclarator?.id !== site.actualThunkBinding ||
      actualThunkDeclarator?.init !== site.actualThunk ||
      actualThunk?.type !== "ArrowFunctionExpression" ||
      requestImportItems(actualThunk.params).length !== 0 ||
      actualThunk?.body !== site.actualThunkImport ||
      actualDescriptorExport?.type !== "ExportNamedDeclaration" ||
      actualDescriptorDeclaration?.type !== "VariableDeclaration" ||
      actualDescriptorDeclaration.kind !== "const" ||
      actualDescriptorDeclarators.length !== 1 ||
      requestImportName(actualDescriptor?.id) !== site.descriptorExport ||
      actualDescriptor?.init !== site.actualCarrierSeal ||
      actualSeal?.type !== "CallExpression" ||
      actualSealArgs.length !== 2 ||
      actualSealArgs[0] !== site.actualDescriptorArray ||
      actualSealArgs[1] !== site.actualThunkArray ||
      actualCarrier?.type !== "ArrayExpression" ||
      requestImportItems(actualCarrier.elements)[site.carrierIndex] !==
        site.actualCarrierThunkReference ||
      requestImportName(site.actualCarrierThunkReference) !== thunkName ||
      actualRegistration?.type !== "CallExpression" ||
      actualRegisteredArgs.length !== 1 ||
      actualBranch?.type !== "ConditionalExpression" ||
      actualBranch.test !== site.actualOwnerClassification ||
      actualBranch.consequent !== site.actualOwnedImport ||
      actualBranch.alternate !== site.actualFallbackImport ||
      actualClassification?.type !== "CallExpression" ||
      actualOwned?.type !== "CallExpression" ||
      requestImportMember(actualOwned.callee, "requestOwnedModuleImport") !== bridgeName ||
      actualClassificationArgs.length !== 2 ||
      actualOwnedArgs.length !== 2 ||
      requestImportName(actualClassificationArgs[0]) !== ownerName ||
      requestImportName(actualOwnedArgs[0]) !== ownerName ||
      requestImportName(actualClassificationArgs[1]) !== thunkName ||
      requestImportName(actualOwnedArgs[1]) !== thunkName ||
      actualThunkImport?.type !== "ImportExpression" ||
      requestImportLiteral(actualThunkImport.source) !== site.specifier ||
      (actualThunkImport.options !== null && actualThunkImport.options !== undefined) ||
      (actualThunkImport.phase !== null && actualThunkImport.phase !== undefined) ||
      actualFallback?.type !== "ImportExpression" ||
      requestImportLiteral(actualFallback.source) !== site.specifier ||
      (actualFallback.options !== null && actualFallback.options !== undefined) ||
      (actualFallback.phase !== null && actualFallback.phase !== undefined)
    )
      throw new TypeError("A generated request-import site lost its exact bindings");

    for (const [name, specifier] of [
      [runtimeName, options.runtimeModule ?? "hesperia/runtime"],
      [bridgeName, options.nativeGraphBridgeSpecifier],
      [sealName, options.nativeRequestImportCarrierSpecifier],
    ] as const) {
      const imports = program.filter((statement) => {
        const node = requestImportNode(statement);

        return (
          node?.type === "ImportDeclaration" &&
          requestImportItems(node.specifiers).some((item) => {
            const binding = requestImportNode(item);

            return (
              binding?.type === "ImportNamespaceSpecifier" &&
              requestImportName(binding.local) === name
            );
          })
        );
      });

      if (
        imports.length !== 1 ||
        typeof specifier !== "string" ||
        requestImportLiteral(requestImportNode(imports[0])?.source) !== specifier
      )
        throw new TypeError("A completed request-import binding changed its compiler import");
    }

    const declarations = program.flatMap((statement) => {
      const declaration = requestImportNode(statement);

      return declaration?.type === "VariableDeclaration" && declaration.kind === "const"
        ? requestImportItems(declaration.declarations)
            .map(requestImportNode)
            .filter(
              (item) =>
                item?.type === "VariableDeclarator" && requestImportName(item.id) === thunkName,
            )
        : [];
    });
    const thunk =
      declarations.length === 1 ? requestImportExpression(declarations[0]!.init) : undefined;
    const thunkImport = requestImportExpression(thunk?.body);
    const allThunkDeclarations = requestImportNodes(
      program,
      (node) => node.type === "VariableDeclarator" && requestImportName(node.id) === thunkName,
    );

    if (
      allThunkDeclarations.length !== 1 ||
      !thunk ||
      thunk.type !== "ArrowFunctionExpression" ||
      requestImportItems(thunk.params).length !== 0 ||
      thunkImport?.type !== "ImportExpression" ||
      requestImportLiteral(thunkImport.source) !== site.specifier ||
      (thunkImport.options !== null && thunkImport.options !== undefined) ||
      (thunkImport.phase !== null && thunkImport.phase !== undefined)
    )
      throw new TypeError("A generated request-import thunk differs from its completed code");

    const exports = program.filter((statement) => {
      const node = requestImportNode(statement);
      const declaration = requestImportNode(node?.declaration);

      return (
        node?.type === "ExportNamedDeclaration" &&
        declaration?.type === "VariableDeclaration" &&
        requestImportItems(declaration.declarations).some(
          (item) => requestImportName(requestImportNode(item)?.id) === site.descriptorExport,
        )
      );
    });
    const exported = requestImportNode(exports[0]);
    const exportDeclaration = requestImportNode(exported?.declaration);
    const descriptor = requestImportItems(exportDeclaration?.declarations)
      .map(requestImportNode)
      .find((item) => requestImportName(item?.id) === site.descriptorExport);
    const seal = requestImportExpression(descriptor?.init);
    const sealArgs = requestImportItems(seal?.arguments).map(requestImportExpression);
    const carrier = sealArgs[1];

    if (
      exports.length !== 1 ||
      exportDeclaration?.kind !== "const" ||
      seal?.type !== "CallExpression" ||
      requestImportMember(seal.callee, "sealNativeRequestImportCarrier") !== sealName ||
      sealArgs.length !== 2 ||
      sealArgs[0]?.type !== "ArrayExpression" ||
      carrier?.type !== "ArrayExpression" ||
      requestImportItems(carrier.elements).length !== module.sites.length ||
      requestImportItems(carrier.elements).some((item) => !requestImportName(item)) ||
      requestImportName(requestImportItems(carrier.elements)[site.carrierIndex]) !== thunkName
    )
      throw new TypeError("A generated request-import carrier differs from its completed code");

    const components = requestImportNodes(program, (node) => {
      if (
        node.type !== "CallExpression" ||
        requestImportMember(node.callee, "defineComponent") !== runtimeName
      )
        return false;

      const args = requestImportItems(node.arguments);
      const options = requestImportExpression(args[1]);
      const identities = requestImportItems(options?.properties).filter((item) => {
        const property = requestImportNode(item);

        return (
          property?.type === "Property" &&
          property.computed !== true &&
          requestImportName(property.key) === "id"
        );
      });

      return (
        options?.type === "ObjectExpression" &&
        identities.length === 1 &&
        requestImportLiteral(requestImportNode(identities[0])?.value) === site.componentId
      );
    });
    const factory = requestImportExpression(requestImportItems(components[0]?.arguments)[0]);

    if (
      components.length !== 1 ||
      factory?.type !== "ArrowFunctionExpression" ||
      requestImportName(requestImportItems(factory.params)[0]) !== ownerName
    )
      throw new TypeError("A generated request-import Owner differs from its completed component");

    const protectedNames = new Set([ownerName, thunkName, bridgeName, runtimeName]);
    const shadowed = requestImportNodes(factory.body, (node) => {
      if (node.type === "VariableDeclarator" || node.type === "ClassDeclaration")
        return requestImportBindingHas(node.id, protectedNames);

      if (node.type === "CatchClause") return requestImportBindingHas(node.param, protectedNames);

      if (node.type === "AssignmentExpression")
        return requestImportBindingHas(node.left, protectedNames);

      if (node.type === "UpdateExpression")
        return requestImportBindingHas(node.argument, protectedNames);

      if (
        node.type === "FunctionDeclaration" ||
        node.type === "FunctionExpression" ||
        node.type === "ArrowFunctionExpression"
      )
        return (
          requestImportBindingHas(node.id, protectedNames) ||
          requestImportItems(node.params).some((param) =>
            requestImportBindingHas(param, protectedNames),
          )
        );

      return false;
    });

    if (shadowed.length !== 0)
      throw new TypeError("A completed request-import component shadows an owned binding");

    const registrations = requestImportComponentNodes(
      factory.body,
      ownerName,
      runtimeName,
      (node) => {
        if (
          node.type !== "CallExpression" ||
          requestImportMember(node.callee, "registerModuleImport") !== runtimeName
        )
          return false;

        const args = requestImportItems(node.arguments);
        const conditional = requestImportExpression(args[0]);
        const test = requestImportExpression(conditional?.test);
        const owned = requestImportExpression(conditional?.consequent);
        const fallback = requestImportExpression(conditional?.alternate);
        const testArgs = requestImportItems(test?.arguments);
        const ownedArgs = requestImportItems(owned?.arguments);

        return (
          args.length === 1 &&
          conditional?.type === "ConditionalExpression" &&
          test?.type === "CallExpression" &&
          owned?.type === "CallExpression" &&
          requestImportMember(test.callee, "isNativeRequestImportOwner") === bridgeName &&
          requestImportMember(owned.callee, "requestOwnedModuleImport") === bridgeName &&
          testArgs.length === 2 &&
          ownedArgs.length === 2 &&
          requestImportName(testArgs[0]) === ownerName &&
          requestImportName(ownedArgs[0]) === ownerName &&
          requestImportName(testArgs[1]) === thunkName &&
          requestImportName(ownedArgs[1]) === thunkName &&
          fallback?.type === "ImportExpression" &&
          requestImportLiteral(fallback.source) === site.specifier &&
          (fallback.options === null || fallback.options === undefined) &&
          (fallback.phase === null || fallback.phase === undefined)
        );
      },
    );

    if (registrations.length !== 1)
      throw new TypeError("A generated request-import branch differs from its completed component");
  }

  for (const selection of module.descriptorReexports) {
    const generated = requestImportNode(selection.actualReexport);
    const generatedSpecifiers = requestImportItems(generated?.specifiers);
    const generatedSpecifier = requestImportNode(generatedSpecifiers[0]);

    if (
      generated?.type !== "ExportNamedDeclaration" ||
      requestImportLiteral(generated.source) !== selection.pageImportSpecifier ||
      generatedSpecifiers.length !== 1 ||
      generatedSpecifier?.type !== "ExportSpecifier" ||
      requestImportName(generatedSpecifier.local) !== selection.descriptorExport ||
      requestImportName(generatedSpecifier.exported) !== selection.exportedName
    )
      throw new TypeError("A generated Page descriptor re-export changed its actual AST binding");

    const matches = program.filter((statement) => {
      const node = requestImportNode(statement);

      return (
        node?.type === "ExportNamedDeclaration" &&
        requestImportLiteral(node.source) === selection.pageImportSpecifier &&
        requestImportItems(node.specifiers).some((item) => {
          const specifier = requestImportNode(item);

          return (
            specifier?.type === "ExportSpecifier" &&
            requestImportName(specifier.local) === selection.descriptorExport &&
            requestImportName(specifier.exported) === selection.exportedName
          );
        })
      );
    });

    if (matches.length !== 1)
      throw new TypeError("A generated Page descriptor re-export differs from its completed code");
  }
}

function completedRequestImportModuleStates(
  modules: readonly PreparedNativeModule[],
  compilation: ProjectCompilation,
  origin: CheckedSourceOrigin,
): readonly {
  readonly evidence: CompletedNativeRequestImportModuleV1;
  readonly mapEncoding?: string;
}[] {
  const descriptorTargetFilenames = new Set(
    modules.flatMap((module) =>
      module.descriptorReexports.map((reexport) => reexport.pageFilename),
    ),
  );

  return Object.freeze(
    modules.flatMap((module) => {
      if (
        module.requestImportSites.length === 0 &&
        module.descriptorReexports.length === 0 &&
        module.bootstrap === undefined &&
        !descriptorTargetFilenames.has(module.filename)
      )
        return [];

      const result = Map.prototype.get.call(compilation.modules, module.filename) as
        | CompileResult
        | undefined;
      const code = result ? ownDataProperty(result, "code") : { ok: false as const };
      const map = result ? ownDataProperty(result, "map") : { ok: false as const };
      const checked = checkedAnalysis(module.analysis);
      const sourceDigest =
        module.requestImportSites[0]?.sourceDigest ??
        module.descriptorReexports[0]?.compositionSourceDigest ??
        (checked ? `sha256-${checked.fact.sourceDigest}` : undefined);

      if (
        !result ||
        !code.ok ||
        typeof code.value !== "string" ||
        !map.ok ||
        sourceDigest === undefined ||
        checked?.origin !== origin ||
        code.value.length === 0 ||
        result.diagnostics.some((diagnostic) => diagnostic.severity === "error")
      )
        return [];

      const mapEncoding = checkedOutputDataEncoding(map.value, true);
      const resumeDescriptorExport = emittedResumeDescriptorExport(result);

      return [
        Object.freeze({
          evidence: Object.freeze({
            sourceFilename: module.filename,
            sourceDigest,
            sites: module.requestImportSites,
            descriptorReexports: module.descriptorReexports,
            ...(module.bootstrap ? { bootstrap: module.bootstrap } : {}),
            ...(resumeDescriptorExport === undefined ? {} : { resumeDescriptorExport }),
            actualAnalysis: module.emissionAnalysis,
            actualCompileResult: result,
            code: code.value,
            map: map.value,
            mapStatus: mapEncoding === undefined ? ("unavailable" as const) : ("encoded" as const),
            ...(mapEncoding === undefined ? {} : { mapEncoding }),
          }),
          ...(mapEncoding === undefined ? {} : { mapEncoding }),
        }),
      ];
    }),
  );
}

function emittedResumeDescriptorExport(result: CompileResult): string | undefined {
  const resumeExports = ownDataProperty(result, "resumeExports");

  if (!resumeExports.ok || typeof resumeExports.value !== "object" || resumeExports.value === null)
    return undefined;

  const descriptors = ownDataProperty(resumeExports.value, "descriptors");

  return descriptors.ok && typeof descriptors.value === "string" ? descriptors.value : undefined;
}

/** @internal Read resolver-owned source data only from its unchanged finalized compilation.
 * @param compilation Exact successful compilation returned by `emitPreparedNativeEmission`.
 * @returns The immutable session-resolver snapshot captured before finalization.
 * @throws TypeError synchronously if the compilation was not captured, is diagnostic-bearing, or
 * its output map, order, results, or emitted code changed. This remains readable after session
 * disposal.
 */
export function capturedNativeEmissionResolution(
  compilation: ProjectCompilation,
): CapturedNativeEmissionResolution {
  const state = capturedNativeEmissionCompilations.get(compilation);

  if (!state || !capturedNativeEmissionCompilationIntact(compilation, state))
    throw new TypeError("Native resolution data is unavailable for this compilation");

  return state.resolution;
}

function validatePreparedNativeEmission(
  session: CheckingSession,
  prepared: PreparedNativeEmission,
): PreparedNativeEmissionState {
  const state = preparedNativeEmissions.get(prepared);

  if (
    !state ||
    state.consumed ||
    state.session !== session ||
    checkedSessionModuleResolver(session) !== state.sessionResolver ||
    (state.resolver !== state.sessionResolver &&
      (!state.resolver ||
        !state.sessionResolver ||
        !state.resolver.preservesGeneratedForkOf(state.sessionResolver))) ||
    !state.origin.inputSnapshot.ownsCaptured(state.checking.checkingInputs) ||
    !state.origin.isActive() ||
    checkedSessionOrigin(session, state.checking) !== state.origin ||
    (state.capturedPathIdentities !== undefined &&
      (state.resolver === undefined ||
        !capturedPathIdentitiesMatch(state.resolver, state.capturedPathIdentities))) ||
    (state.capturedResolution !== undefined &&
      (state.resolver === undefined ||
        !resolverMatchesSnapshot(state.resolver, state.capturedResolution)))
  )
    throw new TypeError("Prepared native emission is invalid, inactive, changed, or consumed");

  const currentEntries = [...session.analyses];

  if (
    currentEntries.length !== state.entries.length ||
    currentEntries.some(
      ([filename, analysis], index) =>
        filename !== state.entries[index]?.[0] ||
        analysis !== state.entries[index]?.[1] ||
        analysisFingerprint(analysis) !== state.modules[index]?.analysisFingerprint ||
        state.modules[index]?.filename !== filename ||
        state.modules[index]?.analysis !== analysis ||
        (checkedAnalysis(analysis)?.fact.emissionAnalysis ?? analysis) !==
          state.modules[index]?.emissionAnalysis ||
        analysisFingerprint(state.modules[index]!.emissionAnalysis) !==
          state.modules[index]?.emissionFingerprint,
    )
  )
    throw new TypeError("Prepared native emission source order or analyses changed");

  return state;
}

function prepareProjectModule(
  session: CheckingSession,
  checking: ProjectCheckingResult,
  filename: string,
  analysis: ModuleAnalysis,
  options: ProjectCompilationOptions,
): PreparedNativeModule {
  const moduleOptions = projectModuleOptions(
    filename,
    options,
    checkedSessionModuleResolver(session),
  );
  const compileOptions = moduleOptions.compileOptions;
  const target = compileOptions.renderTarget;
  const checked = checkedAnalysis(analysis);
  const origin = checkedSessionOrigin(session, checking);
  const authoredSource =
    origin &&
    checked &&
    origin.isActive() &&
    checked.origin === origin &&
    checked.fact.filename === filename &&
    origin.analyses.get(filename) === checked.fact &&
    session.analyses.get(filename) === analysis
      ? origin.population.find((module) => module.filename === filename)
      : undefined;
  const emissionAnalysis =
    target === "server" || target === "resume"
      ? (checked?.fact.emissionAnalysis ?? analysis)
      : analysis;
  const fingerprint = analysisFingerprint(analysis);
  const emissionFingerprint = analysisFingerprint(emissionAnalysis);
  const terminalProfile = targetFor(session).kind === "terminal-cli";
  const factoryTypeContext = nativeFactoryTypeContextForEmission(
    session,
    filename,
    analysis,
    emissionAnalysis,
  );

  if (terminalProfile && !factoryTypeContext && hasNativeFactoryCaptures(emissionAnalysis))
    throw new TypeError(
      `Terminal native factory captures require an active checked type context: ${filename}`,
    );

  const prepared = withNativeFactoryTypeContext(
    filename,
    terminalProfile
      ? (factoryTypeContext ?? new Map<string, NativeFactoryCaptureTyping>())
      : undefined,
    () =>
      prepareAnalysisEmission(
        emissionAnalysis,
        compileOptions,
        false,
        authoredSource ? { analysis, source: authoredSource.source } : undefined,
      ),
  );
  const requestImportSites =
    origin && authoredSource && preparedAnalysisOutcome(prepared).kind === "program"
      ? preparedNativeRequestImportSitesForModule(prepared, analysis, filename, origin)
      : Object.freeze([]);
  const requestImportSitesEncoding = encodePreparedRequestImportSites(requestImportSites);
  const descriptorReexports =
    origin && authoredSource && preparedAnalysisOutcome(prepared).kind === "program"
      ? preparedNativeRequestImportDescriptorReexportsForModule(
          prepared,
          analysis,
          filename,
          origin,
        )
      : Object.freeze([]);
  const descriptorReexportsEncoding =
    encodePreparedRequestImportDescriptorReexports(descriptorReexports);

  return Object.freeze({
    filename,
    analysis,
    analysisFingerprint: fingerprint ?? "",
    emissionAnalysis,
    emissionFingerprint: emissionFingerprint ?? "",
    options: preparedAnalysisOptions(prepared),
    resolver: moduleOptions.resolver,
    prepared,
    requestImportSites,
    ...(requestImportSitesEncoding === undefined ? {} : { requestImportSitesEncoding }),
    descriptorReexports,
    ...(descriptorReexportsEncoding === undefined ? {} : { descriptorReexportsEncoding }),
  });
}

function projectModuleOptions(
  filename: string,
  options: ProjectCompilationOptions,
  resolver: ModuleResolver | undefined,
): InternalProjectModuleOptions {
  const requestImportRoots = options.requestImportRoots?.filter(
    (root) => root.sourceFilename === filename,
  );
  const requestImportDescriptorReexports = options.requestImportDescriptorReexports?.filter(
    (reexport) => reexport.compositionFilename === filename,
  );
  const requestImportBootstrapRole =
    options.requestImportBootstrap?.entry.filename === filename
      ? "entry"
      : options.requestImportBootstrap?.bridge.filename === filename
        ? "bridge"
        : undefined;
  const moduleOptions: CompileOptions = {
    filename,
    allowUnsafeHTML: options.allowUnsafeHTML,
    allowUnsafeEmbed: options.allowUnsafeEmbed,
    channelDefaults: options.channelDefaults,
    documentShell: options.documentShell,
    browserTarget: options.browserTarget,
    ...(options.assetAttemptId === undefined ? {} : { assetAttemptId: options.assetAttemptId }),
    renderTarget: options.renderTarget,
    renderIdentity: options.renderIdentity,
    runtimeModule: options.runtimeModule,
    nativeGraphBridgeSpecifier: options.nativeGraphBridgeSpecifier,
    nativeRequestImportCarrierSpecifier: options.nativeRequestImportCarrierSpecifier,
    ...(requestImportRoots?.length ? { requestImportRoots } : {}),
    ...(requestImportDescriptorReexports?.length ? { requestImportDescriptorReexports } : {}),
    ...(requestImportBootstrapRole ? { requestImportBootstrapRole } : {}),
    compatible: options.compatibleByModule?.get(filename) ?? options.compatible,
    ...(targetFor(options).kind === "browser"
      ? {
          styleRuntimeModule:
            options.styledEntryIds?.has(filename) || options.styleShellEntryId === filename
              ? options.styleRuntimeModule
              : undefined,
          styleEntryId:
            options.styledEntryIds?.has(filename) || options.styleShellEntryId === filename
              ? styleIdentity(filename, options.styleIdentityRoot)
              : undefined,
          stylePreloadEntry: options.styledEntryIds?.has(filename) ?? false,
          styleIdentity: styleIdentity(filename, options.styleIdentityRoot),
        }
      : {}),
  };

  inheritTarget(options, moduleOptions);

  return Object.freeze({ compileOptions: moduleOptions, resolver });
}

function validateRequestImportRoots(
  session: CheckingSession,
  origin: CheckedSourceOrigin,
  roots: readonly RequestImportRootV1[] | undefined,
): void {
  if (roots === undefined || roots.length === 0) return;

  const routeIds = new Set<string>();

  for (const root of roots) {
    if (
      root.view !== "page" ||
      typeof root.routeId !== "string" ||
      root.routeId.length === 0 ||
      typeof root.sourceFilename !== "string" ||
      root.sourceFilename.length === 0 ||
      !/^sha256-[a-f0-9]{64}$/u.test(root.sourceDigest) ||
      typeof root.componentId !== "string" ||
      root.componentId.length === 0 ||
      routeIds.has(root.routeId)
    )
      throw new TypeError("Prepared request-import roots are invalid or repeated");

    const analysis = session.analyses.get(root.sourceFilename);
    const checked = analysis ? checkedAnalysis(analysis) : undefined;
    const source = origin.population.find((module) => module.filename === root.sourceFilename);

    if (
      !analysis ||
      !checked ||
      checked.origin !== origin ||
      checked.fact.filename !== root.sourceFilename ||
      !source ||
      root.sourceDigest !== `sha256-${checked.fact.sourceDigest}` ||
      analysis.authoredSourceDigest !== checked.fact.sourceDigest
    )
      throw new TypeError("A prepared request-import root differs from its checked Page source");

    routeIds.add(root.routeId);
  }
}

function validateRequestImportDescriptorReexports(
  session: CheckingSession,
  origin: CheckedSourceOrigin,
  resolver: ModuleResolver | undefined,
  roots: readonly RequestImportRootV1[] | undefined,
  reexports: readonly RequestImportDescriptorReexportV1[] | undefined,
): void {
  if (reexports === undefined || reexports.length === 0) return;

  if (!resolver || !roots)
    throw new TypeError("A Page descriptor re-export has no checked resolver");

  const routeIds = new Set<string>();

  for (const reexport of reexports) {
    if (
      reexport.view !== "page" ||
      typeof reexport.routeId !== "string" ||
      reexport.routeId.length === 0 ||
      typeof reexport.compositionFilename !== "string" ||
      reexport.compositionFilename.length === 0 ||
      !/^sha256-[a-f0-9]{64}$/u.test(reexport.compositionSourceDigest) ||
      typeof reexport.pageFilename !== "string" ||
      reexport.pageFilename.length === 0 ||
      !/^sha256-[a-f0-9]{64}$/u.test(reexport.pageSourceDigest) ||
      typeof reexport.pageComponentId !== "string" ||
      reexport.pageComponentId.length === 0 ||
      typeof reexport.pageImportSpecifier !== "string" ||
      reexport.pageImportSpecifier.length === 0 ||
      typeof reexport.pageImportLocal !== "string" ||
      reexport.pageImportLocal.length === 0 ||
      !/^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(reexport.descriptorExport) ||
      !/^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(reexport.exportedName) ||
      routeIds.has(reexport.routeId)
    )
      throw new TypeError("A Page descriptor re-export selection is invalid or repeated");

    routeIds.add(reexport.routeId);

    const compositionAnalysis = session.analyses.get(reexport.compositionFilename);
    const pageAnalysis = session.analyses.get(reexport.pageFilename);
    const checkedComposition = compositionAnalysis
      ? checkedAnalysis(compositionAnalysis)
      : undefined;
    const checkedPage = pageAnalysis ? checkedAnalysis(pageAnalysis) : undefined;
    const compositionSource = origin.population.find(
      (module) => module.filename === reexport.compositionFilename,
    );
    const pageSource = origin.population.find(
      (module) => module.filename === reexport.pageFilename,
    );
    const root = roots.find(
      (candidate) =>
        candidate.routeId === reexport.routeId &&
        candidate.view === "page" &&
        candidate.sourceFilename === reexport.pageFilename,
    );

    if (
      !compositionAnalysis ||
      !pageAnalysis ||
      !checkedComposition ||
      !checkedPage ||
      checkedComposition.origin !== origin ||
      checkedPage.origin !== origin ||
      checkedComposition.fact.filename !== reexport.compositionFilename ||
      checkedPage.fact.filename !== reexport.pageFilename ||
      !compositionSource ||
      !pageSource ||
      `sha256-${checkedComposition.fact.sourceDigest}` !== reexport.compositionSourceDigest ||
      `sha256-${checkedPage.fact.sourceDigest}` !== reexport.pageSourceDigest ||
      compositionAnalysis.authoredSourceDigest !== checkedComposition.fact.sourceDigest ||
      pageAnalysis.authoredSourceDigest !== checkedPage.fact.sourceDigest ||
      !root ||
      root.sourceDigest !== reexport.pageSourceDigest ||
      root.componentId !== reexport.pageComponentId ||
      root.descriptorExport !== reexport.descriptorExport
    )
      throw new TypeError("A Page descriptor re-export differs from its checked route composition");

    const resolved = resolver.resolve(reexport.compositionFilename, reexport.pageImportSpecifier);

    if (
      resolved.kind !== "resolved" ||
      normalizeFilename(resolved.filename) !== normalizeFilename(reexport.pageFilename) ||
      resolved.source !== pageSource.source
    )
      throw new TypeError(
        "A Page descriptor re-export does not resolve to the checked Page source",
      );
  }
}

function assertPreparedRequestImportDescriptorBindings(
  modules: readonly PreparedNativeModule[],
  roots: readonly RequestImportRootV1[] | undefined,
): void {
  const modulesByFilename = new Map(modules.map((module) => [module.filename, module] as const));

  for (const root of roots ?? []) {
    if (root.descriptorExport === undefined) continue;

    const page = modulesByFilename.get(root.sourceFilename);
    const descriptorExport = page
      ? preparedAnalysisResumeExports(page.prepared)?.descriptors
      : undefined;

    if (descriptorExport !== root.descriptorExport)
      throw new TypeError("The prepared Page descriptor changed from its checked route selection");
  }

  for (const composition of modules) {
    for (const reexport of composition.descriptorReexports) {
      const page = modulesByFilename.get(reexport.pageFilename);
      const descriptorExport = page
        ? preparedAnalysisResumeExports(page.prepared)?.descriptors
        : undefined;

      if (
        descriptorExport !== reexport.descriptorExport ||
        !composition.moduleEdges?.some((edge) => edge === reexport.actualReexportEdge)
      )
        throw new TypeError(
          "A prepared Page descriptor re-export is not paired with its emitted Page binding and edge",
        );
    }
  }
}

function finalizeProjectCompilation(
  session: CheckingSession,
  checking: ProjectCheckingResult,
  modules: Iterable<PreparedNativeModule>,
  deferTypingEvidenceCapture: boolean,
  captureDeferredTypingEvidence = false,
  managedResolution?: ModuleResolver,
): ProjectCompilation {
  const captureTypingEvidence =
    hasProjectTypingEvidenceCapture(session) &&
    (captureDeferredTypingEvidence || !deferTypingEvidenceCapture);
  const typingEvidenceModuleOptions: ReturnType<typeof captureProjectTypingEvidenceModuleOption>[] =
    [];
  const emitted = new Map<string, CompileResult>();
  const emissionErrors = new Map<string, Readonly<CompileResult["diagnostics"]>>();
  let hasRenderEmission = false;

  for (const module of modules) {
    if (captureTypingEvidence)
      typingEvidenceModuleOptions.push(
        captureProjectTypingEvidenceModuleOption(module.filename, module.options, module.resolver),
      );

    const result = emitPreparedAnalysis(module.prepared);
    const renderTarget = module.options.renderTarget;

    if (renderTarget === "server" || renderTarget === "resume") {
      hasRenderEmission = true;

      captureRenderModuleEmission(result, module.analysis, module.emissionAnalysis, {
        target: renderTarget,
        renderIdentity: module.options.renderIdentity ?? "",
        runtimeModule: module.options.runtimeModule ?? "hesperia/runtime",
        nativeGraphBridgeSpecifier: module.options.nativeGraphBridgeSpecifier,
      });
    }

    emitted.set(module.filename, result);
    const errors = result.diagnostics.filter(
      (item) =>
        item.severity === "error" &&
        !checking.modules
          .find((checked) => checked.filename === module.filename)
          ?.diagnostics.some(
            (prior) =>
              prior.code === item.code &&
              prior.message === item.message &&
              prior.span?.start === item.span?.start &&
              prior.span?.end === item.span?.end,
          ),
    );

    if (errors.length) {
      emissionErrors.set(module.filename, errors);
    }
  }

  if (!emissionErrors.size) {
    const compilation = { checking, modules: emitted };
    const result = hasRenderEmission ? captureRenderCompilation(compilation, session) : compilation;
    const capturedModuleOptions = Object.freeze(typingEvidenceModuleOptions);

    if (!deferTypingEvidenceCapture)
      sealProjectTypingEvidence(session, checking, result, capturedModuleOptions);
    else if (captureDeferredTypingEvidence)
      deferProjectTypingEvidenceCapture(
        session,
        checking,
        result,
        capturedModuleOptions,
        managedResolution,
      );

    return result;
  }

  const modulesWithEmissionErrors = checking.modules.map((module) => ({
    ...module,
    diagnostics: [...module.diagnostics, ...(emissionErrors.get(module.filename) ?? [])],
  }));
  const compilation: ProjectCompilation = {
    checking: {
      ...checking,
      diagnostics: modulesWithEmissionErrors.flatMap((module) => module.diagnostics),
      modules: modulesWithEmissionErrors,
    },
    modules: emitted,
  };
  const capturedModuleOptions = Object.freeze(typingEvidenceModuleOptions);

  if (!deferTypingEvidenceCapture)
    sealProjectTypingEvidence(session, checking, compilation, capturedModuleOptions);
  else if (captureDeferredTypingEvidence)
    deferProjectTypingEvidenceCapture(session, checking, compilation, capturedModuleOptions);

  return compilation;
}

function mergeEmissionDiagnostics(
  checking: ProjectCheckingResult,
  emissionDiagnostics: ReadonlyMap<string, CompileResult["diagnostics"]>,
): ProjectCheckingResult {
  const known = new Set<string>();
  const modules = checking.modules.map((module) => {
    known.add(module.filename);
    const additional = emissionDiagnostics.get(module.filename) ?? [];
    const diagnostics = additional.filter(
      (item) =>
        !module.diagnostics.some(
          (prior) =>
            prior.code === item.code &&
            prior.message === item.message &&
            prior.span?.start === item.span?.start &&
            prior.span?.end === item.span?.end,
        ),
    );

    return diagnostics.length
      ? { ...module, diagnostics: [...module.diagnostics, ...diagnostics] }
      : module;
  });

  for (const [filename, diagnostics] of emissionDiagnostics) {
    if (known.has(filename)) continue;

    modules.push({ filename, diagnostics: [...diagnostics] });
  }

  return {
    ...checking,
    diagnostics: modules.flatMap((module) => module.diagnostics),
    modules,
  };
}

function snapshotModuleResolution(resolver: ModuleResolver): CapturedNativeEmissionResolution {
  let origins: readonly CapturedGeneratedAliasOrigin[];

  try {
    origins = resolver.capturedGeneratedAliasOrigins;
  } catch {
    throw new TypeError("Native module resolution has inconsistent generated alias origins");
  }

  const conditions = Object.freeze([...resolver.activeConditions]);
  const sources = Object.freeze(
    resolver.capturedSources.map((source) => Object.freeze({ ...source })),
  );
  const manifests = Object.freeze(
    resolver.capturedManifests.map((manifest) => Object.freeze({ ...manifest })),
  );
  const edges = Object.freeze(resolver.capturedEdges.map(copyModuleResolutionEdgeV2));
  const generatedAliasOrigins = Object.freeze(
    origins.map((origin) =>
      Object.freeze({
        ...origin,
        effectiveConditions: Object.freeze([...origin.effectiveConditions]),
        conditionPath: Object.freeze([...origin.conditionPath]),
      }),
    ),
  );

  return Object.freeze({ conditions, sources, manifests, edges, generatedAliasOrigins });
}

function sameModuleResolution(
  left: CapturedNativeEmissionResolution,
  right: CapturedNativeEmissionResolution,
): boolean {
  return (
    sameStrings(left.conditions, right.conditions) &&
    left.sources.length === right.sources.length &&
    left.sources.every((source, index) => {
      const other = right.sources[index];

      return (
        other !== undefined &&
        source.filename === other.filename &&
        source.source === other.source &&
        source.digest === other.digest
      );
    }) &&
    left.manifests.length === right.manifests.length &&
    left.manifests.every((manifest, index) => {
      const other = right.manifests[index];

      return (
        other !== undefined &&
        manifest.filename === other.filename &&
        manifest.source === other.source &&
        manifest.digest === other.digest &&
        manifest.packageName === other.packageName &&
        manifest.exportsPresent === other.exportsPresent &&
        manifest.importsPresent === other.importsPresent
      );
    }) &&
    left.generatedAliasOrigins.length === right.generatedAliasOrigins.length &&
    left.generatedAliasOrigins.every((origin, index) => {
      const other = right.generatedAliasOrigins[index];

      return (
        other !== undefined &&
        origin.aliasSpecifier === other.aliasSpecifier &&
        origin.issuerFilename === other.issuerFilename &&
        origin.issuerSourceDigest === other.issuerSourceDigest &&
        origin.requestSpecifier === other.requestSpecifier &&
        origin.resolvedFilename === other.resolvedFilename &&
        origin.resolvedDigest === other.resolvedDigest &&
        sameStrings(origin.effectiveConditions, other.effectiveConditions) &&
        sameStrings(origin.conditionPath, other.conditionPath) &&
        origin.packageName === other.packageName &&
        origin.packageSubpath === other.packageSubpath &&
        origin.packageManifest === other.packageManifest &&
        origin.packageManifestDigest === other.packageManifestDigest
      );
    }) &&
    left.edges.length === right.edges.length &&
    left.edges.every((edge, index) => {
      const other = right.edges[index];

      return other !== undefined && sameModuleResolutionEdgeV2(edge, other);
    })
  );
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function resolverMatchesSnapshot(
  resolver: ModuleResolver,
  snapshot: CapturedNativeEmissionResolution,
): boolean {
  try {
    return sameModuleResolution(snapshot, snapshotModuleResolution(resolver));
  } catch {
    return false;
  }
}

function preparedRequestsObserved(
  preparedEdges: readonly PreparedNativeImportEdge[],
  population: CheckedSourceOrigin["population"],
  observedEdges: readonly ModuleResolutionEdge[],
  resolver: ModuleResolver,
): readonly CapturedPathIdentity[] | undefined {
  const nativeKeysByFilename = new Map<string, string>();

  for (const input of population) {
    nativeKeysByFilename.set(input.filename, input.nativeKey);
    nativeKeysByFilename.set(normalizeFilename(input.filename), input.nativeKey);
    nativeKeysByFilename.set(normalizeFilename(input.nativeKey), input.nativeKey);
  }

  const observed = new Set(
    observedEdges.map((edge) => `${normalizeFilename(edge.from)}\0${edge.specifier}`),
  );
  const pathIdentities = new Map<string, CapturedPathIdentity>();

  for (const edge of preparedEdges) {
    if (edge.kind === "dynamic-unbounded") return undefined;

    const importer =
      nativeKeysByFilename.get(edge.importer) ??
      nativeKeysByFilename.get(normalizeFilename(edge.importer));

    if (importer === undefined) return undefined;

    const identity = resolver.capturedPathIdentity(importer);

    if (!identity) return undefined;

    const specifiers = edge.kind === "dynamic-finite" ? edge.specifiers : [edge.specifier];

    for (const specifier of specifiers)
      if (!observed.has(`${normalizeFilename(identity.canonicalPath)}\0${specifier}`))
        return undefined;

    const key = normalizeFilename(identity.lexicalPath);
    const previous = pathIdentities.get(key);

    if (previous && previous.canonicalPath !== identity.canonicalPath) return undefined;

    pathIdentities.set(key, identity);
  }

  return Object.freeze([...pathIdentities.values()]);
}

function sameCapturedPathIdentities(
  left: readonly CapturedPathIdentity[],
  right: readonly CapturedPathIdentity[],
): boolean {
  return (
    left.length === right.length &&
    left.every(
      (identity, index) =>
        identity.lexicalPath === right[index]?.lexicalPath &&
        identity.canonicalPath === right[index]?.canonicalPath,
    )
  );
}

function capturedPathIdentitiesMatch(
  resolver: ModuleResolver,
  identities: readonly CapturedPathIdentity[],
): boolean {
  return identities.every((identity) => {
    const current = resolver.capturedPathIdentity(identity.lexicalPath);

    return (
      current !== undefined &&
      current.lexicalPath === identity.lexicalPath &&
      current.canonicalPath === identity.canonicalPath
    );
  });
}

function retainCapturedNativeEmissionResolution(
  compilation: ProjectCompilation,
  prepared: PreparedNativeEmissionState,
): void {
  if (!isPlainOutputModuleMap(compilation.modules)) return;

  const checkingEncoding = checkedDataEncoding(compilation.checking, true);
  const moduleEntries = Array.from(
    Map.prototype.entries.call(compilation.modules) as IterableIterator<[string, CompileResult]>,
  );

  if (
    !prepared.capturedResolution ||
    checkingEncoding === undefined ||
    hasErrorDiagnostics(compilation.checking.diagnostics) !== false ||
    moduleEntries.length !== prepared.entries.length ||
    moduleEntries.some(
      ([filename, result], index) =>
        filename !== prepared.entries[index]?.[0] ||
        hasErrorDiagnostics(result.diagnostics) !== false ||
        capturedNativeEmissionModuleEntry(filename, result) === undefined,
    )
  )
    return;

  const capturedEntries = moduleEntries.map(([filename, result]) =>
    capturedNativeEmissionModuleEntry(filename, result)!,
  );

  capturedNativeEmissionCompilations.set(compilation, {
    resolution: prepared.capturedResolution,
    checking: compilation.checking,
    modules: compilation.modules,
    checkingEncoding,
    moduleEntries: Object.freeze(capturedEntries),
  });
}

function capturedNativeEmissionModuleEntry(
  filename: string,
  result: CompileResult,
): CapturedNativeEmissionCompilationState["moduleEntries"][number] | undefined {
  const code = ownDataProperty(result, "code");
  const map = ownDataProperty(result, "map");

  if (!code.ok || typeof code.value !== "string" || !map.ok) return undefined;

  const resultEncoding = checkedOutputDataEncoding(result);

  if (resultEncoding === undefined) return undefined;

  const mapPrototype =
    typeof map.value === "object" && map.value !== null
      ? Object.getPrototypeOf(map.value)
      : undefined;

  return Object.freeze({
    filename,
    result,
    code: code.value,
    map: map.value,
    mapPrototype,
    resultEncoding,
  });
}

function capturedNativeEmissionCompilationIntact(
  compilation: ProjectCompilation,
  state: EmittedCompilationSnapshot,
): boolean {
  try {
    const checking = ownDataProperty(compilation, "checking");
    const modules = ownDataProperty(compilation, "modules");

    if (
      !checking.ok ||
      checking.value !== state.checking ||
      !modules.ok ||
      modules.value !== state.modules ||
      !isPlainOutputModuleMap(state.modules) ||
      checkedDataEncoding(state.checking, true) !== state.checkingEncoding ||
      hasErrorDiagnostics(state.checking.diagnostics) !== false
    )
      return false;

    const moduleEntries = Array.from(
      Map.prototype.entries.call(state.modules) as IterableIterator<[string, CompileResult]>,
    );

    if (moduleEntries.length !== state.moduleEntries.length) return false;

    return state.moduleEntries.every((entry, index) => {
      const current = moduleEntries[index];
      const code = ownDataProperty(entry.result, "code");
      const map = ownDataProperty(entry.result, "map");
      const diagnostics = ownDataProperty(entry.result, "diagnostics");
      const mapPrototype =
        map.ok && typeof map.value === "object" && map.value !== null
          ? Object.getPrototypeOf(map.value)
          : undefined;

      return (
        current !== undefined &&
        current[0] === entry.filename &&
        current[1] === entry.result &&
        code.ok &&
        code.value === entry.code &&
        map.ok &&
        map.value === entry.map &&
        mapPrototype === entry.mapPrototype &&
        checkedOutputDataEncoding(entry.result) === entry.resultEncoding &&
        diagnostics.ok &&
        hasErrorDiagnostics(diagnostics.value) === false
      );
    });
  } catch {
    return false;
  }
}

/**
 * @internal Check that output modules remain an ordinary, unextended Map.
 * @param value Candidate emitted module map.
 * @returns Whether it has the standard Map prototype, no own properties, and a Map internal slot.
 */
function isPlainOutputModuleMap(value: unknown): value is Map<string, CompileResult> {
  try {
    if (
      typeof value !== "object" ||
      value === null ||
      Object.getPrototypeOf(value) !== Map.prototype ||
      Reflect.ownKeys(value).length !== 0
    )
      return false;

    Map.prototype.entries.call(value);

    return true;
  } catch {
    return false;
  }
}

function ownDataProperty(
  value: unknown,
  key: PropertyKey,
): { readonly ok: true; readonly value: unknown } | { readonly ok: false } {
  try {
    if (typeof value !== "object" || value === null) return { ok: false };
    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (!descriptor || !("value" in descriptor)) return { ok: false };

    return { ok: true, value: descriptor.value };
  } catch {
    return { ok: false };
  }
}

function hasErrorDiagnostics(value: unknown): boolean | undefined {
  if (!Array.isArray(value)) return undefined;

  const length = Object.getOwnPropertyDescriptor(value, "length");

  if (!length || !("value" in length) || typeof length.value !== "number") return undefined;

  for (let index = 0; index < length.value; index++) {
    const item = Object.getOwnPropertyDescriptor(value, String(index));

    if (!item || !("value" in item)) return undefined;

    const severity = ownDataProperty(item.value, "severity");

    if (!severity.ok || typeof severity.value !== "string") return undefined;
    if (severity.value === "error") return true;
  }

  return false;
}

function styleIdentity(filename: string, root: string | undefined): string {
  return root ? relative(root, filename).replaceAll("\\", "/") : filename;
}
