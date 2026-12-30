import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import { parseSync } from "oxc-parser";
import { moduleImportCoverage } from "./native-module-imports.ts";
import {
  authoredDefaultPagePropsCapture,
  checkingView,
  checkingViewNativeMarkupCapture,
  checkingViewRouteLoadCapture,
  type CheckingView,
  type CheckingViewNativeMarkupCapture,
  type CheckingViewRouteLoadCapture,
  type NativeMarkupProjection,
  type RouteCheckingModeV1,
  type RouteCheckingSelectionV1,
} from "./checking-view.ts";
import { analyzeModule, type ModuleAnalysis } from "./compilation.ts";
import { analyzeNativeEventOptions } from "./event-options.ts";
import { conventionalDefaultComponent } from "./canonical.ts";
export type { CheckingView } from "./checking-view.ts";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  API,
  fileNameToDocumentURI,
  NodeBuilderFlags,
  SignatureKind,
  SymbolFlags,
  TypeFlags,
  type NodeHandle,
  type Project,
  type Signature as NativeSignature,
  type Type as NativeType,
  type TypeParameter as NativeTypeParameter,
  type Symbol as NativeSymbol,
} from "typescript/unstable/async";
import {
  SyntaxKind,
  isIdentifier,
  isImportDeclaration,
  isNonNullExpression,
  isNamedImports,
  isPropertyAccessExpression,
  isStringLiteral,
  isVariableStatement,
  type Expression,
  type ImportClause,
  type Node,
  type SourceFile,
  type TypeNode,
} from "typescript/unstable/ast";
import type { CanonicalCapture, CanonicalModule, CompilerDiagnostic, SourceSpan } from "./ir.ts";
import { RouteScanError, scanRouteFiles } from "./scanner.ts";
import {
  analyzeRouteModule,
  checkRouteModulePlan,
  issueCheckedRouteGuardAnalyses,
  planRouteModule,
  readIssuedRouteGuardAnalyses,
  type GuardGlobalReference,
  type RouteAnalysisResult,
  type RouteModulePlan,
} from "./route-analysis.ts";
import {
  analyzeComponentProps,
  createTrustedPropsBrandReader,
  isPendingRenderedPropDiagnostic,
  unprovedRenderedPropDiagnostics,
} from "./props-analysis.ts";
import { createOperationCallAnalyzer } from "./operation-call-analysis.ts";
import {
  generatePageDeclarations,
  pageDeclarationsForSnapshot,
  PAGE_DECLARATION_MARKER,
} from "./page-types.ts";
import { analyzeBrowserCapabilities } from "./capability-analysis.ts";
import {
  ModuleResolver,
  captureGeneratedDeclarationPaths,
  matchesCapturedPackageExport,
  copyModuleResolutionEdgeV2,
  sameModuleResolutionEdgeV2,
  type CapturedGeneratedAliasOrigin,
  type CapturedModuleSource,
  type CapturedPackageManifest,
  type ModuleResolutionEdge,
  type ModuleResolutionProvenance,
  type ProjectResolutionOverrides,
} from "./module-resolution.ts";
import type { ChannelProjectDefaults } from "hesperia/runtime";
import { CheckingInputSnapshot, type CapturedCheckingInput } from "./checking-inputs.ts";
import { normalizeFilename as normalize } from "./utils.ts";
import {
  TypingHostObservationRecorder,
  createStructuralTypeCapture,
  captureTypingInputEnvironment,
  captureNativeExecutableSelection,
  finalizeCheckingSessionTypingInputCapturePair,
  ownsFinalBindingInputs,
  finalizeCheckingSessionTypingInputCapture,
  hasRequestedTypingEvidenceCapture,
  readLiveTypingInputCapture,
  registerCheckingSessionTypingState,
  requestTypingEvidenceCapture,
  sameExecutableIdentity,
  type CheckedTypeEvidence,
  type TypeEvidenceFailure,
  type NativeExecutableIdentity,
  type NativeExecutableInputCapture,
  type NativeExecutableSelection,
  type LiveTypingInputCapture,
  type TypingHostObservation,
  type TypingInputEnvironment,
} from "./typing-inputs.ts";
import {
  analysisFingerprint,
  captureCheckingModules,
  checkedAnalysisOrigin,
  checkedSourceOrigin,
  isCurrentCheckingFailure,
  isExecutableCheckedModule,
  issueNativeCheckingOrigin,
  nativePopulation,
  type CapturedCheckingModules,
  type CheckedSourceOrigin,
  managedRouteProjectionOwner,
  type ManagedRouteProjectionOwner,
} from "./checking-origin.ts";
import {
  analyzeRouteLoadInProject,
  assertNativePageDefaultImport,
  assertNativePageLoadAction,
  checkedNativePageLoadActionRows,
  checkedNativeDiscoveryDispatch,
  checkedNativePageDispatchImports,
  bindNativeRouteLoadArtifactInProject,
  analyzeRouteEntriesInProject,
  analyzeRouteInputsInProject,
  analyzeStaticPagePropsInProject,
  mergeStaticRowShapes,
  readNativeDefaultPageParameter,
  unprovedRouteLoad,
  type CheckedRouteLoadResult,
  type CheckedRouteEntriesResult,
  type CheckedRouteInputsResult,
  type NativeStaticPagePropsEvidence,
  type StaticRowShapeV1,
  type RouteEntriesSourceSpanMapper,
} from "./route-load-analysis.ts";
import {
  inheritTarget,
  targetFor,
  TERMINAL_CHECKING_IMPORT_REPLACEMENTS,
  terminalCheckingModuleDeclarations,
  terminalJsxDeclarations,
  terminalOptionDiagnostics,
} from "./terminal-cli.ts";
export type { CapturedCheckingInput } from "./checking-inputs.ts";
export type {
  CheckedRouteLoadResult,
  CheckedRouteEntriesResult,
  CheckedRouteInputsResult,
} from "./route-load-analysis.ts";

/** A virtual module in one immutable TypeScript checking snapshot. */
export interface VirtualModule {
  /** Source identity, resolved against the checking root when relative. */
  readonly filename: string;
  /** Complete authored text captured for this checking snapshot. */
  readonly source: string;
}

/** @internal Page imports selected and verified by the configured request-source producer. */
export interface ConfiguredNativePageImport {
  readonly routeId: string;
  readonly composition: VirtualModule;
  readonly page: VirtualModule;
  readonly pageSpecifier: string;
  readonly compositionSpecifier: string;
  readonly actions: readonly ConfiguredNativePageLoadAction[];
}

interface ConfiguredNativePageLoadAction {
  readonly routeId: string;
  readonly sourceFilename: string;
  readonly sourceDigest: string;
  readonly module: VirtualModule;
  readonly dispatcherSpecifier: string;
}

/** @internal The selected dispatcher and its checked Page imports. */
export interface ConfiguredNativePageDispatch {
  readonly dispatcher: VirtualModule;
  readonly pages: readonly ConfiguredNativePageImport[];
}

/** Options for checking a group of authored modules as one project. */
export interface ProjectCheckingOptions {
  /** Filesystem root used to resolve relative module names and package imports. */
  readonly root?: string;
  /** Extra declaration or source files made available to every checked module. */
  readonly additionalFiles?: readonly VirtualModule[];
  /** @internal Server-only TypeScript roots kept out of compiler analysis and browser entries. */
  readonly checkingRoots?: readonly VirtualModule[];
  /** Permit the explicit unsafeHTML escape hatch in authored modules. */
  readonly allowUnsafeHTML?: boolean;
  /** Associate the embedded-document permission with emitted definitions. */
  readonly allowUnsafeEmbed?: boolean;
  /** Complete project channel fallback pair; omission uses 10000 ms and 64 unfinished sends. */
  readonly channelDefaults?: ChannelProjectDefaults;
  /** Enable document-shell validation for the project's root app module. */
  readonly documentShell?: boolean;
  /** Prove that browser entries do not reach host-only capabilities. */
  readonly browserTarget?: boolean;
  /** @internal Select generated server operations or browser resume continuations. */
  readonly renderTarget?: "server" | "resume";
  /** @internal Captured build identity shared by server and resume emission. */
  readonly renderIdentity?: string;
  /** @internal Shared build snapshot; supplied by Hesperia tooling. External callers use resolutionOverrides. */
  readonly resolution?: ModuleResolver;
  /** Exact browser import names mapped to replacement module specifiers. */
  readonly resolutionOverrides?: ProjectResolutionOverrides;
  /** @internal Compiler-generated runtime import identity supplied by Hesperia tooling. */
  readonly runtimeModule?: string;
  /** @internal Exact private native bridge import used by the final server Graph emission. */
  readonly nativeGraphBridgeSpecifier?: string;
  /** @internal Shared private CSS plan module for generated browser emission. */
  readonly styleRuntimeModule?: string;
  /** @internal Modules whose complete static CSS closure is nonempty. */
  readonly styledEntryIds?: ReadonlySet<string>;
  /** @internal Shell entry bound to the shared plan even when its static CSS closure is empty. */
  readonly styleShellEntryId?: string;
  /** @internal Root for project-relative private CSS entry and owner IDs. */
  readonly styleIdentityRoot?: string;
  /** @internal Route-mode type projections copied from Tooling's resolved plan; they do not establish runtime eligibility. Omission keeps ordinary request checking. */
  readonly routeSelections?: readonly RouteCheckingSelectionV1[];
}

/** Diagnostics grouped by authored module. */
export interface CheckedModule {
  /** Authored module identity supplied to the checking project. */
  readonly filename: string;
  /** Compiler and TypeScript diagnostics belonging to this module. */
  readonly diagnostics: readonly CompilerDiagnostic[];
}

/** TypeScript 7 checking result for an authored TSX project. */
export interface ProjectCheckingResult {
  /** Combined diagnostics; use `modules` when the owning filename is needed. */
  readonly diagnostics: readonly CompilerDiagnostic[];
  /** External declarations and configuration files captured by the native TypeScript snapshot. */
  readonly checkingInputs: readonly CapturedCheckingInput[];
  /** Per-module diagnostics with positions mapped back to authored source. */
  readonly modules: readonly CheckedModule[];
  /** Native TypeScript snapshot identifier; not a reproducible build digest. */
  readonly snapshotId: number;
}

/**
 * Run TypeScript 7's native project checker against one virtual module.
 *
 * @param module Authored module to check.
 * @param additionalFiles Extra virtual files available to the checker.
 * @returns A promise for authored diagnostics and captured project inputs. The native project
 * snapshot is disposed before the promise resolves.
 */
export function checkVirtualModule(
  module: VirtualModule,
  additionalFiles: readonly VirtualModule[] = [],
): Promise<ProjectCheckingResult> {
  return checkProjectModules([module], { additionalFiles });
}

/**
 * Check authored TS/TSX modules in one immutable TypeScript 7 snapshot.
 *
 * A temporary project pins JSX preserve mode and loads the authored modules
 * plus the native DOM JSX declaration view. TypeScript diagnostics therefore
 * describe authored source and retain offsets into that source; generated JS
 * is never used for type checking. The returned promise resolves after the
 * native snapshot has been disposed.
 *
 * @param modules Authored modules checked together in one project snapshot.
 * @param options Root, auxiliary files, and checking behavior for the project.
 * @returns A promise for diagnostics mapped to authored source and the external inputs captured
 * by this check. The promise rejects if native checking fails; cleanup failures are included in
 * an `AggregateError` when checking also failed.
 */
export async function checkProjectModules(
  modules: readonly VirtualModule[],
  options: ProjectCheckingOptions = {},
): Promise<ProjectCheckingResult> {
  const session = await openCheckingProject(modules, options);

  try {
    const primary = session.result;
    const staticResult = checkedRouteModeResult(session, "static");

    return staticResult ? combineProjectCheckingResults(primary, staticResult) : primary;
  } finally {
    await session.dispose();
  }
}

/** One checked immutable project retained for editor queries into its virtual source. */
export interface CheckingSession {
  /** Serializable compiler results associated with this native checking snapshot. */
  readonly analyses: ReadonlyMap<string, ModuleAnalysis>;
  /** Native TypeScript project; absent only when project creation failed. */
  readonly project: Project | undefined;
  /** Compiler and type diagnostics mapped to authored files. */
  readonly result: ProjectCheckingResult;
  /** Checking views indexed by normalized absolute filename. */
  readonly views: ReadonlyMap<string, CheckingView>;
  /**
   * @internal Print the checked type of one exact node as JSDoc syntax.
   * @param request Exact checking-view source node to query.
   * @returns The JSDoc type and required template tags, or an unresolved reason.
   */
  readonly printCheckedJSDocType?: (
    request: CheckedJSDocTypeRequest,
  ) => Promise<CheckedJSDocTypeResult>;

  /** Release the native project snapshot; repeated calls share the same cleanup promise. */
  dispose(): Promise<void>;
}

/** Same-session native facts for a scanner-selected static page. */
export interface CheckedNativeStaticPageDimensions {
  /** Actual static child session that owns the native references. */
  readonly session: CheckingSession;
  /** Exact project queried for the page and its route-chain entries. */
  readonly project: Project;
  /** Scanner-owned page SourceFile from that Program. */
  readonly pageSource: SourceFile;
  /** Exact checking view bound to the authored page source. */
  readonly pageView: CheckingView;
  /** Authored default props, trusted brand and native input type references. */
  readonly pageProps: NativeStaticPagePropsEvidence;
  /** Entries results for every scanner route source in the selected page's ancestry chain. */
  readonly routeEntries: readonly CheckedRouteEntriesResult[];
}

/** Scanner and native observations for one selected static page. */
export type CheckedStaticPageDimensionsResult =
  | {
      /** The page source, branded props and route-chain entries were read in one live Program. */
      readonly kind: "proved";
      /** Authored page filename. */
      readonly filename: string;
      /** Exact scanner route identity. */
      readonly routeId: string;
      /** Exact scanner route pattern checked against the native StaticPage brand. */
      readonly pattern: string;
      /** Parameter names derived from the scanner path segments. */
      readonly parameters: readonly string[];
      /** Whether route-chain entries were absent or declared in the native source. */
      readonly entryState: "absent" | "declared";
      /** Actual native shape of the page params property. */
      readonly params: StaticRowShapeV1;
      /** Search keys derived from all same-session route-chain entries declarations. */
      readonly search: StaticRowShapeV1;
      /** Input keys from the actual authored StaticPage brand. */
      readonly inputs: StaticRowShapeV1;
      /** Non-enumerable live native references; consume before disposing the session. */
      readonly native: CheckedNativeStaticPageDimensions;
    }
  | {
      /** The live source or scanner chain did not establish the complete contract. */
      readonly kind: "unproved";
      /** Authored page filename. */
      readonly filename: string;
      /** Specific source, session or scanner condition that prevented qualification. */
      readonly reason: string;
    };

/** @internal Exact source location used for a checked JSDoc type query. */
export interface CheckedJSDocTypeRequest {
  /** Authored or native checking-view filename retained by this session. */
  readonly filename: string;
  /** Start offset in the exact TypeScript checking view. */
  readonly start: number;
  /** End-exclusive offset for exact-span queries; omitted for an authenticated parameter binding. */
  readonly end?: number;
  /** Resolve an identifier, its exact parameter declaration, or a captured parameter binding. */
  readonly kind: "identifier" | "parameter" | "parameter-binding";
  /** Raw identifier spelling expected at the selected span. */
  readonly expectedText?: string;
  /** Decoded symbol name expected for the selected binding identifier. */
  readonly expectedName?: string;
}

/** @internal Checked type text or an explicit reason that the query could not be represented. */
export type CheckedJSDocTypeResult =
  | {
      /** The type printer produced a JSDoc type expression. */
      readonly kind: "printed";
      /** TypeScript type expression for one JSDoc parameter. */
      readonly jsDocType: string;
      /** Raw payloads to place after `@template`, in lexical declaration order. */
      readonly templates: readonly string[];
    }
  | {
      /** The source or type could not be tied to one exact representation. */
      readonly kind: "unresolved";
      /** Short reason suitable for a build diagnostic or report. */
      readonly reason: string;
    };

/** @internal One capture's checked JSDoc type for a hoisted native factory. */
export interface NativeFactoryCaptureTyping {
  /** Canonical lexical identity used to join this type to generated captures. */
  readonly bindingId: string;
  /** Printed actual capture type. */
  readonly jsDocType: string;
  /** Raw payloads to place after `@template`. */
  readonly templates: readonly string[];
}

interface NativeFactoryModuleTyping {
  readonly filename: string;
  readonly analysis: ModuleAnalysis;
  readonly emissionAnalysis: ModuleAnalysis;
  readonly nativeFilename: string;
  readonly source: string;
  readonly sourceDigest: string;
  readonly view: CheckingView;
  readonly viewSource: string;
  readonly generatedOffset: CheckingView["generatedOffset"];
  readonly mapOffset: ModuleAnalysis["mapOffset"];
  readonly analysisFingerprint: string;
  readonly emissionFingerprint: string;
  readonly captures: ReadonlyMap<string, NativeFactoryCaptureTyping>;
}

interface NativeFactorySessionTyping {
  readonly session: CheckingSession;
  readonly project: Project;
  readonly origin: CheckedSourceOrigin;
  readonly modules: ReadonlyMap<string, NativeFactoryModuleTyping>;
}

/** One native-checker query retained for an exact generated call and authored JSX element. */
export interface CheckedNativeMarkupContextRow {
  readonly projection: NativeMarkupProjection;
  /** Present only when the live checker confirmed this call's contextual type twice. */
  readonly contextualQuery?: {
    readonly projectionIndex: number;
    readonly helper: {
      readonly filename: string;
      readonly sourceDigest: string;
      readonly declarationSpan: SourceSpan;
      readonly propsParameterSpan: SourceSpan;
    };
  };
  readonly propsType: CheckedTypeEvidence;
}

/**
 * Private compiler provenance carried from an active checked session to its compatible plan.
 * The original and emission analyses, view, project, and session stay identity-bound here.
 */
export interface CheckedNativeMarkupContext {
  readonly session: CheckingSession;
  readonly project: Project;
  readonly origin: CheckedSourceOrigin;
  readonly filename: string;
  readonly nativeFilename: string;
  readonly sourceAnalysis: ModuleAnalysis;
  readonly emissionAnalysis: ModuleAnalysis;
  readonly sourceDigest: string;
  readonly view: CheckingView;
  readonly viewCapture: CheckingViewNativeMarkupCapture;
  readonly mapOffset: ModuleAnalysis["mapOffset"];
  readonly analysisFingerprint: string;
  readonly emissionFingerprint: string;
  readonly rows: readonly CheckedNativeMarkupContextRow[];
  readonly rowsFingerprint: string;
}

interface CheckedRouteSessionSource {
  readonly filename: string;
  readonly nativeFilename: string;
  readonly source: string;
  readonly view: CheckingView;
}

interface NativeMarkupCallExpression extends Node {
  readonly expression?: Node;
  readonly arguments?: readonly Node[];
  readonly typeArguments?: readonly Node[];
}

interface NativeMarkupObjectLiteral extends Node {
  readonly properties?: readonly Node[];
}

interface NativeMarkupPropertyAssignment extends Node {
  readonly name?: Node;
}

interface NativeMarkupFunctionDeclaration extends Node {
  readonly name?: Node;
  readonly parameters?: readonly Node[];
  readonly typeParameters?: readonly Node[];
}

type CallableCheckedLoad = Extract<CheckedRouteLoadResult, { readonly kind: "callable" }>;
type CheckedLoadArtifact = Extract<
  Awaited<ReturnType<typeof bindNativeRouteLoadArtifactInProject>>,
  { readonly kind: "bound" }
>;

type ConfiguredLoadBinding = {
  readonly action: ConfiguredNativePageLoadAction;
  readonly routeView: CheckingView;
  readonly artifactView: CheckingView;
} & (
  | { readonly result: CallableCheckedLoad; readonly bound: CheckedLoadArtifact }
  | { readonly result: CheckedRouteLoadResult; readonly bound: undefined }
);

interface CheckedRouteSessionState {
  readonly project: Project | undefined;
  readonly root: string;
  readonly sources: readonly CheckedRouteSessionSource[];
  readonly routeMode?: RouteCheckingModeV1;
  readonly routePopulation?: RouteCheckingSelectionPopulation;
  readonly staticRoutesWithoutEntries?: ReadonlySet<string>;
  readonly routeAnalyses?: ReadonlyMap<string, RouteAnalysisResult>;
  readonly configuredLoadBindings?: ReadonlyMap<string, ConfiguredLoadBinding>;
  readonly isActive: () => boolean;
}

interface CheckedRouteScan {
  readonly kind: "complete" | "unproved";
  readonly routes: readonly {
    readonly filename: string;
    readonly routeId: string;
    readonly pattern: string;
  }[];
}

function routeReceiptSourceEligible(
  session: CheckingSession,
  state: CheckedRouteSessionState,
  source: CheckedRouteSessionSource,
  mode: RouteCheckingModeV1,
): boolean {
  if ((state.routeMode ?? "request") !== mode) return false;
  if (!state.routePopulation) return mode === "request";
  const filename = normalize(source.nativeFilename);
  const selection = state.routePopulation.byFilename.get(filename);
  if (selection) return selection.modes.includes(mode);
  const scan = checkingSessionRouteScans.get(session);
  return (
    mode === "request" &&
    scan?.kind === "complete" &&
    scan.routes.filter((route) => normalize(route.filename) === filename).length === 1
  );
}

interface IssuedBrowserModuleBindingsState {
  readonly managedRouteTable?: object;
  readonly session: CheckingSession;
  readonly project: Project;
  readonly origin: CheckedSourceOrigin;
  readonly resolver: ModuleResolver;
  readonly environment: TypingInputEnvironment;
  readonly checkingInputs: readonly CapturedCheckingInput[];
  readonly rootFacts: readonly BrowserBindingRootSourceFact[];
  readonly evidence: BrowserModuleBindingsEvidence;
}

const managedRouteOwners = new WeakMap<BrowserModuleBindingsEvidence, () => boolean>();
const ordinaryNativeDiscoverySessions = new WeakSet<CheckingSession>();
const checkedRouteSessions = new WeakMap<CheckingSession, CheckedRouteSessionState>();
const checkingSessionRouteScans = new WeakMap<CheckingSession, CheckedRouteScan>();
const checkedRouteGuardRequests = new WeakMap<ProjectCheckingOptions, true | CheckingSession>();

/** @internal Select the configured browser guard owner, or reuse it in its paired native check. */
export function requestCheckedRouteGuardAnalyses(
  options: ProjectCheckingOptions,
  browserOwner?: CheckingSession,
): void {
  checkedRouteGuardRequests.set(options, browserOwner ?? true);
}
const checkedRouteModeSessions = new WeakMap<
  CheckingSession,
  ReadonlyMap<RouteCheckingModeV1, CheckingSession>
>();
const additionalCheckingSessions = new WeakMap<CheckingSession, readonly CheckingSession[]>();
const checkingSessionResolutions = new WeakMap<CheckingSession, ModuleResolver>();
const originalBrowserCheckingSessions = new WeakSet<CheckingSession>();

/** @internal Only a successfully opened Project whose original checking call selected the browser target. */
export function originalBrowserCheckingResolver(
  session: CheckingSession,
): ModuleResolver | undefined {
  return originalBrowserCheckingSessions.has(session)
    ? checkingSessionResolutions.get(session)
    : undefined;
}
const nativeMarkupContextsByAnalysis = new WeakMap<ModuleAnalysis, CheckedNativeMarkupContext>();
const nativeFactoryTypeContexts = new WeakMap<CheckingSession, NativeFactorySessionTyping>();
const issuedBrowserModuleBindings = new WeakMap<
  BrowserModuleBindingsCapture,
  IssuedBrowserModuleBindingsState
>();

/**
 * @internal Return the resolver retained for this exact checking session.
 * @param session The exact compiler-issued checking session.
 * @returns Its retained module resolver, or `undefined` when none was supplied.
 */
export function checkedSessionModuleResolver(session: CheckingSession): ModuleResolver | undefined {
  return checkingSessionResolutions.get(session);
}

/**
 * @internal Check the retained project identity and activity of a registered checking session.
 * @param session The exact compiler-issued checking session.
 * @returns Whether that session is registered, still bound to its original project, and active.
 */
export function isCheckingSessionActive(session: CheckingSession): boolean {
  const state = checkedRouteSessions.get(session);

  return state !== undefined && state.project === session.project && state.isActive();
}

async function printCheckedJSDocTypeForSession(
  session: CheckingSession,
  request: CheckedJSDocTypeRequest,
): Promise<CheckedJSDocTypeResult> {
  try {
    if (!isCheckingSessionActive(session))
      return unresolvedJSDocType("checking session is inactive");

    const project = session.project;
    const origin = checkedSourceOrigin(session, session.result);

    if (
      !project ||
      !origin ||
      origin.session !== session ||
      origin.project !== project ||
      !origin.isActive()
    )
      return unresolvedJSDocType("checking session is not bound to its active Project");

    const sources = origin.population.filter(
      (source) =>
        normalize(source.filename) === normalize(request.filename) ||
        normalize(source.nativeKey) === normalize(request.filename),
    );

    if (sources.length !== 1)
      return unresolvedJSDocType("filename does not identify one checked source");

    const source = sources[0]!;
    const analysis = session.analyses.get(source.filename);
    const checked = analysis ? checkedAnalysisOrigin(analysis) : undefined;
    const view = session.views.get(normalize(source.nativeKey));

    if (
      !analysis ||
      !checked ||
      checked.origin !== origin ||
      checked.fact.analysis !== analysis ||
      checked.fact.filename !== source.filename ||
      checked.fact.sourceDigest !== source.sourceDigest ||
      analysis.authoredSourceDigest !== source.sourceDigest ||
      !view ||
      !origin.viewEntries.some(
        ([filename, current]) =>
          normalize(filename) === normalize(source.nativeKey) && current === view,
      )
    )
      return unresolvedJSDocType("source analysis or CheckingView changed");

    const sourceFile = await project.program.getSourceFile(source.nativeKey);

    if (
      !sourceFile ||
      normalize(sourceFile.fileName) !== normalize(source.nativeKey) ||
      sourceFile.text !== view.source ||
      source.sourceDigest !== analysis.authoredSourceDigest ||
      source.sourceDigest !== checked.fact.sourceDigest
    )
      return unresolvedJSDocType("Program source is not the session's exact CheckingView");

    const selected = exactCheckingJSDocNode(sourceFile, request);

    if (!selected)
      return unresolvedJSDocType("requested span is not the exact expected TypeScript node");

    if (request.expectedText !== undefined && selected.identifierText !== request.expectedText)
      return unresolvedJSDocType("requested identifier text changed");

    if (request.expectedName !== undefined) {
      const symbol = await project.checker.getSymbolAtLocation(selected.identifier);

      if (symbol?.name !== request.expectedName)
        return unresolvedJSDocType("requested identifier resolves to a different binding");
    }

    const type = await project.checker.getTypeAtLocation(selected.queryNode);

    if (!type || type.isErrorType())
      return unresolvedJSDocType("TypeScript returned no usable checked type");

    const printedType = await printCheckedJSDocTypeNode(project, type, selected.queryNode);

    if (!printedType) return unresolvedJSDocType("TypeScript could not print a checked type node");

    const templates = await checkedJSDocTemplates(
      project,
      selected.queryNode,
      sourceFile,
      printedType.node,
    );

    if (!templates)
      return unresolvedJSDocType("generic type parameters could not be represented in JSDoc");

    if (
      !isCheckingSessionActive(session) ||
      session.project !== project ||
      checkedSourceOrigin(session, session.result) !== origin ||
      session.analyses.get(source.filename) !== analysis ||
      session.views.get(normalize(source.nativeKey)) !== view ||
      sourceFile.text !== view.source ||
      !origin.isActive()
    )
      return unresolvedJSDocType("checked source or Project changed during type printing");

    return Object.freeze({
      kind: "printed" as const,
      jsDocType: printedType.text,
      templates: Object.freeze(templates),
    });
  } catch (error) {
    const detail = error instanceof Error && error.message ? `: ${error.message}` : "";

    return unresolvedJSDocType(`checker or type printer failed${detail}`);
  }
}

interface ExactCheckingJSDocNode {
  readonly identifier: Node;
  readonly queryNode: Node;
  readonly identifierText: string;
}

interface JSDocTypeParameterDeclaration extends Node {
  readonly name: Node;
  readonly constraint?: TypeNode;
  readonly default?: TypeNode;
}

interface JSDocTypeParameterContainer extends Node {
  readonly typeParameters?: readonly JSDocTypeParameterDeclaration[];
}

interface JSDocTypeParameterCandidate {
  readonly id: number;
  readonly type: NativeTypeParameter;
  readonly declaration: JSDocTypeParameterDeclaration;
  readonly name: string;
}

function exactCheckingJSDocNode(
  sourceFile: SourceFile,
  request: CheckedJSDocTypeRequest,
): ExactCheckingJSDocNode | undefined {
  if (
    !Number.isSafeInteger(request.start) ||
    request.start < 0 ||
    request.start >= sourceFile.text.length ||
    (request.kind === "parameter-binding" && request.expectedName === undefined) ||
    (request.kind !== "parameter-binding" &&
      (typeof request.end !== "number" ||
        !Number.isSafeInteger(request.end) ||
        request.end <= request.start ||
        request.end > sourceFile.text.length))
  )
    return undefined;

  const matches: ExactCheckingJSDocNode[] = [];

  walkNativeMarkupNodes(sourceFile, (node) => {
    if (node.kind !== SyntaxKind.Identifier || node.getStart(sourceFile) !== request.start) return;

    if (request.kind === "parameter-binding") {
      const identifierText = node.getText(sourceFile);

      if (
        (request.expectedText === undefined || identifierText === request.expectedText) &&
        isParameterBindingName(node)
      )
        matches.push({ identifier: node, queryNode: node, identifierText });

      return;
    }

    if (node.getEnd() !== request.end) return;

    if (request.kind === "identifier") {
      matches.push({
        identifier: node,
        queryNode: node,
        identifierText: node.getText(sourceFile),
      });

      return;
    }

    const parent = (node as Node & { readonly parent?: Node }).parent as
      | (Node & { readonly name?: Node })
      | undefined;

    if (parent?.kind === SyntaxKind.Parameter && parent.name === node)
      matches.push({
        identifier: node,
        queryNode: parent,
        identifierText: node.getText(sourceFile),
      });
  });

  return matches.length === 1 ? matches[0] : undefined;
}

function isParameterBindingName(node: Node): boolean {
  let current = node;

  while (true) {
    const parent = (current as Node & { readonly parent?: Node }).parent;

    if (!parent) return false;

    if (parent.kind === SyntaxKind.Parameter)
      return (parent as Node & { readonly name?: Node }).name === current;

    if (parent.kind === SyntaxKind.BindingElement) {
      if ((parent as Node & { readonly name?: Node }).name !== current) return false;

      current = parent;
      continue;
    }

    if (
      parent.kind === SyntaxKind.ObjectBindingPattern ||
      parent.kind === SyntaxKind.ArrayBindingPattern
    ) {
      current = parent;
      continue;
    }

    return false;
  }
}

const CHECKED_JSDOC_TYPE_FLAGS =
  NodeBuilderFlags.NoTruncation |
  NodeBuilderFlags.UseStructuralFallback |
  NodeBuilderFlags.UseFullyQualifiedType |
  NodeBuilderFlags.UseOnlyExternalAliasing;

interface PrintedJSDocTypeNode {
  readonly node: TypeNode;
  readonly text: string;
}

async function printCheckedJSDocTypeNode(
  project: Project,
  type: NativeType,
  enclosingNode: Node,
): Promise<PrintedJSDocTypeNode | undefined> {
  const typeNode = await project.checker.typeToTypeNode(
    type,
    enclosingNode,
    CHECKED_JSDOC_TYPE_FLAGS,
  );

  if (!typeNode) return undefined;

  const printed = (await project.emitter.printNode(typeNode)).trim();

  return printed ? Object.freeze({ node: typeNode, text: printed }) : undefined;
}

async function checkedJSDocTemplates(
  project: Project,
  enclosingNode: Node,
  sourceFile: SourceFile,
  rootTypeNode: TypeNode,
): Promise<readonly string[] | undefined> {
  const groups: JSDocTypeParameterDeclaration[][] = [];
  let current: Node | undefined = enclosingNode;

  while (current) {
    const parameters = (current as JSDocTypeParameterContainer).typeParameters;

    if (parameters?.length) groups.push([...parameters]);

    current = (current as JSDocTypeParameterContainer).parent;
  }

  const candidates = new Map<number, JSDocTypeParameterCandidate>();

  for (const declaration of groups.reverse().flat()) {
    if (declaration.kind !== SyntaxKind.TypeParameter) continue;

    const type = await project.checker.getTypeAtLocation(declaration.name);

    if (!type?.isTypeParameter()) continue;

    const symbol = await type.getSymbol();
    const name = symbol?.name ?? declaration.name.getText(sourceFile);

    if (!name) return undefined;

    candidates.set(type.id, { id: type.id, type, declaration, name });
  }

  if (!candidates.size) return Object.freeze([]);

  const needed = new Set<number>();
  const candidatesByName = new Map<string, JSDocTypeParameterCandidate[]>();

  for (const candidate of candidates.values()) {
    const matches = candidatesByName.get(candidate.name) ?? [];
    matches.push(candidate);
    candidatesByName.set(candidate.name, matches);
  }

  const collectTypeNodeReferences = async (typeNode: TypeNode): Promise<boolean> => {
    const references: Node[] = [];

    walkNativeMarkupNodes(typeNode, (child) => {
      if (child.kind === SyntaxKind.TypeReference) references.push(child);
    });

    for (const reference of references) {
      const typeName = (reference as Node & { readonly typeName?: Node }).typeName;
      const names: Node[] = [];

      if (!typeName) return false;

      walkNativeMarkupNodes(typeName, (child) => {
        if (child.kind === SyntaxKind.Identifier) names.push(child);
      });

      for (const nameNode of names) {
        const name = (nameNode as Node & { readonly text?: string }).text;
        const possible = name ? candidatesByName.get(name) : undefined;

        if (!possible?.length) continue;

        let nameType: NativeType | undefined;

        try {
          nameType = await project.checker.getTypeAtLocation(nameNode);
        } catch {
          if (possible.length !== 1) return false;
          needed.add(possible[0]!.id);
          continue;
        }

        if (nameType?.isTypeParameter() && candidates.has(nameType.id)) needed.add(nameType.id);
        else if (!nameType) {
          if (possible.length !== 1) return false;
          needed.add(possible[0]!.id);
        }
      }
    }

    return true;
  };

  if (!(await collectTypeNodeReferences(rootTypeNode))) return undefined;

  const processed = new Set<number>();
  let changed = true;

  while (changed) {
    changed = false;

    for (const candidate of candidates.values()) {
      if (!needed.has(candidate.id) || processed.has(candidate.id)) continue;

      processed.add(candidate.id);
      changed = true;

      const constraint = await project.checker.getConstraintOfTypeParameter(candidate.type);

      if (constraint) {
        const constraintNode = await project.checker.typeToTypeNode(
          constraint,
          candidate.declaration,
          CHECKED_JSDOC_TYPE_FLAGS,
        );

        if (!constraintNode || !(await collectTypeNodeReferences(constraintNode))) return undefined;
      }

      const defaultNode = candidate.declaration.default;

      if (defaultNode && !(await collectTypeNodeReferences(defaultNode))) return undefined;
    }
  }

  const selected = [...candidates.values()].filter((candidate) => needed.has(candidate.id));
  const names = new Map<string, number>();
  const templates: string[] = [];

  for (const candidate of selected) {
    const prior = names.get(candidate.name);

    if (prior !== undefined && prior !== candidate.id) return undefined;

    names.set(candidate.name, candidate.id);

    const constraint = await project.checker.getConstraintOfTypeParameter(candidate.type);
    const constraintNode = constraint
      ? await printCheckedJSDocTypeNode(project, constraint, candidate.declaration)
      : undefined;

    if (constraint && !constraintNode) return undefined;

    const defaultNode = candidate.declaration.default;
    let defaultText: string | undefined;

    if (defaultNode) {
      const defaultType = await project.checker.getTypeFromTypeNode(defaultNode);

      if (!defaultType || defaultType.isErrorType()) return undefined;

      defaultText = (await printCheckedJSDocTypeNode(project, defaultType, candidate.declaration))
        ?.text;

      if (!defaultText) return undefined;
    }

    const constraintPrefix = constraintNode ? `{${constraintNode.text}} ` : "";
    templates.push(
      `${constraintPrefix}${defaultText ? `[${candidate.name}=${defaultText}]` : candidate.name}`,
    );
  }

  return Object.freeze(templates);
}

/**
 * @internal Prepare exact capture types before the synchronous terminal emitter starts.
 * @param session Active terminal checking session that owns the authored sources and Project.
 * @param renderTarget Optional native render projection selected for this emission.
 * @returns A promise that resolves after all captured bindings have exact checker-derived text.
 * @throws TypeError if a source, Project, capture binding, or printed type cannot be joined exactly.
 */
export async function prepareNativeFactoryTypeContext(
  session: CheckingSession,
  renderTarget: ProjectCheckingOptions["renderTarget"],
): Promise<void> {
  if (!isCheckingSessionActive(session))
    throw new TypeError("Native factory typing requires an active checking session");

  const origin = checkedSourceOrigin(session, session.result);
  const project = session.project;

  if (
    !origin ||
    !project ||
    origin.session !== session ||
    origin.project !== project ||
    !origin.isActive()
  )
    throw new TypeError("Native factory typing requires the session's active checked Project");

  const modules = new Map<string, NativeFactoryModuleTyping>();

  for (const [filename, analysis] of origin.analysisEntries) {
    if (session.analyses.get(filename) !== analysis)
      throw new TypeError(`Native factory typing rejected changed analysis: ${filename}`);

    const fact = origin.analyses.get(filename);
    const source = origin.population.find((entry) => entry.filename === filename);

    if (!fact || fact.analysis !== analysis || !source || source.sourceDigest !== fact.sourceDigest)
      throw new TypeError(`Native factory typing has no exact source association: ${filename}`);

    const emissionAnalysis =
      renderTarget === "server" || renderTarget === "resume" ? fact.emissionAnalysis : analysis;
    const view = session.views.get(normalize(source.nativeKey));
    const viewIsCurrent =
      view !== undefined &&
      origin.viewEntries.some(
        ([viewFilename, current]) =>
          normalize(viewFilename) === normalize(source.nativeKey) && current === view,
      );

    if (!view || !viewIsCurrent)
      throw new TypeError(`Native factory typing has no session-owned CheckingView: ${filename}`);

    const viewSource = view.source;
    const generatedOffset = view.generatedOffset;

    const captures = new Map<string, NativeFactoryCaptureTyping>();

    for (const capture of canonicalModuleCaptures(analysis.result.ir)) {
      const checkedType = await checkedCaptureJSDocType(
        session,
        filename,
        source.nativeKey,
        source.source,
        fact.mapOffset,
        view,
        capture,
      );

      if (checkedType.kind !== "printed")
        throw new TypeError(
          `Native factory capture ${capture.name} in ${filename} is unresolved: ${checkedType.reason}`,
        );

      const existing = captures.get(capture.bindingId);

      if (
        existing &&
        (existing.jsDocType !== checkedType.jsDocType ||
          !sameJSDocTemplates(existing.templates, checkedType.templates))
      )
        throw new TypeError(
          `Native factory capture ${capture.name} in ${filename} has conflicting checked types`,
        );

      if (!existing)
        captures.set(
          capture.bindingId,
          Object.freeze({
            bindingId: capture.bindingId,
            jsDocType: checkedType.jsDocType,
            templates: checkedType.templates,
          }),
        );
    }

    if (view.source !== viewSource || view.generatedOffset !== generatedOffset)
      throw new TypeError(`Native factory typing lost the exact CheckingView: ${filename}`);

    const analysisDigest = analysisFingerprint(analysis);
    const emissionDigest = analysisFingerprint(emissionAnalysis);

    if (!analysisDigest || !emissionDigest)
      throw new TypeError(`Native factory typing rejected changed source analysis: ${filename}`);

    modules.set(
      filename,
      Object.freeze({
        filename,
        analysis,
        emissionAnalysis,
        nativeFilename: source.nativeKey,
        source: source.source,
        sourceDigest: source.sourceDigest,
        view,
        viewSource,
        generatedOffset,
        mapOffset: fact.mapOffset,
        analysisFingerprint: analysisDigest,
        emissionFingerprint: emissionDigest,
        captures,
      }),
    );
  }

  if (
    !isCheckingSessionActive(session) ||
    session.project !== project ||
    checkedSourceOrigin(session, session.result) !== origin ||
    !origin.isActive()
  )
    throw new TypeError("Native factory typing lost its checked session while querying captures");

  for (const module of modules.values()) {
    const fact = origin.analyses.get(module.filename);
    const source = origin.population.find((entry) => entry.filename === module.filename);

    if (
      session.analyses.get(module.filename) !== module.analysis ||
      !fact ||
      fact.analysis !== module.analysis ||
      (module.emissionAnalysis !== module.analysis &&
        fact.emissionAnalysis !== module.emissionAnalysis) ||
      !source ||
      source.source !== module.source ||
      source.sourceDigest !== module.sourceDigest ||
      module.analysis.authoredSourceDigest !== module.sourceDigest ||
      fact.mapOffset !== module.mapOffset ||
      session.views.get(normalize(module.nativeFilename)) !== module.view ||
      module.view.source !== module.viewSource ||
      module.view.generatedOffset !== module.generatedOffset ||
      analysisFingerprint(module.analysis) !== module.analysisFingerprint ||
      analysisFingerprint(module.emissionAnalysis) !== module.emissionFingerprint
    )
      throw new TypeError(`Native factory typing lost exact module identity: ${module.filename}`);
  }

  nativeFactoryTypeContexts.set(session, Object.freeze({ session, project, origin, modules }));
}

/**
 * @internal Read capture types only while the source, session, and analyses remain identical.
 * @param session Exact checking session that issued the capture type context.
 * @param filename Session analysis key for the module being emitted.
 * @param analysis Exact source analysis retained by the session.
 * @param emissionAnalysis Exact analysis passed to generated source emission.
 * @returns Capture types while all source and owner identities match, or `undefined` otherwise.
 */
export function nativeFactoryTypeContextForEmission(
  session: CheckingSession,
  filename: string,
  analysis: ModuleAnalysis,
  emissionAnalysis: ModuleAnalysis,
): ReadonlyMap<string, NativeFactoryCaptureTyping> | undefined {
  const state = nativeFactoryTypeContexts.get(session);
  const module = state?.modules.get(filename);

  if (!state || !module || state.session !== session) return undefined;

  try {
    const origin = checkedSourceOrigin(session, session.result);
    const fact = origin?.analyses.get(filename);
    const source = origin?.population.find((entry) => entry.filename === filename);

    if (
      !origin ||
      origin !== state.origin ||
      origin.session !== session ||
      origin.project !== state.project ||
      session.project !== state.project ||
      !origin.isActive() ||
      !isCheckingSessionActive(session) ||
      session.analyses.get(filename) !== analysis ||
      analysis !== module.analysis ||
      emissionAnalysis !== module.emissionAnalysis ||
      !fact ||
      fact.analysis !== analysis ||
      (emissionAnalysis !== analysis && fact.emissionAnalysis !== module.emissionAnalysis) ||
      fact.mapOffset !== module.mapOffset ||
      analysis.mapOffset !== module.mapOffset ||
      !source ||
      source.nativeKey !== module.nativeFilename ||
      source.source !== module.source ||
      source.sourceDigest !== module.sourceDigest ||
      analysis.authoredSourceDigest !== module.sourceDigest ||
      session.views.get(normalize(module.nativeFilename)) !== module.view ||
      module.view.source !== module.viewSource ||
      module.view.generatedOffset !== module.generatedOffset ||
      !origin.viewEntries.some(
        ([viewFilename, view]) =>
          normalize(viewFilename) === normalize(module.nativeFilename) && view === module.view,
      ) ||
      analysisFingerprint(analysis) !== module.analysisFingerprint ||
      analysisFingerprint(emissionAnalysis) !== module.emissionFingerprint
    )
      return undefined;

    return module.captures;
  } catch {
    return undefined;
  }
}

/**
 * @internal Report whether an analysis has a hoisted factory with at least one lexical capture.
 * @param analysis Module analysis to inspect.
 * @returns Whether any list or conditional factory captures a checked binding.
 */
export function hasNativeFactoryCaptures(analysis: ModuleAnalysis): boolean {
  return canonicalModuleCaptures(analysis.result.ir).length > 0;
}

async function checkedCaptureJSDocType(
  session: CheckingSession,
  filename: string,
  nativeFilename: string,
  authoredSource: string,
  mapOffset: ModuleAnalysis["mapOffset"],
  view: CheckingView,
  capture: CanonicalCapture,
): Promise<CheckedJSDocTypeResult> {
  if (!mapOffset) return unresolvedJSDocType("analysis has no normalized-to-authored map");

  const { start: normalizedStart, end: normalizedEnd } = capture.bindingSpan;

  if (
    !Number.isSafeInteger(normalizedStart) ||
    !Number.isSafeInteger(normalizedEnd) ||
    normalizedStart < 0 ||
    normalizedEnd <= normalizedStart
  )
    return unresolvedJSDocType("capture has an invalid binding span");

  const authoredStart = mapOffset(normalizedStart);

  if (
    !Number.isSafeInteger(authoredStart) ||
    authoredStart < 0 ||
    authoredStart >= authoredSource.length
  )
    return unresolvedJSDocType("binding start did not map into authored source");

  const checkingStart = view.generatedOffset(authoredStart);

  if (
    !Number.isSafeInteger(checkingStart) ||
    checkingStart < 0 ||
    checkingStart >= view.source.length
  )
    return unresolvedJSDocType("binding start did not map into the exact CheckingView");

  return session.printCheckedJSDocType
    ? session.printCheckedJSDocType({
        filename: nativeFilename,
        start: checkingStart,
        kind: "parameter-binding",
        expectedName: capture.name,
      })
    : unresolvedJSDocType("checking session has no JSDoc type printer");
}

function canonicalModuleCaptures(module: CanonicalModule): readonly CanonicalCapture[] {
  const captures = new Map<string, CanonicalCapture>();
  const visited = new WeakSet<object>();

  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);

      return;
    }

    if (typeof value !== "object" || value === null || visited.has(value)) return;

    visited.add(value);

    const candidate = value as { readonly captures?: unknown };

    if (Array.isArray(candidate.captures))
      for (const item of candidate.captures) {
        if (
          typeof item === "object" &&
          item !== null &&
          typeof (item as CanonicalCapture).bindingId === "string" &&
          typeof (item as CanonicalCapture).name === "string" &&
          typeof (item as CanonicalCapture).bindingSpan === "object"
        ) {
          const capture = item as CanonicalCapture;
          const existing = captures.get(capture.bindingId);

          if (
            existing &&
            (existing.name !== capture.name ||
              existing.bindingSpan.start !== capture.bindingSpan.start ||
              existing.bindingSpan.end !== capture.bindingSpan.end)
          )
            throw new TypeError(`Canonical capture identity changed origin: ${capture.bindingId}`);

          captures.set(capture.bindingId, capture);
        }
      }

    for (const child of Object.values(value)) visit(child);
  };

  visit(module);

  return Object.freeze([...captures.values()]);
}

function sameJSDocTemplates(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((template, index) => template === right[index]);
}

function unresolvedJSDocType(reason: string): CheckedJSDocTypeResult {
  return Object.freeze({ kind: "unresolved" as const, reason });
}

/**
 * @internal Return private native-context rows for an exact checked analysis or its issued projection.
 * @param sourceAnalysis Original checked analysis that owns the live-session query.
 * @param emissionAnalysis Exact original checked analysis or its immutable emission projection.
 * @param authoredSource Original authored bytes from the same checked analysis.
 * @returns Identity-bound native-context rows, or undefined after any source or owner change.
 */
export function checkedNativeMarkupContextForEmission(
  sourceAnalysis: ModuleAnalysis,
  emissionAnalysis: ModuleAnalysis,
  authoredSource: string,
): CheckedNativeMarkupContext | undefined {
  try {
    const capture = nativeMarkupContextsByAnalysis.get(sourceAnalysis);
    const checked = checkedAnalysisOrigin(sourceAnalysis);
    const fact = checked?.fact;
    const origin = checked?.origin;
    const sourceDigest = nativeMarkupSourceDigest(authoredSource);

    if (
      !capture ||
      !fact ||
      !origin ||
      capture.sourceAnalysis !== sourceAnalysis ||
      (emissionAnalysis !== sourceAnalysis && emissionAnalysis !== capture.emissionAnalysis) ||
      capture.origin !== origin ||
      capture.session !== origin.session ||
      capture.project !== origin.project ||
      capture.session.project !== capture.project ||
      capture.session.analyses.get(capture.filename) !== sourceAnalysis ||
      fact.analysis !== sourceAnalysis ||
      fact.emissionAnalysis !== capture.emissionAnalysis ||
      fact.sourceDigest !== sourceDigest ||
      capture.sourceDigest !== sourceDigest ||
      fact.fingerprint !== capture.analysisFingerprint ||
      analysisFingerprint(sourceAnalysis) !== capture.analysisFingerprint ||
      analysisFingerprint(emissionAnalysis) !==
        (emissionAnalysis === sourceAnalysis
          ? capture.analysisFingerprint
          : capture.emissionFingerprint) ||
      analysisFingerprint(capture.emissionAnalysis) !== capture.emissionFingerprint ||
      fact.mapOffset !== capture.mapOffset ||
      sourceAnalysis.mapOffset !== capture.mapOffset ||
      emissionAnalysis.mapOffset !== capture.mapOffset ||
      !origin.isActive() ||
      !origin.population.some(
        (entry) => entry.filename === capture.filename && entry.sourceDigest === sourceDigest,
      ) ||
      origin.analyses.get(capture.filename)?.analysis !== sourceAnalysis ||
      !origin.viewEntries.some(
        ([filename, view]) =>
          normalize(filename) === normalize(capture.nativeFilename) && view === capture.view,
      ) ||
      capture.viewCapture !== checkingViewNativeMarkupCapture(capture.view) ||
      capture.view.source !== capture.viewCapture.source ||
      nativeMarkupRowsFingerprint(capture.rows) !== capture.rowsFingerprint
    )
      return undefined;

    return capture;
  } catch {
    return undefined;
  }
}

async function retainNativeMarkupContextForSession(
  session: CheckingSession,
  filename: string,
  nativeFilename: string,
  authoredSource: string,
  view: CheckingView,
  analysis: ModuleAnalysis,
  helperFilename: string,
  helperSource: string,
  captureProps: ReturnType<typeof createStructuralTypeCapture>,
): Promise<void> {
  try {
    if (nativeMarkupContextsByAnalysis.has(analysis)) return;

    const checked = checkedAnalysisOrigin(analysis);
    const origin = checked?.origin;
    const fact = checked?.fact;
    const sourceDigest = nativeMarkupSourceDigest(authoredSource);
    const viewCapture = checkingViewNativeMarkupCapture(view);

    if (
      !origin ||
      !fact ||
      !viewCapture ||
      viewCapture.source !== view.source ||
      checkedSourceOrigin(session, session.result) !== origin ||
      session.project !== origin.project ||
      session.analyses.get(filename) !== analysis ||
      fact.analysis !== analysis ||
      fact.sourceDigest !== sourceDigest ||
      analysis.authoredSourceDigest !== sourceDigest ||
      !origin.isActive() ||
      !origin.population.some(
        (entry) =>
          entry.filename === filename &&
          entry.source === authoredSource &&
          entry.sourceDigest === sourceDigest,
      ) ||
      !origin.viewEntries.some(
        ([path, currentView]) =>
          normalize(path) === normalize(nativeFilename) && currentView === view,
      )
    )
      return;

    const rows = await captureNativeMarkupContextRows(
      session.project,
      nativeFilename,
      authoredSource,
      viewCapture,
      helperFilename,
      helperSource,
      origin.isActive,
      captureProps,
    );
    const current = checkedAnalysisOrigin(analysis);

    if (
      !current ||
      current.origin !== origin ||
      current.fact !== fact ||
      checkedSourceOrigin(session, session.result) !== origin ||
      session.project !== origin.project ||
      session.analyses.get(filename) !== analysis ||
      checkingViewNativeMarkupCapture(view) !== viewCapture ||
      view.source !== viewCapture.source ||
      !origin.isActive()
    )
      return;

    const emissionFingerprint = analysisFingerprint(fact.emissionAnalysis);
    const rowsFingerprint = nativeMarkupRowsFingerprint(rows);

    if (!emissionFingerprint || !rowsFingerprint || nativeMarkupContextsByAnalysis.has(analysis))
      return;

    nativeMarkupContextsByAnalysis.set(
      analysis,
      Object.freeze({
        session,
        project: origin.project,
        origin,
        filename,
        nativeFilename,
        sourceAnalysis: analysis,
        emissionAnalysis: fact.emissionAnalysis,
        sourceDigest,
        view,
        viewCapture,
        mapOffset: fact.mapOffset,
        analysisFingerprint: fact.fingerprint,
        emissionFingerprint,
        rows,
        rowsFingerprint,
      }),
    );
  } catch {
    return;
  }
}

/**
 * @internal Reauthenticate a native-context object through the private one-shot issuer.
 * @param context The exact context previously retained for its checked source analysis.
 * @returns Whether the supplied object is still the issuer's current, source-bound context.
 */
export function isCurrentCheckedNativeMarkupContext(context: CheckedNativeMarkupContext): boolean {
  try {
    if (nativeMarkupContextsByAnalysis.get(context.sourceAnalysis) !== context) return false;

    const population = context.origin.population.filter(
      (entry) => entry.filename === context.filename && entry.sourceDigest === context.sourceDigest,
    );

    return (
      population.length === 1 &&
      checkedNativeMarkupContextForEmission(
        context.sourceAnalysis,
        context.emissionAnalysis,
        population[0]!.source,
      ) === context
    );
  } catch {
    return false;
  }
}

/**
 * @internal Revalidate a privately issued context snapshot after its native session closes.
 * @param context The exact retained context object captured before session disposal.
 * @returns Whether its source, analyses, view anchors, and queried rows still match that issue.
 */
export function isRetainedCheckedNativeMarkupContext(context: CheckedNativeMarkupContext): boolean {
  try {
    if (nativeMarkupContextsByAnalysis.get(context.sourceAnalysis) !== context) return false;

    const population = context.origin.population.filter(
      (entry) => entry.filename === context.filename && entry.sourceDigest === context.sourceDigest,
    );
    const fact = context.origin.analyses.get(context.filename);

    return (
      population.length === 1 &&
      nativeMarkupSourceDigest(population[0]!.source) === context.sourceDigest &&
      context.session === context.origin.session &&
      context.project === context.origin.project &&
      context.session.project === context.project &&
      context.session.analyses.get(context.filename) === context.sourceAnalysis &&
      fact?.analysis === context.sourceAnalysis &&
      fact.emissionAnalysis === context.emissionAnalysis &&
      fact.sourceDigest === context.sourceDigest &&
      fact.fingerprint === context.analysisFingerprint &&
      fact.mapOffset === context.mapOffset &&
      analysisFingerprint(context.sourceAnalysis) === context.analysisFingerprint &&
      analysisFingerprint(context.emissionAnalysis) === context.emissionFingerprint &&
      context.sourceAnalysis.mapOffset === context.mapOffset &&
      context.emissionAnalysis.mapOffset === context.mapOffset &&
      context.viewCapture === checkingViewNativeMarkupCapture(context.view) &&
      context.view.source === context.viewCapture.source &&
      nativeMarkupRowsFingerprint(context.rows) === context.rowsFingerprint
    );
  } catch {
    return false;
  }
}

function nativeMarkupSourceDigest(source: string): string {
  return "sha256-" + createHash("sha256").update(source).digest("hex");
}

function nativeMarkupRowsFingerprint(
  rows: readonly CheckedNativeMarkupContextRow[],
): string | undefined {
  try {
    const encoded = JSON.stringify(rows);

    return encoded === undefined ? undefined : createHash("sha256").update(encoded).digest("hex");
  } catch {
    return undefined;
  }
}

async function captureNativeMarkupContextRows(
  project: Project,
  nativeFilename: string,
  authoredSource: string,
  viewCapture: CheckingViewNativeMarkupCapture,
  helperFilename: string,
  helperSource: string,
  active: () => boolean,
  captureProps: ReturnType<typeof createStructuralTypeCapture>,
): Promise<readonly CheckedNativeMarkupContextRow[]> {
  const unproved = (reason: TypeEvidenceFailure): readonly CheckedNativeMarkupContextRow[] =>
    Object.freeze(
      viewCapture.projections.map((projection) =>
        Object.freeze({
          projection,
          propsType: Object.freeze({ kind: "unproved" as const, reason }),
        }),
      ),
    );

  try {
    if (!viewCapture.complete) return unproved("incomplete-capture");

    const sourceFile = await project.program.getSourceFile(nativeFilename);
    const helperSourceFile = await project.program.getSourceFile(helperFilename);

    if (
      !sourceFile ||
      !helperSourceFile ||
      normalize(sourceFile.fileName) !== normalize(nativeFilename) ||
      sourceFile.text !== viewCapture.source ||
      normalize(helperSourceFile.fileName) !== normalize(helperFilename) ||
      helperSourceFile.text !== helperSource
    )
      return unproved("incomplete-capture");

    const helperDeclarations: NativeMarkupFunctionDeclaration[] = [];
    walkNativeMarkupNodes(helperSourceFile, (node) => {
      if (
        node.kind === SyntaxKind.FunctionDeclaration &&
        (node as NativeMarkupFunctionDeclaration).name?.getText(helperSourceFile) ===
          "__hesperia_element"
      )
        helperDeclarations.push(node as NativeMarkupFunctionDeclaration);
    });
    const helperDeclaration = helperDeclarations[0];

    if (
      helperDeclarations.length !== 1 ||
      !helperDeclaration ||
      helperDeclaration.getSourceFile() !== helperSourceFile ||
      helperDeclaration.parameters?.length !== 4 ||
      helperDeclaration.typeParameters?.length !== 2
    )
      return unproved("unsupported-anchor");

    const propsParameter = helperDeclaration.parameters[2];

    if (!propsParameter || propsParameter.getSourceFile() !== helperSourceFile)
      return unproved("unsupported-anchor");

    const helper = Object.freeze({
      filename: normalize(helperSourceFile.fileName),
      sourceDigest: nativeMarkupSourceDigest(helperSourceFile.text),
      declarationSpan: Object.freeze({
        start: helperDeclaration.getStart(helperSourceFile),
        end: helperDeclaration.getEnd(),
      }),
      propsParameterSpan: Object.freeze({
        start: propsParameter.getStart(helperSourceFile),
        end: propsParameter.getEnd(),
      }),
    });

    type MarkupCallMatch = {
      projections: number;
      matches: number;
      call?: NativeMarkupCallExpression;
    };

    const callsByStart = new Map<number, Map<number, MarkupCallMatch>>();

    for (const projection of viewCapture.projections) {
      const { start, end } = projection.generatedCallSpan;
      let ends = callsByStart.get(start);

      if (!ends) {
        ends = new Map();
        callsByStart.set(start, ends);
      }

      const entry = ends.get(end);

      if (entry) entry.projections++;
      else ends.set(end, { projections: 1, matches: 0 });
    }

    if (callsByStart.size) {
      walkNativeMarkupNodes(sourceFile, (node) => {
        if (node.kind !== SyntaxKind.CallExpression) return;

        const call = node as NativeMarkupCallExpression;
        const ends = callsByStart.get(call.getStart(sourceFile));

        if (!ends) return;

        const entry = ends.get(call.getEnd());

        if (!entry) return;

        entry.matches++;
        entry.call = call;
      });
    }

    const rows: CheckedNativeMarkupContextRow[] = [];
    // Only a complete root walk starts with the same path, bindings and budget.
    // Keep its result local to this file and still verify each call and props node.
    const rootTypes = new WeakMap<NativeType, CheckedTypeEvidence>();
    const { checker, program } = project;
    const current = () => active() && project.program === program && project.checker === checker;

    for (const projection of viewCapture.projections) {
      const { start, end } = projection.generatedCallSpan;
      const entry = callsByStart.get(start)?.get(end);

      if (
        !entry?.call ||
        entry.projections !== 1 ||
        entry.matches !== 1 ||
        !nativeMarkupProjectionMatchesSource(authoredSource, projection) ||
        !projection.complete ||
        projection.namespace === "terminal"
      ) {
        rows.push(
          Object.freeze({
            projection,
            propsType: Object.freeze({
              kind: "unproved",
              reason: "unsupported-anchor",
            }),
          }),
        );
        continue;
      }

      const call = entry.call;
      const typeArguments = call.typeArguments ?? [];
      const arguments_ = call.arguments ?? [];
      const propsNode = arguments_[2];
      const validCallShape =
        call.expression?.getText(sourceFile) === "__hesperia_element" &&
        typeArguments.length === 2 &&
        typeArguments[0]?.getText(sourceFile) === JSON.stringify(projection.tag) &&
        typeArguments[1]?.getText(sourceFile) === JSON.stringify(projection.namespace) &&
        arguments_.length === 4 &&
        arguments_[0]?.getText(sourceFile) === JSON.stringify(projection.tag) &&
        arguments_[1]?.getText(sourceFile) === JSON.stringify(projection.namespace) &&
        propsNode?.kind === SyntaxKind.ObjectLiteralExpression &&
        propsNode.getStart(sourceFile) === projection.generatedPropsSpan.start &&
        propsNode.getEnd() === projection.generatedPropsSpan.end;

      if (
        !validCallShape ||
        !propsNode ||
        !(await nativeMarkupCallHasExactHelper(project, call, helperDeclaration)) ||
        !nativeMarkupPropertiesMatch(sourceFile, propsNode, projection)
      ) {
        rows.push(
          Object.freeze({
            projection,
            propsType: Object.freeze({ kind: "unproved", reason: "unsupported-anchor" }),
          }),
        );
        continue;
      }

      try {
        const contextualType = await checker.getContextualType(propsNode as Expression);

        if (!current()) return unproved("checker-error");

        const propsType: CheckedTypeEvidence = contextualType
          ? (rootTypes.get(contextualType) ?? (await captureProps(contextualType)))
          : Object.freeze({ kind: "unproved", reason: "incomplete-capture" });

        if (!current()) return unproved("checker-error");

        const confirmed = await checker.getContextualType(propsNode as Expression);

        if (!current() || confirmed !== contextualType) return unproved("checker-error");

        // A free type parameter is intrinsic to the root. Never retain a checker failure.
        if (
          contextualType &&
          (propsType.kind === "structural" || propsType.reason === "free-instantiation")
        )
          rootTypes.set(contextualType, propsType);

        rows.push(
          Object.freeze({
            projection,
            ...(contextualType
              ? { contextualQuery: Object.freeze({ projectionIndex: rows.length, helper }) }
              : {}),
            propsType,
          }),
        );
      } catch {
        rows.push(
          Object.freeze({
            projection,
            propsType: Object.freeze({ kind: "unproved", reason: "checker-error" }),
          }),
        );
      }
    }

    return Object.freeze(rows);
  } catch {
    return unproved("checker-error");
  }
}

function walkNativeMarkupNodes(node: Node, visit: (node: Node) => void): void {
  visit(node);
  node.forEachChild((child) => walkNativeMarkupNodes(child, visit));
}

function nativeMarkupProjectionMatchesSource(
  source: string,
  projection: NativeMarkupProjection,
): boolean {
  const element = projection.authoredElementSpan;
  const tag = projection.authoredTagSpan;
  const validSpan = (span: { readonly start: number; readonly end: number }): boolean =>
    Number.isSafeInteger(span.start) &&
    Number.isSafeInteger(span.end) &&
    span.start >= 0 &&
    span.end > span.start &&
    span.end <= source.length;

  if (
    !validSpan(element) ||
    !validSpan(tag) ||
    tag.start < element.start ||
    tag.end > element.end ||
    source.slice(tag.start, tag.end) !== projection.tag
  )
    return false;

  let previousAttributeEnd = element.start;

  for (const property of projection.properties) {
    if (
      !validSpan(property.authoredSpan) ||
      property.authoredSpan.start < element.start ||
      property.authoredSpan.end > element.end ||
      property.authoredSpan.start < previousAttributeEnd
    )
      return false;

    previousAttributeEnd = property.authoredSpan.end;

    if (property.kind === "spread") {
      if (
        property.name !== undefined ||
        property.authoredNameSpan !== undefined ||
        property.canonicalName !== undefined ||
        property.canonicalKind !== undefined
      )
        return false;

      continue;
    }

    const nameSpan = property.authoredNameSpan;
    const name = property.name;
    const event = name?.startsWith("on:") === true;
    const canonicalName = event ? name!.slice(3) : name;
    const canonicalKind = name === "key" ? "ignored-key" : event ? "event" : "attribute";

    if (
      !nameSpan ||
      !validSpan(nameSpan) ||
      nameSpan.start < property.authoredSpan.start ||
      nameSpan.end > property.authoredSpan.end ||
      source.slice(nameSpan.start, nameSpan.end) !== name ||
      property.canonicalName !== canonicalName ||
      property.canonicalKind !== canonicalKind ||
      (property.authoredValueSpan !== undefined &&
        (!validSpan(property.authoredValueSpan) ||
          property.authoredValueSpan.start < property.authoredSpan.start ||
          property.authoredValueSpan.end > property.authoredSpan.end))
    )
      return false;
  }

  return true;
}

async function nativeMarkupCallHasExactHelper(
  project: Project,
  call: NativeMarkupCallExpression,
  helperDeclaration: NativeMarkupFunctionDeclaration,
): Promise<boolean> {
  try {
    const callee = call.expression;
    if (!callee || callee.getText(call.getSourceFile()) !== "__hesperia_element") return false;

    const symbol = await project.checker.getSymbolAtLocation(callee);
    const signature = await project.checker.getResolvedSignature(call);

    if (
      !symbol ||
      symbol.name !== "__hesperia_element" ||
      symbol.declarations.length !== 1 ||
      !signature?.declaration
    )
      return false;

    const [symbolDeclaration] = await Promise.all(
      symbol.declarations.map((declaration) => declaration.resolve(project)),
    );
    const signatureDeclaration = await signature.declaration.resolve(project);

    return (
      symbolDeclaration === helperDeclaration &&
      signatureDeclaration === helperDeclaration &&
      helperDeclaration.getSourceFile() === signatureDeclaration.getSourceFile()
    );
  } catch {
    return false;
  }
}

function nativeMarkupPropertiesMatch(
  sourceFile: SourceFile,
  propsNode: Node,
  projection: NativeMarkupProjection,
): boolean {
  if (propsNode.kind !== SyntaxKind.ObjectLiteralExpression) return false;

  const properties = (propsNode as NativeMarkupObjectLiteral).properties ?? [];

  if (properties.length !== projection.properties.length) return false;

  return projection.properties.every((projectionProperty, index) => {
    const property = properties[index];

    if (
      !property ||
      property.getStart(sourceFile) !== projectionProperty.generatedSpan.start ||
      property.getEnd() !== projectionProperty.generatedSpan.end
    )
      return false;

    if (projectionProperty.kind === "spread") return property.kind === SyntaxKind.SpreadAssignment;

    return (
      property.kind === SyntaxKind.PropertyAssignment &&
      (property as NativeMarkupPropertyAssignment).name?.getText(sourceFile) ===
        JSON.stringify(projectionProperty.name)
    );
  });
}

/** @internal The target-specific checker whose actual bindings are observed. */
export type BindingTarget = "browser" | "native";

/** @internal Inputs for a read-only comparison of two actual live checker projects. */
export interface NativeModuleBindingReadInput {
  /** Active browser checker session whose roots define relevant browser reachability. */
  readonly browserSession: CheckingSession;
  /** Active target-conditioned checker session used for native emission. */
  readonly nativeSession: CheckingSession;
  /** Original root source selectors supplied to both checking projects. */
  readonly browserRoots: readonly VirtualModule[];
}

/** @internal Partial checker observations; this endpoint has no positive proof result. */
export interface NativeModuleBindingReadResult {
  /** Always unproved; partial observations never certify compatibility or graph closure. */
  readonly kind: "unproved";
  /** Actual browser observations and its full retained input witness, including existing gaps. */
  readonly browser: TargetBindingCapture;
  /** Actual native observations and its full retained input witness, including existing gaps. */
  readonly native: TargetBindingCapture;
  /** Actionable failures and cross-target mismatches retained by the read. */
  readonly issues: readonly BindingReadIssue[];
}

/** @internal Facts read from one exact checker session and its retained resolver. */
export interface TargetBindingCapture {
  /** Target represented by this captured Project. */
  readonly target: BindingTarget;
  /** Stable identifiers from this live Project snapshot, when available. */
  readonly session: {
    /** Native Project identifier from the captured typing environment. */
    readonly projectId?: string;
    /** TypeScript snapshot identifier from the captured typing environment. */
    readonly snapshotId?: number;
  };
  /** Complete immutable input environment and a fresh host snapshot, when still owned. */
  readonly liveTyping: LiveTypingCapture;
  /** Root selectors joined to checking roots or authentic checked source owners. */
  readonly roots: readonly BindingRootObservation[];
  /** Import, export, and type-query nodes observed in actual Program source files. */
  readonly requests: readonly ModuleBindingObservation[];
  /** Identity-free compiler analysis projections for relevant owned sources. */
  readonly analyses: readonly BindingAnalysisObservation[];
  /** Resolver-owned package anchors observed outside the selected root graph. */
  readonly generatedAliasAnchors: readonly BindingGeneratedAliasAnchorObservation[];
  /** Same-session Runtime package, re-export, bridge-site, and declaration join when complete. */
  readonly nativeOwnerAssociation?: NativeOwnerBindingAssociationObservation;
  /** Resolver-owned source data and previously captured path identities, when present. */
  readonly resolver?: CapturedResolverObservation;
}

/** @internal One declaration handle resolved by the actual session Project. */
export interface NativeOwnerDeclarationObservation {
  readonly role: "public-export" | "resolved-target";
  readonly filename: string;
  readonly sourceDigest: string;
  readonly packageJsonDirectory: string;
  readonly syntaxKind: number;
  readonly start: number;
  readonly end: number;
  readonly textDigest: string;
}

/**
 * @internal Runtime owner association independently derived from one live checker session.
 * The bridge edge is deliberately kept separate from the Runtime package selection.
 */
export interface NativeOwnerBindingAssociationObservation {
  readonly session: { readonly projectId?: string; readonly snapshotId?: number };
  readonly runtimePackage: {
    readonly requestSpecifier: string;
    readonly packageName?: string;
    readonly packageSubpath: string;
    readonly packageManifest: string;
    readonly packageManifestDigest: string;
    readonly runtimeSource: { readonly filename: string; readonly digest: string };
    readonly typesSource: { readonly filename: string; readonly digest: string };
  };
  readonly runtimeReexport: {
    readonly publicTypeSpecifier: string;
    readonly runtimeSourceSpecifier: string;
    readonly runtimeSourceSite: {
      readonly start: number;
      readonly end: number;
      readonly textDigest: string;
    };
    readonly edge: ModuleResolutionEdge;
  };
  readonly bridge: {
    readonly issuer: { readonly filename: string; readonly sourceDigest: string };
    readonly request: {
      readonly specifier: string;
      readonly checkedSpan: { readonly start: number; readonly end: number };
      readonly textDigest: string;
      readonly importedName: "createNativeModuleEntryBridge";
    };
    readonly edge: ModuleResolutionEdge;
    readonly selectedOwner: { readonly filename: string; readonly digest: string };
  };
  readonly declarations: {
    readonly runtimePublic: readonly NativeOwnerDeclarationObservation[];
    readonly runtimeTarget: readonly NativeOwnerDeclarationObservation[];
    readonly creatorPublic: readonly NativeOwnerDeclarationObservation[];
    readonly creatorTarget: readonly NativeOwnerDeclarationObservation[];
  };
}

const browserModuleBindingsCaptureBrand: unique symbol = Symbol(
  "browser module bindings capture",
) as typeof browserModuleBindingsCaptureBrand;

/** @internal Opaque handle issued only after the exact live browser binding population is complete. */
export interface BrowserModuleBindingsCapture {
  readonly [browserModuleBindingsCaptureBrand]: true;
}

/** @internal Inputs for the same-session browser binding capture. */
export interface BrowserModuleBindingsCaptureInput {
  readonly managedRouteTable?: object;
  /** Exact active browser checking session retained by Tooling. */
  readonly session: CheckingSession;
}

/** @internal One source identity and module classification from the actual checking Program. */
export interface BrowserModuleProgramSourceObservation {
  readonly isDeclarationFile: boolean;
  /** Actual Program SourceFile path. */
  readonly filename: string;
  /** SHA-256 digest of the exact source bytes consumed by the Program. */
  readonly sourceDigest: string;
  /** Whether TypeScript classified this as a default library source. */
  readonly isDefaultLibrary: boolean;
  /** Whether TypeScript classified this as an external library source. */
  readonly isFromExternalLibrary: boolean;
  /** Actual package type associated with this Program source. */
  readonly packageJsonType: string;
  /** Actual package directory associated with this Program source. */
  readonly packageJsonDirectory: string;
  /** Actual TypeScript implied module format for this Program source. */
  readonly impliedNodeFormat: number;
}

/** @internal Exact same-session resolver association and its closed external-object join. */
export interface BrowserModuleResolverAssociationObservation {
  /** The resolver is the object registered for this exact checking session. */
  readonly kind: "session-registered";
  /** Whether the resolver was created by this checker or supplied through checking options. */
  readonly origin: "checker-created" | "checking-options";
  /** External ownership gap closed by exact identity and complete before/after snapshots. */
  readonly externalOwnershipClosure?: "same-session-object-and-complete-population";
  /** Effective conditions read from the live resolver throughout this capture. */
  readonly effectiveConditions: readonly string[];
}

/** Binding-only capture gaps preserved because this producer does not observe process images or query capsules. */
export type BrowserModuleOutOfScopeTypingGap =
  | "native-child-image-unobserved"
  | "query-capsules-not-sealed";

/** Independently checked predicates required for this producer's binding-only claim. */
export interface BrowserModuleBindingsCompleteness {
  readonly scope: "browser-module-bindings";
  readonly session: "same-session-current";
  readonly typingInputs: "same-owner-current";
  readonly sdkExecutableInputs: "initial-final-match";
  readonly host: "current-without-delegation-or-late-observation";
  readonly program: "complete-source-inventory";
  readonly roots: "complete-owned-population";
  readonly requestsAndDeclarations: "complete-binding-population";
  readonly executableModules: "complete-package-closure";
  readonly resolver: "complete-same-session-population";
  readonly queryCapsules: "not-captured";
  readonly routeRoles: "not-captured";
  readonly styleRoles: "not-captured";
}

/** @internal Complete binding evidence read from one original browser checker Project. */
export interface BrowserModuleBindingsEvidence extends Omit<
  TargetBindingCapture,
  "target" | "resolver"
> {
  /** The observed checker target. */
  readonly target: "browser";
  /** This evidence proves the module-binding population only, not the full typing environment. */
  readonly proofScope: "browser-module-bindings";
  /** Positive binding claim predicates; query, route, and style roles remain explicitly unclaimed. */
  readonly bindingCompleteness: BrowserModuleBindingsCompleteness;
  /** Diagnostic projection only; it never gates issuance or changes the raw liveTyping gaps. */
  readonly preservedOutOfScopeTypingGaps: readonly BrowserModuleOutOfScopeTypingGap[];
  /** Full actual source identity and module classification inventory from the Program. */
  readonly programPopulation: readonly BrowserModuleProgramSourceObservation[];
  readonly executableModules: readonly BrowserExecutableModule[];
  /** Authenticated association between this session and its complete resolver snapshot. */
  readonly resolverAssociation: BrowserModuleResolverAssociationObservation;
  /** Complete resolver population is required for a complete capture. */
  readonly resolver: CapturedResolverObservation;
}

/** @internal Capture result; a positive result contains only an opaque private issuer handle. */
export type BrowserModuleBindingsCaptureResult =
  | { readonly kind: "complete"; readonly capture: BrowserModuleBindingsCapture }
  | { readonly kind: "unproved"; readonly issues: readonly BindingReadIssue[] };

/** @internal Reader result; complete evidence is exposed only through the matching issued handle. */
export type BrowserModuleBindingsReadResult =
  | { readonly kind: "complete"; readonly evidence: BrowserModuleBindingsEvidence }
  | { readonly kind: "unproved"; readonly issues: readonly BindingReadIssue[] };

/** @internal Unmodified typing input capture and the current host observation state. */
export interface LiveTypingCapture {
  /** Original immutable environment, including every existing incomplete/unproved gap. */
  readonly environment?: TypingInputEnvironment;
  /** Fresh observations read from the same session-owned recorder. */
  readonly currentHost?: {
    /** Ordered host operations observed by the recorder. */
    readonly observations: readonly TypingHostObservation[];
    /** Whether TypeScript delegated a host operation to the native filesystem. */
    readonly delegated: boolean;
    /** Whether a host operation occurred after input capture was closed. */
    readonly lateObservation: boolean;
  };
  /** Existing environment gaps plus failures to retain the live witness. */
  readonly gaps: readonly string[];
}

/** @internal Root selector ownership and its actual Project source bytes. */
export interface BindingRootObservation {
  /** Source selector filename supplied by the real Tooling caller. */
  readonly filename: string;
  /** Digest of the original selector source. */
  readonly sourceDigest: string;
  /** Unique authentic ownership classification in this target. */
  readonly owner:
    | "checking-root"
    | "checked-module"
    | "additional-file"
    | "compiler-generated"
    | "unowned"
    | "ambiguous";
  /** Actual Program SourceFile path when it was available. */
  readonly programFilename?: string;
  /** Digest of the source text consumed by the Program when independently captured. */
  readonly programSourceDigest?: string;
}

/** @internal Request forms retained separately so type-only edges are not treated as runtime. */
export type BindingRequestKind =
  | "import"
  | "export"
  | "import-type"
  | "dynamic-import-literal"
  | "dynamic-import-nonliteral"
  | "require-literal"
  | "unsupported";

/** @internal AST request, exact resolver outcome, and same-Project declaration handles. */
export interface ModuleBindingObservation {
  readonly managedRoute?: ManagedRouteBinding;
  /** Actual importer source file and its Program-consumed source digest. */
  readonly importer: {
    /** Program SourceFile path. */
    readonly filename: string;
    /** Digest joined to the authenticated Program source inventory. */
    readonly sourceDigest: string;
  };
  /** Actual module-specifier syntax and source coordinates. */
  readonly request: {
    /** Actual syntax category, including nonliteral and unsupported forms. */
    readonly kind: BindingRequestKind;
    /** Whether the whole request is type-only according to its actual AST syntax. */
    readonly typeOnly: boolean;
    /** Exact literal module text, or undefined for a nonliteral/unsupported request. */
    readonly specifier?: string;
    /** Checked-source coordinates of the actual specifier/request node. */
    readonly checkedSpan: { readonly start: number; readonly end: number };
    /** Authored coordinates only when separately verified; this reader currently omits them. */
    readonly authoredSpan?: { readonly start: number; readonly end: number };
    /** Digest of the exact text returned by the actual AST node. */
    readonly textDigest: string;
    /** Imported/exported names and their actual per-binding type-only flags. */
    readonly bindings: readonly {
      /** Imported or re-exported source name when present. */
      readonly importedName?: string;
      /** Local or exported name when present. */
      readonly localName?: string;
      /** Whether this individual binding is type-only in the AST. */
      readonly typeOnly: boolean;
    }[];
  };
  /** Exact discriminated V2 edge copied from this session's captured resolver. */
  readonly edge?: ModuleResolutionEdge;
  /** Exact resolver source joined to a successful runtime edge. */
  readonly selectedSource?: { readonly filename: string; readonly digest: string };
  /** Resolved declaration nodes authenticated against this target's Program inputs. */
  readonly declarations: readonly {
    /** Actual declaration SourceFile path. */
    readonly filename: string;
    /** Digest of the source bytes consumed by this Project. */
    readonly sourceDigest: string;
    /** Actual declaration AST SyntaxKind. */
    readonly syntaxKind: number;
    /** Actual declaration start offset. */
    readonly start: number;
    /** Actual declaration end offset. */
    readonly end: number;
    /** Digest of the exact declaration node text. */
    readonly textDigest: string;
  }[];
  /** Actual same-Project `nativePromiseBrand` members named by this request. */
  readonly exportedMembers: readonly BindingExportedMemberObservation[];
  /** Independently captured package origin for an exact request or generated-alias edge. */
  readonly generatedAliasOrigin?: CapturedGeneratedAliasOrigin;
  /** Whether the origin is joined through its package request or a generated-alias edge. */
  readonly generatedAliasRelation?: "package-request" | "generated-alias";
}

/** @internal An anchor import observed from the authentic non-root issuer Program source. */
export interface BindingGeneratedAliasAnchorObservation {
  /** Resolver-owned package origin retained separately from AST roots and graph requests. */
  readonly origin: CapturedGeneratedAliasOrigin;
  /** Whether issuer ownership and a matching actual value import were both observed. */
  readonly state: "observed" | "unavailable";
  /** Authentic source owner used to locate the issuer in this Project. */
  readonly issuerOwner:
    | "checked-module"
    | "checking-root"
    | "additional-file"
    | "compiler-generated"
    | "unowned"
    | "ambiguous"
    | "unavailable";
  /** Actual Program source identity and digest, when its owner and bytes were verified. */
  readonly programSource?: {
    /** Actual SourceFile path from this Project. */
    readonly filename: string;
    /** Digest of the full text consumed by this Project. */
    readonly sourceDigest: string;
  };
  /** Actual import declarations matching the origin request or generated alias. */
  readonly requests: readonly {
    /** Which spelling was observed in the actual issuer Program source. */
    readonly relation: "package-request" | "generated-alias";
    /** Actual literal static-import syntax. */
    readonly kind: "import";
    /** Exact Program import spelling. */
    readonly specifier: string;
    /** Whether this AST request declares a type-only import clause. */
    readonly typeOnly: boolean;
    /** Whether this import loads at runtime, including a side-effect-only import. */
    readonly valueImport: boolean;
    /** Actual per-binding names and type-only flags from this AST declaration. */
    readonly bindings: readonly {
      /** Imported spelling when present. */
      readonly importedName?: string;
      /** Local spelling when present. */
      readonly localName?: string;
      /** Whether the AST binding is type-only. */
      readonly typeOnly: boolean;
    }[];
    /** Checked-source coordinates of the import literal. */
    readonly checkedSpan: { readonly start: number; readonly end: number };
    /** Digest of the exact import literal text. */
    readonly textDigest: string;
    /** Matching edge from the same captured resolver, when uniquely present. */
    readonly edge?: NonNullable<ModuleBindingObservation["edge"]>;
  }[];
}

/** @internal Primitive categories observed from the actual TypeScript `Type.flags`. */
export type BindingMemberPrimitiveKind =
  | "any"
  | "boolean"
  | "boolean-literal"
  | "null"
  | "number"
  | "number-literal"
  | "string"
  | "string-literal"
  | "undefined"
  | "unknown"
  | "void"
  | "never"
  | "other"
  | "error";

/** @internal Plain observation of a declaration handle resolved by its producing Project. */
export interface BindingMemberDeclarationObservation {
  /** Whether this is the exported member declaration or its callable signature declaration. */
  readonly role: "member" | "call-signature";
  /** Actual Program SourceFile path returned by the resolved AST node. */
  readonly filename: string;
  /** Existing canonical path identity from this session's resolver, when already captured. */
  readonly canonicalFilename?: string;
  /** Digest of the complete Program-consumed SourceFile text, when independently authenticated. */
  readonly sourceDigest?: string;
  /** Actual declaration or signature SyntaxKind. */
  readonly syntaxKind: number;
  /** Actual declaration start offset in the SourceFile. */
  readonly start: number;
  /** Actual exclusive declaration end offset in the SourceFile. */
  readonly end: number;
  /** Digest of the exact AST node text; this is not the full SourceFile digest. */
  readonly textDigest: string;
}

/** @internal Actual parameter facts from one callable member signature. */
export interface BindingMemberParameterObservation {
  /** Whether the actual parameter is optional or has an initializer. */
  readonly optional?: boolean;
  /** Whether the actual parameter has a rest marker. */
  readonly rest?: boolean;
  /** TypeScript TypeFlags and structural primitive category for this parameter type. */
  readonly typeFlags?: number;
  /** Primitive category read from the actual checker Type. */
  readonly typeKind?: BindingMemberPrimitiveKind;
}

/** @internal Actual type facts from one callable member signature. */
export interface BindingMemberCallSignatureObservation {
  /** Number of type parameters returned by the actual signature. */
  readonly typeParameterCount?: number;
  /** Whether the actual signature has an explicit `this` parameter. */
  readonly hasThisParameter?: boolean;
  /** Whether the actual checker reports a type predicate. */
  readonly hasPredicate?: boolean;
  /** Whether the actual signature contains any rest parameter. */
  readonly hasRestParameter?: boolean;
  /** Count of actual parameters before any bounded per-parameter inspection. */
  readonly parameterCount?: number;
  /** Whether per-parameter facts were captured, bounded, or unavailable. */
  readonly parameterDetailState?: "captured" | "bounded" | "unavailable";
  /** Actual parameter records in signature order. */
  readonly parameters?: readonly BindingMemberParameterObservation[];
  /** TypeScript TypeFlags and primitive category for the actual return type. */
  readonly returnTypeFlags?: number;
  /** Primitive category read from the actual checker Type. */
  readonly returnTypeKind?: BindingMemberPrimitiveKind;
  /** Resolved signature declaration from this Project, when available. */
  readonly declaration?: BindingMemberDeclarationObservation;
}

/** @internal One actual union constituent or the single type when no union exists. */
export interface BindingMemberTypeConstituentObservation {
  /** Exact public TypeFlags for this constituent. */
  readonly typeFlags: number;
  /** Coarse structural category selected from public TypeFlags and Type predicates. */
  readonly kind: "undefined" | "object" | "primitive" | "other" | "error";
  /** Primitive category for a non-object constituent, when applicable. */
  readonly primitiveKind?: BindingMemberPrimitiveKind;
  /** Actual callable signatures of an object constituent. */
  readonly callSignatures?: readonly BindingMemberCallSignatureObservation[];
  /** Count of actual call signatures, even when a larger set is not expanded. */
  readonly callSignatureCount?: number;
  /** Actual number of constructor signatures on an object constituent. */
  readonly constructSignatureCount?: number;
  /** Actual number of checker-visible properties on an object constituent. */
  readonly propertyCount?: number;
  /** Actual number of checker-visible indexes on an object constituent. */
  readonly indexCount?: number;
}

/** @internal Type shape read from one actual exported member symbol. */
export interface BindingMemberTypeObservation {
  /** Whether the actual checker returned a union Type. */
  readonly isUnion: boolean;
  /** Whether details were captured, intentionally bounded, or unavailable. */
  readonly structuralDetailState: "captured" | "bounded" | "unavailable";
  /** Every actual union constituent, or the one actual type when `isUnion` is false. */
  readonly constituents: readonly BindingMemberTypeConstituentObservation[];
}

/** @internal Partial same-Project observation of an imported `nativePromiseBrand` binding. */
export interface BindingExportedMemberObservation {
  /** The exact actual import/export binding that selected this member query. */
  readonly binding: {
    /** Actual imported/exported source spelling. */
    readonly importedName: "nativePromiseBrand";
    /** Actual local or re-exported spelling, when present. */
    readonly localName?: string;
    /** Whether this individual binding is type-only in the AST. */
    readonly typeOnly: boolean;
  };
  /** `observed` means query data was returned; it does not mean the target shape matches. */
  readonly state: "observed" | "missing" | "unavailable";
  /** Concrete reason when a member query or its owning Project data was unavailable. */
  readonly reason?:
    | "module-symbol-unavailable"
    | "module-symbol-query-failed"
    | "member-missing"
    | "member-query-failed"
    | "member-type-unavailable"
    | "module-declaration-query-failed"
    | "module-declaration-unavailable"
    | "member-declarations-missing"
    | "member-declaration-ambiguous"
    | "member-declaration-query-failed"
    | "member-declaration-unavailable"
    | "member-shape-unavailable";
  /** Actual number of declaration handles on the queried member symbol. */
  readonly declarationCount?: number;
  /** Whether the actual exported member symbol has the public Alias flag. */
  readonly isAlias?: boolean;
  /** Actual checker type observations, including partial facts when later queries fail. */
  readonly type?: BindingMemberTypeObservation;
  /** Actual member declaration handles resolved by the same Project. */
  readonly declarations: readonly BindingMemberDeclarationObservation[];
}

/** @internal Relevant source-analysis projection or explicit checking-only absence. */
export type BindingAnalysisObservation =
  | {
      /** A real ModuleAnalysis owned by this active session. */
      readonly kind: "analyzed";
      /** Authored source filename in the checking origin. */
      readonly filename: string;
      /** Authored source digest from the same checking origin. */
      readonly sourceDigest: string;
      /** Exact existing identity-free analysis fingerprint. */
      readonly fingerprint: string;
    }
  | {
      /** A source owned only as a non-emitting Program root. */
      readonly kind: "checking-only";
      /** Checking-root filename. */
      readonly filename: string;
      /** Original checking-root source digest. */
      readonly sourceDigest: string;
      /** Explicitly records that no compiler ModuleAnalysis exists for this root. */
      readonly analysis: "absent";
    };

/** @internal Resolver bytes, edges, effective conditions, and already-recorded path identities. */
export interface CapturedResolverObservation {
  /** Canonical sorted active-condition membership from this actual resolver. */
  readonly effectiveConditions: readonly string[];
  /** Exact source bytes first captured by this resolver. */
  readonly sources: readonly CapturedModuleSource[];
  /** Full captured manifest inventory without guessed edge attribution. */
  readonly manifests: readonly CapturedPackageManifest[];
  /** Exact observed requests, outcomes, and condition paths. */
  readonly edges: readonly ModuleResolutionEdge[];
  /** Queried subset of path mappings already recorded by this resolver. */
  readonly pathIdentities: readonly {
    /** Stored normalized absolute lexical lookup key. */
    readonly lexicalPath: string;
    /** Existing canonical path identity. */
    readonly canonicalPath: string;
  }[];
  /** Whether alias records were read now or prior records were retained after refusal. */
  readonly generatedAliasOrigins: {
    /** Explicit refusal state; unavailable never means an empty successful inventory. */
    readonly state: "captured" | "unavailable";
    /** Records from this read, or from the most recent earlier successful read. */
    readonly records: readonly CapturedGeneratedAliasOrigin[];
    /** True only when records are retained from an earlier successful snapshot. */
    readonly retainedPriorCapture: boolean;
  };
}

interface PairedBindingState {
  readonly context: BindingSessionContext;
  readonly program: Project["program"];
  readonly capture: MutableBindingTargetCapture;
  readonly environment: TypingInputEnvironment;
  readonly resultRows: readonly CapturedCheckingInput[];
}

function actualPairedOptions(project: Project) {
  return {
    project: structuredClone(project.compilerOptions),
    program: structuredClone(project.program.getCompilerOptions()),
  };
}

declare const checkedWorkerdBindingScope: unique symbol;
export interface CheckedWorkerdBindingScope {
  readonly [checkedWorkerdBindingScope]: true;
}

type WorkerdBindingCaptureResult =
  | { readonly kind: "unproved"; readonly issues: readonly BindingReadIssue[] }
  | { readonly kind: "complete"; readonly capture: CheckedWorkerdBindingScope };

const issuedWorkerdScopes = new WeakMap<
  CheckedWorkerdBindingScope,
  {
    readonly input: NativeModuleBindingReadInput;
    readonly selectors: NativeModuleBindingReadInput["browserRoots"];
    readonly roots: readonly PairedBindingRoot[];
    readonly evidence: Readonly<{
      roots: readonly PairedBindingRoot[];
      browser: TargetBindingCapture;
      native: TargetBindingCapture;
    }>;
    readonly browser: PairedBindingState;
    readonly native: PairedBindingState;
  }
>();

function pairedScopeCurrent(state: PairedBindingState, issues: BindingReadIssue[]): boolean {
  const { context, capture, environment, resultRows } = state;
  const { session, project, origin, resolver } = context;
  if (
    !session ||
    !project ||
    !origin ||
    !resolver ||
    !capture.resolver ||
    !isCheckingSessionActive(session) ||
    !origin.isActive() ||
    session.project !== project ||
    project.program !== state.program ||
    checkedSessionModuleResolver(session) !== resolver
  )
    return false;
  if (
    !context.pairedOptions ||
    !isDeepStrictEqual(actualPairedOptions(project), context.pairedOptions)
  )
    return false;
  const result = session.result;
  if (
    result.snapshotId !== environment.snapshotId ||
    checkedSourceOrigin(session, result) !== origin ||
    !origin.inputSnapshot.ownsCaptured(result.checkingInputs) ||
    !sameCapturedCheckingInputInventory(resultRows, result.checkingInputs)
  )
    return false;
  const live = readLiveTypingInputCapture(session);
  if (
    !live ||
    live.environment !== environment ||
    live.currentHost.delegated ||
    live.currentHost.lateObservation ||
    !sameTypingHostObservation(capture.liveTyping.currentHost, live.currentHost)
  )
    return false;
  context.liveTyping = live;
  validateBrowserBindingTypingInputs(context, issues, true);
  const baseline = capture.resolver;
  const fresh = snapshotBindingResolver(
    context,
    baseline.pathIdentities.map((item) => item.lexicalPath),
    issues,
    baseline,
  );
  return (
    !!fresh &&
    fresh.generatedAliasOrigins.state === "captured" &&
    !fresh.generatedAliasOrigins.retainedPriorCapture &&
    sameResolverObservation(baseline, fresh) &&
    sameResolverPathIdentityPopulation(baseline, fresh) &&
    capturedResolverPathIdentitiesIntact(resolver, baseline.pathIdentities) &&
    issues.length === 0
  );
}

function bothBindingOwnersCurrent(
  browser: PairedBindingState,
  native: PairedBindingState,
  issues: BindingReadIssue[],
): boolean {
  if (!pairedScopeCurrent(browser, issues) || !pairedScopeCurrent(native, issues)) return false;
  return [browser, native].every(
    ({ context, environment, resultRows, program }) =>
      context.session !== undefined &&
      context.project !== undefined &&
      context.project.program === program &&
      ownsFinalBindingInputs(context.session, context.project, environment, resultRows),
  );
}

function comparePairedInputs(
  left: TypingInputEnvironment,
  right: TypingInputEnvironment,
  typed: readonly (readonly TypedBindingFile[])[],
  issues: BindingReadIssue[],
): void {
  const mismatch = (message: string, filename?: string): void =>
    pushBindingIssue(issues, {
      target: "both",
      code: "PROGRAM_SOURCE_MISMATCH",
      message,
      ...(filename ? { filename } : {}),
    });
  for (const key of ["projectCompilerOptions", "programCompilerOptions"] as const) {
    for (const name of new Set([...Object.keys(left[key]), ...Object.keys(right[key])])) {
      if (
        name !== "customConditions" &&
        (Object.hasOwn(left[key], name) !== Object.hasOwn(right[key], name) ||
          !sameBrowserStructuredValue(left[key][name], right[key][name]))
      )
        mismatch("The two final Projects differ in " + key + "." + name);
    }
  }
  if (
    !sameStrings(left.rootFiles, right.rootFiles) ||
    left.projectInputs.root !== right.projectInputs.root ||
    left.configFileName !== right.configFileName ||
    left.typeScriptVersion !== right.typeScriptVersion ||
    !left.nativeExecutableIdentity.final ||
    !right.nativeExecutableIdentity.final ||
    !sameExecutableIdentity(
      left.nativeExecutableIdentity.final,
      right.nativeExecutableIdentity.final,
    )
  )
    mismatch("The final Projects have different roots, configurations, SDKs or executable inputs.");
  const { browserTarget: browser, ...leftInputs } = left.projectInputs;
  const { browserTarget: native, ...rightInputs } = right.projectInputs;
  if (!browser || native)
    mismatch("The captured browser and native project roles do not match their sessions.");
  for (const key of new Set([...Object.keys(leftInputs), ...Object.keys(rightInputs)])) {
    if (!sameBrowserStructuredValue(Reflect.get(leftInputs, key), Reflect.get(rightInputs, key)))
      mismatch("The two role captures differ in projectInputs." + key);
  }
  if (!sameBrowserStructuredValue(left.checkingInputs, right.checkingInputs))
    mismatch("The final captured filesystem input rows differ between roles.");
  if (left.sourceFiles.length !== right.sourceFiles.length || typed.length !== 2)
    mismatch("The final Program inventories have different populations.");
  const leftNames = new Set(left.sourceFiles.map((file) => file.filename));
  const rightNames = new Set(right.sourceFiles.map((file) => file.filename));
  for (const name of leftNames)
    if (!rightNames.has(name))
      mismatch("A browser Program source has no native counterpart.", name);
  for (const name of rightNames)
    if (!leftNames.has(name)) mismatch("A native Program source has no browser counterpart.", name);
  for (const [role, environment] of [left, right].entries()) {
    const facts = typed[role];
    if (!facts || facts.length !== environment.sourceFiles.length)
      mismatch("The typed query inventory does not cover the final Program.");
    else
      for (const [index, file] of environment.sourceFiles.entries()) {
        if (
          facts[index]?.filename !== file.filename ||
          facts[index]?.source !== file.source ||
          bindingDigest(file.source) !== file.digest
        )
          mismatch(
            "The source consumed by the typed queries differs from the final Program.",
            file.filename,
          );
      }
  }
  for (const [index, file] of left.sourceFiles.entries()) {
    if (!sameBrowserStructuredValue(file, right.sourceFiles[index]))
      mismatch("The ordered final Program source bytes or module metadata differ.", file.filename);
    else if (
      !sameStrings(typed[0]?.[index]?.declarations ?? [], typed[1]?.[index]?.declarations ?? [])
    )
      mismatch(
        "The original Projects selected different declarations for the same checked source.",
        file.filename,
      );
  }
}

type CaptureQueryProgressState = "setup" | "pre" | "await" | "post" | "idle";
type WorkerdCapturePhase =
  | `capture-progress-${number}-${CaptureQueryProgressState}-${number}-${number}`
  | "capture-browser-entered"
  | "capture-browser-returned"
  | "capture-native-entered"
  | "capture-native-returned"
  | "capture-declarations-entered"
  | "capture-declarations-returned"
  | "capture-declarations-skipped"
  | "capture-finalize-entered"
  | "capture-finalize-returned"
  | "capture-validation-returned";

/** @internal Prove only the exact supplied ordered checked scope on the two retained Projects. */
export async function captureWorkerdBindingScope(
  input: NativeModuleBindingReadInput,
  reportPhase: ((phase: WorkerdCapturePhase) => void) | undefined = undefined,
): Promise<WorkerdBindingCaptureResult> {
  const refuse = (issues: readonly BindingReadIssue[]): WorkerdBindingCaptureResult =>
    Object.freeze({ kind: "unproved", issues: Object.freeze(deduplicateBindingIssues(issues)) });
  try {
    const { browserSession, nativeSession, browserRoots } = input;
    const {
      browser,
      native,
      browserCapture,
      nativeCapture,
      rootFacts,
      typed,
      issues,
      observation,
    } = await observePairedBindings(
      { browserSession, nativeSession, browserRoots },
      true,
      reportPhase,
    );
    const left = browser.liveTyping?.environment;
    const right = native.liveTyping?.environment;
    if (
      browser.session === native.session ||
      browser.project === native.project ||
      browser.resolver === native.resolver ||
      !left ||
      !right ||
      !typed
    )
      pushBindingIssue(issues, {
        target: "both",
        code: "LIVE_WITNESS_INCOMPLETE",
        message: "Two distinct live role owners and complete typed query inventories are required.",
      });
    if (!left || !right || !typed || issues.length > 0) return refuse(issues);
    for (const key of ["project", "program"] as const) {
      const leftOptions = browser.pairedOptions?.[key];
      const rightOptions = native.pairedOptions?.[key];
      if (!leftOptions || !rightOptions)
        throw new Error("Missing original native compiler options.");
      const { customConditions: leftConditions, ...leftCommon } = leftOptions;
      const { customConditions: rightConditions, ...rightCommon } = rightOptions;
      if (
        !isDeepStrictEqual(leftCommon, rightCommon) ||
        !isDeepStrictEqual(leftConditions, left.projectCompilerOptions.customConditions) ||
        !isDeepStrictEqual(rightConditions, right.projectCompilerOptions.customConditions)
      )
        pushBindingIssue(issues, {
          target: "both",
          code: "LIVE_WITNESS_INCOMPLETE",
          message:
            "Raw " + key + " compiler options differ outside the authenticated customConditions.",
        });
    }
    comparePairedInputs(left, right, typed, issues);
    if (
      !sameBrowserStructuredValue(browserCapture.roots, nativeCapture.roots) ||
      !sameBrowserStructuredValue(browserCapture.analyses, nativeCapture.analyses)
    )
      pushBindingIssue(issues, {
        target: "both",
        code: "PROGRAM_SOURCE_MISMATCH",
        message: "The selected roots, Program paths, or checked analysis projections differ.",
      });
    const rightResolution = nativeCapture.resolver!;
    const leftResolution = browserCapture.resolver!;
    const manifests = new Map(
      rightResolution.manifests.map((manifest) => [manifest.filename, manifest]),
    );
    if (
      leftResolution.manifests.length !== rightResolution.manifests.length ||
      leftResolution.manifests.some(
        (manifest) => !sameBrowserStructuredValue(manifest, manifests.get(manifest.filename)),
      )
    )
      pushBindingIssue(issues, {
        target: "both",
        code: "RESOLUTION_MANIFEST_ASSOCIATION_UNAVAILABLE",
        message: "The final role resolvers captured different package manifests.",
      });
    const nativeAliases = new Map(
      nativeCapture.generatedAliasAnchors.map((anchor) => [anchor.origin.aliasSpecifier, anchor]),
    );
    for (const anchor of browserCapture.generatedAliasAnchors) {
      const other = nativeAliases.get(anchor.origin.aliasSpecifier);
      const selected = leftResolution.sources.find(
        (source) => source.filename === anchor.origin.resolvedFilename,
      );
      const paired =
        other &&
        rightResolution.sources.find((source) => source.filename === other.origin.resolvedFilename);
      if (
        anchor.state !== "observed" ||
        other?.state !== "observed" ||
        !selected ||
        !paired ||
        selected.filename !== paired.filename ||
        selected.source !== paired.source ||
        bindingDigest(selected.source) !== anchor.origin.resolvedDigest ||
        bindingDigest(paired.source) !== other.origin.resolvedDigest
      )
        pushBindingIssue(issues, {
          target: "both",
          code: "GENERATED_ALIAS_ANCHOR_UNAVAILABLE",
          specifier: anchor.origin.aliasSpecifier,
          message: "The generated aliases do not select the same owned canonical runtime bytes.",
        });
    }
    const nativeRequests = new Map(
      nativeCapture.requestRecords.map((record) => [record.key, record.observation]),
    );
    for (const { key, observation } of browserCapture.requestRecords) {
      const other = nativeRequests.get(key);
      const selected = observation.selectedSource;
      const browserSource =
        selected &&
        browserCapture.resolver?.sources.find((row) => row.filename === selected.filename);
      const nativeSource =
        selected &&
        nativeCapture.resolver?.sources.find((row) => row.filename === selected.filename);
      if (
        !other ||
        observation.edge?.provenance?.packageManifest !== other.edge?.provenance?.packageManifest ||
        observation.edge?.provenance?.packageName !== other.edge?.provenance?.packageName ||
        observation.edge?.provenance?.packageSubpath !== other.edge?.provenance?.packageSubpath ||
        observation.edge?.provenance?.packageImport !== other.edge?.provenance?.packageImport ||
        (selected &&
          (!browserSource ||
            !nativeSource ||
            browserSource.source !== nativeSource.source ||
            bindingDigest(browserSource.source) !== selected.digest)) ||
        !sameBindingDeclarations(observation.declarations, other.declarations) ||
        !sameBindingExportedMembers(observation.exportedMembers, other.exportedMembers) ||
        observation.selectedSource?.filename !== other.selectedSource?.filename ||
        observation.selectedSource?.digest !== other.selectedSource?.digest
      )
        pushBindingIssue(issues, {
          target: "both",
          code: "PROGRAM_SOURCE_MISMATCH",
          filename: observation.importer.filename,
          ...(observation.request.specifier ? { specifier: observation.request.specifier } : {}),
          message: "The role-selected runtime source or native declarations differ.",
        });
    }
    const state = (
      context: BindingSessionContext,
      capture: MutableBindingTargetCapture,
      environment: TypingInputEnvironment,
    ): PairedBindingState => ({
      context,
      capture,
      environment,
      program: context.project!.program,
      resultRows: Object.freeze([...context.session!.result.checkingInputs]),
    });
    const browserState = state(browser, browserCapture, left);
    const nativeState = state(native, nativeCapture, right);
    if (!bothBindingOwnersCurrent(browserState, nativeState, issues))
      pushBindingIssue(issues, {
        target: "both",
        code: "HOST_OBSERVATION_CHANGED",
        message: "The original paired input owners changed before issuance.",
      });
    if (issues.length) return refuse(issues);
    const handle = Object.freeze({}) as CheckedWorkerdBindingScope;
    const evidence = Object.freeze({
      roots: rootFacts,
      browser: observation.browser,
      native: observation.native,
    });
    issuedWorkerdScopes.set(handle, {
      input,
      selectors: browserRoots,
      roots: rootFacts,
      browser: browserState,
      native: nativeState,
      evidence,
    });
    if (readWorkerdBindingScope(input, handle) !== evidence) {
      issuedWorkerdScopes.delete(handle);
      return refuse([
        {
          target: "both",
          code: "HOST_OBSERVATION_CHANGED",
          message: "The supplied Workerd sessions or ordered roots changed during capture.",
        },
      ]);
    }
    return Object.freeze({ kind: "complete", capture: handle });
  } catch (error) {
    return refuse([
      {
        target: "both",
        code: "QUERY_FAILED",
        message: "Paired binding capture failed: " + String(error),
      },
    ]);
  }
}

/** @internal Revalidate the same sessions and the caller's original complete roster before use. */
export function readWorkerdBindingScope(
  input: NativeModuleBindingReadInput,
  capture: CheckedWorkerdBindingScope,
) {
  try {
    const issued = issuedWorkerdScopes.get(capture);
    if (
      !issued ||
      issued.input !== input ||
      !Array.isArray(input.browserRoots) ||
      issued.selectors !== input.browserRoots ||
      issued.browser.context.session !== input.browserSession ||
      issued.native.context.session !== input.nativeSession
    )
      return undefined;
    const current = captureCheckingModules(input.browserRoots);
    if (
      !current ||
      current.sourceFacts.length !== issued.roots.length ||
      !current.sourceFacts.every(
        (root, index) =>
          root.filename === issued.roots[index]?.filename &&
          root.source === issued.roots[index]?.source &&
          root.sourceDigest === issued.roots[index]?.sourceDigest,
      )
    )
      return undefined;
    const issues: BindingReadIssue[] = [];
    return bothBindingOwnersCurrent(issued.browser, issued.native, issues)
      ? issued.evidence
      : undefined;
  } catch {
    return undefined;
  }
}
type PairedBindingRoot = CapturedCheckingModules["sourceFacts"][number];
type TypedBindingFile = {
  readonly filename: string;
  readonly source: string;
  readonly declarations: readonly string[];
};

async function capturePairedDeclarationInputs(
  contexts: readonly BindingSessionContext[],
  issues: BindingReadIssue[],
): Promise<readonly (readonly TypedBindingFile[])[] | undefined> {
  const result: TypedBindingFile[][] = [];
  for (const context of contexts) {
    const project = context.project;
    if (!project) return undefined;
    const fail = (filename: string, message: string): undefined => {
      pushBindingIssue(issues, {
        target: context.target,
        code: "DECLARATION_SOURCE_UNAVAILABLE",
        filename,
        message,
      });
      return undefined;
    };
    const names = await queryBindingProject(
      context,
      contexts,
      issues,
      project.configFileName,
      undefined,
      () => project.program.getSourceFileNames(),
    );
    if (!names.ok) return undefined;
    const root = context.liveTyping?.environment.projectInputs.root;
    if (
      !root ||
      new Set(names.value.map((name) => bindingPathKey(name, root))).size !== names.value.length
    )
      return fail(project.configFileName, "The native Program has ambiguous source identities.");
    const files = new Map<string, SourceFile>();
    for (const filename of names.value) {
      const read = await queryBindingProject(context, contexts, issues, filename, undefined, () =>
        project.program.getSourceFile(filename),
      );
      if (!read.ok || !read.value || read.value.fileName !== filename)
        return fail(
          filename,
          "The declared Program source is unavailable on the original Project.",
        );
      files.set(filename, read.value);
    }
    const rows: TypedBindingFile[] = [];
    // Handles and export tables belong to this one native Project and snapshot.
    const resolvedChains = new WeakMap<NativeSymbol, readonly string[]>();
    const exportTables = new WeakMap<NativeSymbol, readonly NativeSymbol[]>();
    for (const [filename, file] of files) {
      const declarations: string[] = [];
      const recordSymbol = async (node: Node, symbol: NativeSymbol): Promise<boolean> => {
        const site = JSON.stringify([node.kind, node.getStart(file), node.getEnd()]);
        const initial = symbol;
        const known = resolvedChains.get(initial);
        if (known) {
          declarations.push(site, ...known);
          return true;
        }
        const chain: string[] = [];
        const visited = new Set<NativeSymbol>();
        for (;;) {
          if (visited.has(symbol) || symbol.declarations.length === 0) return false;
          visited.add(symbol);
          for (const handle of symbol.declarations) {
            const read: BindingQueryResult<Node | undefined> = await queryBindingProject(
              context,
              contexts,
              issues,
              filename,
              undefined,
              (): Promise<Node | undefined> => handle.resolve(project),
            );
            if (!read.ok || !read.value) return false;
            const declaration: Node = read.value;
            const source = declaration.getSourceFile();
            const stored = files.get(source.fileName);
            if (!stored || stored.text !== source.text) return false;
            const start = declaration.getStart(source);
            const end = declaration.getEnd();
            if (
              !Number.isSafeInteger(start) ||
              !Number.isSafeInteger(end) ||
              start < 0 ||
              end < start ||
              end > source.text.length
            )
              return false;
            chain.push(
              JSON.stringify([
                symbol.name,
                symbol.flags,
                source.fileName,
                declaration.kind,
                start,
                end,
              ]),
            );
          }
          if ((symbol.flags & SymbolFlags.Alias) === 0) {
            resolvedChains.set(initial, chain);
            declarations.push(site, ...chain);
            return true;
          }
          const current = symbol;
          const target = await queryBindingProject(
            context,
            contexts,
            issues,
            filename,
            undefined,
            () => project.checker.getAliasedSymbol(current),
          );
          if (!target.ok || !target.value) return false;
          symbol = target.value;
        }
      };
      if (file.typeReferenceDirectives.length !== 0)
        return fail(
          filename,
          "A type-reference directive has no captured same-Project resolved declaration.",
        );
      const selectors = new Map<Node, Set<string> | undefined>();
      for (const imported of file.imports) selectors.set(imported, undefined);
      for (const augmentation of file.moduleAugmentations) selectors.set(augmentation, undefined);
      for (const request of collectBindingRequests(file)) {
        if (!request.specifier)
          return fail(
            filename,
            "An unresolved module expression prevents complete declaration comparison.",
          );
        const names = new Set<string>();
        let allExports = request.bindings.length === 0;
        for (const binding of request.bindings) {
          if (binding.importedName && binding.importedName !== "*") names.add(binding.importedName);
          else allExports = true;
        }
        selectors.set(request.specifierNode, allExports ? undefined : names);
      }
      for (const [selector, requiredNames] of selectors) {
        const bound: BindingQueryResult<NativeSymbol | undefined> = await queryBindingProject(
          context,
          contexts,
          issues,
          filename,
          undefined,
          (): Promise<NativeSymbol | undefined> => project.checker.getSymbolAtLocation(selector),
        );
        if (!bound.ok || !bound.value || !(await recordSymbol(selector, bound.value)))
          return fail(
            filename,
            "The native module or augmentation declaration is not fully owned.",
          );
        const moduleSymbol: NativeSymbol = bound.value;
        let table: readonly NativeSymbol[] | undefined = exportTables.get(moduleSymbol);
        if (!table) {
          const exports: BindingQueryResult<readonly NativeSymbol[]> = await queryBindingProject(
            context,
            contexts,
            issues,
            filename,
            undefined,
            (): Promise<readonly NativeSymbol[]> =>
              project.checker.getExportsOfModule(moduleSymbol),
          );
          if (!exports.ok) return undefined;
          table = exports.value;
          exportTables.set(moduleSymbol, table);
        }
        const members: readonly NativeSymbol[] = requiredNames
          ? table.filter((member: NativeSymbol) => requiredNames.has(member.name))
          : table;
        if (
          requiredNames &&
          (members.length !== requiredNames.size ||
            new Set(members.map((member: NativeSymbol) => member.name)).size !== requiredNames.size)
        )
          return fail(
            filename,
            "The selected module does not supply the requested named declarations.",
          );
        for (const member of members) {
          if (!(await recordSymbol(selector, member)))
            return fail(
              filename,
              "The native module export or its alias target has no complete declaration.",
            );
        }
      }
      rows.push({ filename, source: file.text, declarations });
    }
    result.push(rows);
  }
  return result;
}

function validatePairedTarget(
  context: BindingSessionContext,
  capture: MutableBindingTargetCapture,
  roots: readonly PairedBindingRoot[],
  issues: BindingReadIssue[],
): void {
  const fail = (code: BindingReadIssueCode, message: string, filename?: string): void =>
    pushBindingIssue(issues, {
      code,
      target: context.target,
      message,
      ...(filename ? { filename } : {}),
    });
  const { session, project, origin, resolver, liveTyping } = context;
  if (
    context.halted ||
    !session ||
    !project ||
    project.program !== context.pairedProgram ||
    !origin ||
    !resolver ||
    !liveTyping ||
    !capture.resolver ||
    !capture.nativeOwnerAssociation
  ) {
    fail(
      "NATIVE_OWNER_ASSOCIATION_UNAVAILABLE",
      "The paired witness requires both original sessions and their checked owners.",
    );
    return;
  }
  const env = liveTyping.environment;
  const conditions =
    context.target === "browser"
      ? ["browser", "default", "import", "production"]
      : ["browser", "default", "import", "worker", "workerd"];
  const selected = capture.resolver;
  const association = context.externalResolverAssociation;
  const current = snapshotBindingResolver(
    context,
    selected.pathIdentities.map((path) => path.lexicalPath),
    issues,
    selected,
  );
  if (
    !current ||
    !sameResolverObservation(selected, current) ||
    !sameResolverPathIdentityPopulation(selected, current) ||
    !capturedResolverPathIdentitiesIntact(resolver, selected.pathIdentities) ||
    selected.generatedAliasOrigins.state !== "captured" ||
    selected.generatedAliasOrigins.retainedPriorCapture ||
    !sameStrings([...resolver.activeConditions].sort(), conditions) ||
    !sameStrings([...selected.effectiveConditions].sort(), conditions) ||
    !sameStrings([...(env.resolutionConditions ?? [])].sort(), conditions) ||
    checkedSessionModuleResolver(session) !== resolver ||
    !association ||
    association.resolver !== resolver ||
    !env.projectInputs.externalResolverProvided
  ) {
    fail(
      "RESOLVER_SNAPSHOT_UNAVAILABLE",
      "The supplied role resolver and its final captured population cannot be authenticated.",
    );
    return;
  }
  const extensions = resolver.activeConditions.filter(
    (value) => value !== "default" && value !== "import",
  );
  for (const options of [env.projectCompilerOptions, env.programCompilerOptions]) {
    if (!sameBrowserStructuredValue(options.customConditions, extensions))
      fail(
        "LIVE_WITNESS_INCOMPLETE",
        "The native compiler options do not carry the selected role conditions.",
      );
  }
  association.state = "closed";
  for (const gap of env.gaps) {
    if (gap !== "external-resolution-object-unowned" && !isBrowserModuleOutOfScopeTypingGap(gap))
      fail("LIVE_WITNESS_INCOMPLETE", "Unresolved final paired input: " + gap);
  }
  if (!sameTypingHostObservation(env.host, liveTyping.currentHost))
    fail(
      "HOST_OBSERVATION_CHANGED",
      "The live recorder differs from the finalized role observations.",
    );
  if (
    roots.length === 0 ||
    roots.length !== capture.roots.length ||
    new Set(roots.map((item) => bindingPathKey(item.filename, env.projectInputs.root))).size !==
      roots.length
  )
    fail(
      "ROOT_SELECTOR_AMBIGUOUS",
      "The checked scope needs a nonempty ordered population of distinct roots.",
    );
  for (const [index, root] of roots.entries()) {
    const checked = capture.roots[index];
    const finalSource =
      checked && env.sourceFiles.find((row) => row.filename === checked.programFilename);
    if (
      !checked ||
      checked.filename !== root.filename ||
      checked.sourceDigest !== root.sourceDigest ||
      !checked.programSourceDigest ||
      !checked.programFilename ||
      !finalSource ||
      finalSource.digest !== checked.programSourceDigest ||
      (checked.owner !== "checked-module" && checked.owner !== "checking-root")
    )
      fail(
        "ROOT_SELECTOR_UNOWNED",
        "The selected root has no exact Program and input owner.",
        root.filename,
      );
  }
  const keys = new Set<string>();
  for (const record of capture.requestRecords) {
    const observation = record.observation;
    if (
      keys.has(record.key) ||
      !observation.request.specifier ||
      !observation.importer.sourceDigest ||
      observation.declarations.length === 0 ||
      observation.exportedMembers.some((member) => member.state !== "observed")
    )
      fail(
        "DECLARATION_MISSING",
        "A typed request lacks a unique complete same-Project observation.",
        observation.importer.filename,
      );
    keys.add(record.key);
    if (
      isRuntimeBindingRequest(observation.request) &&
      (!observation.selectedSource ||
        observation.edge?.outcome !== "resolved" ||
        observation.selectedSource.filename !== observation.edge.resolvedFilename ||
        observation.selectedSource.digest !== observation.edge.resolvedDigest)
    )
      fail(
        "RESOLUTION_EDGE_NOT_CAPTURED",
        "A runtime request lacks its exact resolver-selected file.",
        observation.importer.filename,
      );
  }
}
/** @internal Stable issue classes retained with caller-facing path and source-span context. */
export type BindingReadIssueCode =
  | "SESSION_INACTIVE"
  | "PROJECT_UNAVAILABLE"
  | "RESULT_ORIGIN_UNOWNED"
  | "LIVE_WITNESS_UNAVAILABLE"
  | "LIVE_WITNESS_INCOMPLETE"
  | "ROOT_SELECTOR_UNOWNED"
  | "ROOT_SELECTOR_AMBIGUOUS"
  | "PROGRAM_SOURCE_MISSING"
  | "PROGRAM_SOURCE_MISMATCH"
  | "RESOLVER_UNAVAILABLE"
  | "RESOLVER_SNAPSHOT_UNAVAILABLE"
  | "GENERATED_ALIAS_ORIGIN_UNAVAILABLE"
  | "GENERATED_ALIAS_ANCHOR_UNAVAILABLE"
  | "PATH_IDENTITY_NOT_CAPTURED"
  | "RESOLUTION_EDGE_NOT_CAPTURED"
  | "RESOLUTION_FAILED"
  | "RESOLUTION_MANIFEST_ASSOCIATION_UNAVAILABLE"
  | "NON_LITERAL_REQUEST"
  | "UNSUPPORTED_REQUEST"
  | "SYMBOL_MISSING"
  | "DECLARATION_MISSING"
  | "DECLARATION_AMBIGUOUS"
  | "DECLARATION_SOURCE_UNAVAILABLE"
  | "EXPORTED_MEMBER_MISSING"
  | "EXPORTED_MEMBER_TYPE_UNAVAILABLE"
  | "EXPORTED_MEMBER_SHAPE_UNSUPPORTED"
  | "EXPORTED_MEMBER_DECLARATION_UNAVAILABLE"
  | "EXPORTED_MEMBER_DECLARATION_AMBIGUOUS"
  | "EXPORTED_MEMBER_MISMATCH"
  | "NATIVE_OWNER_ASSOCIATION_UNAVAILABLE"
  | "NATIVE_OWNER_ASSOCIATION_MISMATCH"
  | "QUERY_FAILED"
  | "SESSION_DISPOSED_DURING_QUERY"
  | "HOST_OBSERVATION_CHANGED"
  | "BROWSER_GRAPH_INCOMPLETE";

/** @internal Actionable refusal attached to one target, both targets, and actual source location. */
export interface BindingReadIssue {
  /** Stable class describing the missing, changed, or conflicting observation. */
  readonly code: BindingReadIssueCode;
  /** Target whose observation is incomplete or disagrees. */
  readonly target: BindingTarget | "both";
  /** Caller-facing explanation with the concrete next evidence needed. */
  readonly message: string;
  /** Source filename associated with the issue, when available. */
  readonly filename?: string;
  /** Authored source coordinates only when separately proven; this reader currently omits spans. */
  readonly span?: { readonly start: number; readonly end: number };
  /** Exact import text associated with the issue, when available. */
  readonly specifier?: string;
}

/**
 * @internal Read actual browser and target-conditioned module bindings before prepared emission.
 * This function records partial observations and never issues a positive identity or closure result.
 * @param input The two live checker sessions and original browser root selectors.
 * @returns Frozen partial observations with every incomplete, changed, or mismatched fact retained.
 */
export function readBrowserNativeModuleBindings(
  input: NativeModuleBindingReadInput,
): Promise<NativeModuleBindingReadResult> {
  return observePairedBindings(input, false);
}

interface PairedBindingObservation {
  readonly browser: BindingSessionContext;
  readonly native: BindingSessionContext;
  readonly browserCapture: MutableBindingTargetCapture;
  readonly nativeCapture: MutableBindingTargetCapture;
  readonly rootFacts: readonly PairedBindingRoot[];
  readonly typed: readonly (readonly TypedBindingFile[])[] | undefined;
  readonly issues: BindingReadIssue[];
  readonly observation: NativeModuleBindingReadResult;
}

function observePairedBindings(
  input: NativeModuleBindingReadInput,
  forIssuance: false,
): Promise<NativeModuleBindingReadResult>;
function observePairedBindings(
  input: NativeModuleBindingReadInput,
  forIssuance: true,
  reportPhase?: (phase: WorkerdCapturePhase) => void,
): Promise<PairedBindingObservation>;
async function observePairedBindings(
  input: NativeModuleBindingReadInput,
  forIssuance: boolean,
  reportPhase?: (phase: WorkerdCapturePhase) => void,
): Promise<NativeModuleBindingReadResult | PairedBindingObservation> {
  const report = (phase: WorkerdCapturePhase): void => {
    try {
      reportPhase?.(phase);
    } catch {
      // Observation must not alter capture or its failures.
    }
  };
  const issues: BindingReadIssue[] = [];
  const capturedRoots = captureCheckingModules(input.browserRoots);

  if (!capturedRoots)
    pushBindingIssue(issues, {
      code: "ROOT_SELECTOR_UNOWNED",
      target: "both",
      message: "Browser root selectors must be an own-data array of exact filename/source records.",
    });
  else if (capturedRoots.sourceFacts.length === 0)
    pushBindingIssue(issues, {
      code: "ROOT_SELECTOR_UNOWNED",
      target: "both",
      message: "At least one original browser root selector is required to read module bindings.",
    });

  const browser = createBindingSessionContext(
    "browser",
    input.browserSession,
    issues,
    false,
    forIssuance,
  );
  const native = createBindingSessionContext(
    "native",
    input.nativeSession,
    issues,
    false,
    forIssuance,
  );
  const contexts = [browser, native];
  const rootFacts = capturedRoots?.sourceFacts ?? [];
  const browserNativeOwnerCandidate = await observeNativeOwnerBindingAssociation(
    browser,
    contexts,
    issues,
  );
  const nativeNativeOwnerCandidate = await observeNativeOwnerBindingAssociation(
    native,
    contexts,
    issues,
  );
  if (forIssuance) report("capture-browser-entered");
  const progress = forIssuance && reportPhase ? observeCaptureQueries(report) : undefined;

  if (progress) browser.queryProgress = progress;

  let browserCapture: MutableBindingTargetCapture;

  try {
    browserCapture = await captureBindingTarget(browser, rootFacts, contexts, issues);
  } finally {
    if (progress) {
      progress.close();
      delete browser.queryProgress;
    }
  }
  if (forIssuance) report("capture-browser-returned");
  if (forIssuance) report("capture-native-entered");
  const nativeCapture = await captureBindingTarget(native, rootFacts, contexts, issues);
  if (forIssuance) report("capture-native-returned");

  const initialBrowserEnvironment = forIssuance ? browser.liveTyping?.environment : undefined;
  const initialNativeEnvironment = forIssuance ? native.liveTyping?.environment : undefined;
  const initialBrowserProgram = forIssuance ? browser.project?.program : undefined;
  const initialNativeProgram = forIssuance ? native.project?.program : undefined;
  const captureDeclarations = forIssuance && issues.length === 0;
  if (forIssuance)
    report(captureDeclarations ? "capture-declarations-entered" : "capture-declarations-skipped");
  const typed = captureDeclarations
    ? await capturePairedDeclarationInputs(contexts, issues)
    : undefined;
  if (captureDeclarations) report("capture-declarations-returned");
  if (forIssuance) report("capture-finalize-entered");
  await finalizeCheckingSessionTypingInputCapturePair(input.browserSession, input.nativeSession);
  if (forIssuance) report("capture-finalize-returned");

  refreshBindingSessionContext(browser, issues);

  refreshBindingSessionContext(native, issues);

  const browserNativeOwner = validateNativeOwnerBindingAssociation(
    browser,
    browserNativeOwnerCandidate,
    issues,
  );
  const nativeNativeOwner = validateNativeOwnerBindingAssociation(
    native,
    nativeNativeOwnerCandidate,
    issues,
  );
  browserCapture.nativeOwnerAssociation = browserNativeOwner;
  nativeCapture.nativeOwnerAssociation = nativeNativeOwner;

  compareBindingTargets(browser, native, browserCapture, nativeCapture, issues);
  compareNativeOwnerBindingAssociations(browserNativeOwner, nativeNativeOwner, issues);
  if (forIssuance) {
    if (
      !initialBrowserEnvironment ||
      !initialNativeEnvironment ||
      browser.liveTyping?.environment === initialBrowserEnvironment ||
      native.liveTyping?.environment === initialNativeEnvironment ||
      browser.project?.program !== initialBrowserProgram ||
      native.project?.program !== initialNativeProgram
    )
      pushBindingIssue(issues, {
        code: "LIVE_WITNESS_INCOMPLETE",
        target: "both",
        message:
          "Both original Programs require a fresh post-query capture from the paired finalizer.",
      });
    validatePairedTarget(browser, browserCapture, rootFacts, issues);
    validatePairedTarget(native, nativeCapture, rootFacts, issues);
  }
  finishBindingSessionContext(browser, issues);
  finishBindingSessionContext(native, issues);
  if (forIssuance) report("capture-validation-returned");
  browserCapture.liveTyping = liveTypingView(browser);
  nativeCapture.liveTyping = liveTypingView(native);

  const observation: NativeModuleBindingReadResult = Object.freeze({
    kind: "unproved",
    browser: freezeBindingTarget(browserCapture),
    native: freezeBindingTarget(nativeCapture),
    issues: Object.freeze(deduplicateBindingIssues(issues)),
  });
  return forIssuance
    ? { browser, native, browserCapture, nativeCapture, rootFacts, typed, issues, observation }
    : observation;
}

/**
 * @internal Capture the complete module-binding population from one live browser checking Project.
 * @param input Exact Tooling-owned session; source, root, and resolver evidence is read from its private owners.
 * @returns An opaque issuer handle only when every relevant root, request, source, and resolver observation is complete.
 */
export async function captureBrowserModuleBindings(
  input: BrowserModuleBindingsCaptureInput,
): Promise<BrowserModuleBindingsCaptureResult> {
  const issues: BindingReadIssue[] = [];

  try {
    const managedRouteTable = input.managedRouteTable;

    if (managedRouteTable !== undefined) {
      const owner = managedRouteProjectionOwner(managedRouteTable);

      if (!owner || owner.resolver !== checkedSessionModuleResolver(input.session))
        return unprovedBrowserModuleBindings([
          {
            code: "BROWSER_GRAPH_INCOMPLETE",
            target: "browser",
            message: "The generated route table was not issued with this session's resolver.",
          },
        ]);
    }

    await finalizeCheckingSessionTypingInputCapture(input.session);

    const context = createBindingSessionContext("browser", input.session, issues, true);

    if (!context.ready || !context.session || !context.project || !context.origin)
      return unprovedBrowserModuleBindings(issues);

    const initialEnvironment = context.liveTyping?.environment;

    if (!context.resolver?.activeConditions.includes("browser"))
      pushBindingIssue(issues, {
        code: "BROWSER_GRAPH_INCOMPLETE",
        target: "browser",
        message: "The exact checking-session resolver does not carry the browser condition.",
      });

    if (
      !context.resolver ||
      !context.liveTyping?.environment.resolutionConditions ||
      !sameStrings(
        [...context.resolver.activeConditions].sort(),
        [...context.liveTyping.environment.resolutionConditions].sort(),
      )
    )
      pushBindingIssue(issues, {
        code: "BROWSER_GRAPH_INCOMPLETE",
        target: "browser",
        message:
          "The live resolver conditions do not match the retained checking input conditions.",
      });

    if (managedRouteTable !== undefined) {
      const owner = managedRouteOwner(context, managedRouteTable);

      if (!owner)
        return unprovedBrowserModuleBindings([
          {
            code: "BROWSER_GRAPH_INCOMPLETE",
            target: "browser",
            message:
              "The generated route table has no current projection for this checking session.",
          },
        ]);

      context.managedRoute = owner;
    }

    const initialProgramPopulation = await captureBrowserProgramPopulation(context, issues);
    const roots = browserBindingRootFacts(context, initialProgramPopulation, issues);
    const executables = createBrowserExecutableGraph(initialProgramPopulation);
    const observed = await captureBindingTarget(context, roots, [context], issues, executables);
    const finalProgramPopulation = await captureBrowserProgramPopulation(context, issues);

    if (!sameBrowserProgramPopulation(initialProgramPopulation, finalProgramPopulation))
      pushBindingIssue(issues, {
        code: "BROWSER_GRAPH_INCOMPLETE",
        target: "browser",
        message: "The actual Program source inventory changed while module bindings were queried.",
      });

    const finalResolver = snapshotBindingResolver(
      context,
      bindingResolverPathCandidates(
        context,
        observed.requests
          .flatMap((request) => [
            request.importer.filename,
            ...(request.edge?.resolvedFilename ? [request.edge.resolvedFilename] : []),
            ...request.declarations.map((declaration) => declaration.filename),
            ...(request.selectedSource ? [request.selectedSource.filename] : []),
          ])
          .concat(finalProgramPopulation.map((source) => source.filename)),
      ),
      issues,
      observed.resolver,
    );

    if (
      observed.resolver &&
      finalResolver &&
      (!sameResolverObservation(observed.resolver, finalResolver) ||
        !sameResolverPathIdentityPopulation(observed.resolver, finalResolver) ||
        !capturedResolverPathIdentitiesIntact(context.resolver, observed.resolver.pathIdentities))
    )
      pushBindingIssue(issues, {
        code: "HOST_OBSERVATION_CHANGED",
        target: "browser",
        message:
          "Resolver sources, manifests, conditions, edges, aliases, or path identities changed after binding capture.",
      });

    if (finalResolver) observed.resolver = finalResolver;

    closeBrowserExternalResolverAssociation(context, observed.resolver, issues);
    finishBindingSessionContext(context, issues);
    observed.liveTyping = liveTypingView(context);

    if (
      context.liveTyping?.environment !== initialEnvironment ||
      !sameBrowserBindingRootFacts(
        roots,
        browserBindingRootFacts(context, finalProgramPopulation, issues),
      )
    )
      pushBindingIssue(issues, {
        code: "BROWSER_GRAPH_INCOMPLETE",
        target: "browser",
        message: "The checked root/source ownership population changed during the capture.",
      });

    const session = context.session;
    const resolver = session ? checkedSessionModuleResolver(session) : undefined;

    if (!resolver || !observed.resolver)
      pushBindingIssue(issues, {
        code: "RESOLVER_UNAVAILABLE",
        target: "browser",
        message: "A complete browser binding capture requires the exact session resolver.",
      });

    if (resolver && context.resolver !== resolver)
      pushBindingIssue(issues, {
        code: "RESOLVER_SNAPSHOT_UNAVAILABLE",
        target: "browser",
        message: "The binding capture context no longer retains its checking-session resolver.",
      });

    validateBrowserModuleBindingPopulation(
      observed,
      roots,
      finalProgramPopulation,
      context.liveTyping?.environment,
      issues,
    );

    if (!managedRouteBindingsIntact(context, managedRouteTable, observed.requests))
      pushBindingIssue(issues, {
        code: "BROWSER_GRAPH_INCOMPLETE",
        target: "browser",
        message:
          "The generated route table did not reproduce its complete ordered import population.",
      });

    const finalResult = context.session.result;

    if (
      checkedSourceOrigin(context.session, finalResult) !== context.origin ||
      !context.origin.inputSnapshot.ownsCaptured(finalResult.checkingInputs) ||
      !sameCapturedCheckingInputPrefix(context.baselineInputs, finalResult.checkingInputs)
    )
      pushBindingIssue(issues, {
        code: "RESULT_ORIGIN_UNOWNED",
        target: "browser",
        message:
          "The final checker result or captured input inventory changed during browser binding capture.",
      });

    const deduplicated = deduplicateBindingIssues(issues);

    if (
      deduplicated.length > 0 ||
      !context.liveTyping ||
      !session ||
      !resolver ||
      context.resolver !== resolver ||
      !observed.resolver
    )
      return Object.freeze({ kind: "unproved", issues: deduplicated });

    const evidence = createBrowserModuleBindingsEvidence(
      observed,
      finalProgramPopulation,
      Object.freeze([...executables.modules.values()]),
      context.liveTyping.environment.projectInputs.externalResolverProvided,
      context.externalResolverAssociation?.state === "closed",
    );
    if (context.managedRoute) managedRouteOwners.set(evidence, context.managedRoute.current);

    if (!browserExecutableModulesIntact(evidence, resolver))
      return unprovedBrowserModuleBindings([
        {
          code: "BROWSER_GRAPH_INCOMPLETE",
          target: "browser",
          message: "The final browser resolver did not reproduce the executable package graph.",
        },
      ]);

    const capture = Object.freeze({
      [browserModuleBindingsCaptureBrand]: true as const,
    }) as BrowserModuleBindingsCapture;

    issuedBrowserModuleBindings.set(
      capture,
      Object.freeze({
        session: context.session,
        project: context.project,
        origin: context.origin,
        resolver,
        environment: context.liveTyping.environment,
        checkingInputs: Object.freeze([...finalResult.checkingInputs]),
        ...(managedRouteTable ? { managedRouteTable } : {}),
        rootFacts: Object.freeze([...roots]),
        evidence,
      }),
    );

    return Object.freeze({ kind: "complete", capture });
  } catch (error) {
    pushBindingIssue(issues, {
      code: "QUERY_FAILED",
      target: "browser",
      message:
        "The same-session browser binding capture failed" +
        (error instanceof Error && error.message ? ": " + error.message : "."),
    });

    return unprovedBrowserModuleBindings(issues);
  }
}

/**
 * @internal Read the actual observations behind one private same-session browser capture.
 * @param session Exact checking session that issued the handle.
 * @param capture Private handle returned by `captureBrowserModuleBindings`.
 * @returns Complete observations only while the original Program and resolver population remain current.
 */
export async function readIssuedBrowserModuleBindings(
  session: CheckingSession,
  capture: BrowserModuleBindingsCapture,
): Promise<BrowserModuleBindingsReadResult> {
  const issues: BindingReadIssue[] = [];
  const issued = issuedBrowserModuleBindings.get(capture);

  if (!issued || issued.session !== session) {
    pushBindingIssue(issues, {
      code: "BROWSER_GRAPH_INCOMPLETE",
      target: "browser",
      message: "The browser binding handle was not issued to this exact checking session.",
    });

    return Object.freeze({ kind: "unproved", issues: Object.freeze(issues) });
  }

  try {
    const context = createBindingSessionContext("browser", session, issues, true);

    if (
      !context.ready ||
      context.project !== issued.project ||
      context.origin !== issued.origin ||
      context.resolver !== issued.resolver ||
      context.liveTyping?.environment !== issued.environment ||
      !sameCapturedCheckingInputInventory(issued.checkingInputs, context.baselineInputs)
    )
      pushBindingIssue(issues, {
        code: "BROWSER_GRAPH_INCOMPLETE",
        target: "browser",
        message:
          "The original checking Project, input capture, or registered resolver association changed after issuance.",
      });

    if (!context.ready || !context.project || !context.resolver)
      return unprovedBrowserModuleBindingsRead(issues);

    const programPopulation = await captureBrowserProgramPopulation(context, issues);

    if (!sameBrowserProgramPopulation(issued.evidence.programPopulation, programPopulation))
      pushBindingIssue(issues, {
        code: "BROWSER_GRAPH_INCOMPLETE",
        target: "browser",
        message:
          "The original Program source inventory no longer matches the issued binding capture.",
      });

    const roots = browserBindingRootFacts(context, programPopulation, issues);

    if (!sameBrowserBindingRootFacts(issued.rootFacts, roots))
      pushBindingIssue(issues, {
        code: "BROWSER_GRAPH_INCOMPLETE",
        target: "browser",
        message: "The owned browser root source population changed after capture issuance.",
      });

    const resolver = snapshotBindingResolver(
      context,
      bindingResolverPathCandidates(context, [
        ...programPopulation.map((source) => source.filename),
        ...issued.evidence.requests.flatMap((request) => [
          request.importer.filename,
          ...(request.edge?.resolvedFilename ? [request.edge.resolvedFilename] : []),
          ...request.declarations.map((declaration) => declaration.filename),
          ...(request.selectedSource ? [request.selectedSource.filename] : []),
        ]),
      ]),
      issues,
      issued.evidence.resolver,
    );

    if (
      !resolver ||
      !managedRouteBindingsIntact(context, issued.managedRouteTable, issued.evidence.requests) ||
      !sameResolverObservation(issued.evidence.resolver, resolver) ||
      !sameResolverPathIdentityPopulation(issued.evidence.resolver, resolver) ||
      !browserExecutableModulesIntact(issued.evidence, context.resolver)
    )
      pushBindingIssue(issues, {
        code: "HOST_OBSERVATION_CHANGED",
        target: "browser",
        message:
          "The resolver's original source, manifest, condition, edge, alias, or path population changed after capture issuance.",
      });

    closeBrowserExternalResolverAssociation(context, resolver, issues);
    finishBindingSessionContext(context, issues);

    if (
      session.project !== issued.project ||
      checkedSourceOrigin(session, session.result) !== issued.origin ||
      !sameCapturedCheckingInputInventory(issued.checkingInputs, session.result.checkingInputs) ||
      readLiveTypingInputCapture(session)?.environment !== issued.environment ||
      !sameTypingHostObservation(
        issued.evidence.liveTyping.currentHost,
        readLiveTypingInputCapture(session)?.currentHost,
      )
    )
      pushBindingIssue(issues, {
        code: "SESSION_DISPOSED_DURING_QUERY",
        target: "browser",
        message:
          "The original checking session or its captured inputs changed during the issued-evidence read.",
      });

    const deduplicated = deduplicateBindingIssues(issues);

    if (deduplicated.length > 0) return Object.freeze({ kind: "unproved", issues: deduplicated });

    return Object.freeze({ kind: "complete", evidence: issued.evidence });
  } catch (error) {
    pushBindingIssue(issues, {
      code: "QUERY_FAILED",
      target: "browser",
      message:
        "The issued browser binding evidence could not be revalidated" +
        (error instanceof Error && error.message ? ": " + error.message : "."),
    });

    return unprovedBrowserModuleBindingsRead(issues);
  }
}

function withCheckedLoadArtifact(
  result: CallableCheckedLoad,
  session: CheckingSession,
  routeSpecifier: string,
  bindingIsCurrent: () => boolean,
): CallableCheckedLoad {
  return Object.freeze({
    ...result,
    value: Object.freeze({
      ...result.value,
      artifact: Object.freeze({
        session,
        routeSpecifier,
        assertCurrent: () => {
          if (!bindingIsCurrent())
            throw new TypeError("The generated load binding is no longer current.");
        },
      }),
    }),
  });
}

/**
 * Read one default route loader from its live native checking project.
 *
 * @internal The returned native symbols and types are scoped to this exact session and must be
 * consumed before its `dispose()` method is called.
 * @param session The compiler-owned session that checked the route source.
 * @param filename The exact checked filename from the route declaration owner.
 * @param mode The selected request or static checking mode.
 * @param artifact The exact generated importer captured in the same request project.
 * @returns Native default-member evidence and any authored failure diagnostic.
 */
export async function analyzeCheckedRouteLoad(
  session: CheckingSession,
  filename: string,
  mode: RouteCheckingModeV1 = "request",
  artifact?: VirtualModule,
): Promise<CheckedRouteLoadResult> {
  if (artifact && mode !== "request")
    return unprovedRouteLoad(filename, "A generated route-load binding requires request mode.");

  const modeSessions = checkedRouteModeSessions.get(session);

  if (modeSessions) {
    const selectedSession = modeSessions.get(mode);

    if (!selectedSession)
      return unprovedRouteLoad(
        filename,
        "The selected route mode has no retained native checking session.",
      );
    if (selectedSession !== session)
      return analyzeCheckedRouteLoad(selectedSession, filename, mode, artifact);
  }

  const state = checkedRouteSessions.get(session);

  if (!state || !state.isActive())
    return unprovedRouteLoad(
      filename,
      "The route loader requires its live compiler checking session.",
    );

  if (!state.project || session.project !== state.project)
    return unprovedRouteLoad(filename, "The route loader has no live native checking project.");

  const requestedPath = normalize(
    isAbsolute(filename) ? resolve(filename) : resolve(state.root, filename),
  );
  const candidates = state.sources.filter(
    (source) => source.filename === filename || normalize(source.nativeFilename) === requestedPath,
  );

  if (candidates.length !== 1)
    return unprovedRouteLoad(
      filename,
      "The route declaration does not resolve to one unique source in this checking session.",
    );

  const selected = candidates[0]!;
  const selectedView = session.views.get(normalize(selected.nativeFilename));

  if (!selectedView || selectedView !== selected.view)
    return unprovedRouteLoad(filename, "The route source is not owned by this checking session.");

  const receiptIntact = () =>
    checkedRouteSessions.get(session) === state &&
    state.isActive() &&
    session.project === state.project &&
    session.views.get(normalize(selected.nativeFilename)) === selected.view &&
    routeReceiptSourceEligible(session, state, selected, mode);

  if (!receiptIntact())
    return unprovedRouteLoad(
      filename,
      "The route mode is not selected for this source in this checking session.",
    );

  const configuredKey = artifact ? normalize(resolve(state.root, artifact.filename)) : undefined;
  const configured = configuredKey ? state.configuredLoadBindings?.get(configuredKey) : undefined;

  if (configured && artifact && configuredKey) {
    const bindingIsCurrent = () =>
      receiptIntact() &&
      mode === "request" &&
      selectedView === configured.routeView &&
      normalize(selected.nativeFilename) ===
        normalize(resolve(state.root, configured.action.sourceFilename)) &&
      artifact.source === configured.action.module.source &&
      session.views.get(configuredKey) === configured.artifactView;

    if (!bindingIsCurrent())
      return unprovedRouteLoad(
        filename,
        "The configured request loader binding no longer matches.",
      );

    if (!configured.bound) return configured.result;

    return withCheckedLoadArtifact(
      configured.result,
      session,
      configured.bound.routeSpecifier,
      bindingIsCurrent,
    );
  }

  const projectSources = await state.project.program.getSourceFileNames();

  if (!state.isActive() || session.project !== state.project)
    return unprovedRouteLoad(
      filename,
      "The route loader's checking session was disposed during source enumeration.",
    );

  const nativeMatches = projectSources.filter(
    (source) => normalize(source) === normalize(selected.nativeFilename),
  );

  if (nativeMatches.length !== 1)
    return unprovedRouteLoad(
      filename,
      "The native project does not contain one unique route source.",
    );

  const routeLoadCapture = checkingViewRouteLoadCapture(selectedView);

  if (!routeLoadCapture || routeLoadCapture.authoredSource !== selected.source)
    return unprovedRouteLoad(
      filename,
      "The checking view has no exact route-source projection capture.",
    );

  const result = await analyzeRouteLoadInProject(
    state.project,
    selected.filename,
    nativeMatches[0]!,
    selected.view.mapOffset,
    receiptIntact,
    routeLoadCapture,
  );

  if (!routeLoadCapture.projections.some((projection) => projection.routeMode === mode))
    return unprovedRouteLoad(
      filename,
      "The route source has no checking-view projection for this mode.",
    );

  if (!state.isActive() || session.project !== state.project)
    return unprovedRouteLoad(
      filename,
      "The route loader's checking session was disposed during analysis.",
    );

  if (!receiptIntact())
    return unprovedRouteLoad(
      filename,
      "The route loader's checking session or selected mode changed during analysis.",
    );

  if (!artifact || result.kind === "unproved") return result;
  if (
    result.kind !== "callable" ||
    normalize(result.value.sourceFile.fileName) !== normalize(selected.nativeFilename) ||
    result.value.sourceFile.text !== selectedView.source
  )
    return unprovedRouteLoad(
      filename,
      "The generated request importer requires the exact checked callable route.",
    );

  const importerPath = normalize(resolve(state.root, artifact.filename));
  const importers = state.sources.filter(
    (source) =>
      source.filename === artifact.filename || normalize(source.nativeFilename) === importerPath,
  );
  const [importer] = importers;
  if (importers.length !== 1 || !importer || importer.source !== artifact.source)
    return unprovedRouteLoad(
      filename,
      "The exact generated loader source is absent from the selected request checking session.",
    );

  const key = normalize(importer.nativeFilename);
  const importerView = session.views.get(key);
  const nativeImporters = projectSources.filter((source) => normalize(source) === key);
  if (
    nativeImporters.length !== 1 ||
    importerView !== importer.view ||
    importerView.source !== importer.source
  )
    return unprovedRouteLoad(
      filename,
      "The generated loader does not have one exact checked view.",
    );

  const bindingIsCurrent = () =>
    receiptIntact() &&
    session.views.get(key) === importerView &&
    importerView.source === importer.source;
  const bound = await bindNativeRouteLoadArtifactInProject(
    state.project,
    nativeImporters[0]!,
    importer.source,
    result.value,
    bindingIsCurrent,
  );
  if (!bindingIsCurrent())
    return unprovedRouteLoad(filename, "The generated load binding is no longer current.");
  if (bound.kind !== "bound") return unprovedRouteLoad(filename, bound.reason);

  return withCheckedLoadArtifact(result, session, bound.routeSpecifier, bindingIsCurrent);
}

/**
 * @internal Read an own entries declaration from the exact native Program for this route mode.
 * The callback is never invoked; declared row and source references remain tied to that live Program.
 * @param session The compiler-issued checking session or request-mode facade.
 * @param filename The authored route filename to locate in the session.
 * @param mode The actual request or static native view to query.
 * @returns Absent, declared, or unproved source-bound entries evidence.
 */
export async function analyzeCheckedRouteEntries(
  session: CheckingSession,
  filename: string,
  mode: RouteCheckingModeV1 = "request",
): Promise<CheckedRouteEntriesResult> {
  const modeSessions = checkedRouteModeSessions.get(session);

  if (modeSessions) {
    const selectedSession = modeSessions.get(mode);

    if (!selectedSession) return unprovedCheckedRouteEntries(filename);
    if (selectedSession !== session)
      return analyzeCheckedRouteEntries(selectedSession, filename, mode);
  }

  const state = checkedRouteSessions.get(session);

  if (!state || !state.isActive() || !state.project || session.project !== state.project)
    return unprovedCheckedRouteEntries(filename);

  const requestedPath = normalize(
    isAbsolute(filename) ? resolve(filename) : resolve(state.root, filename),
  );
  const candidates = state.sources.filter(
    (source) => source.filename === filename || normalize(source.nativeFilename) === requestedPath,
  );

  if (candidates.length !== 1) return unprovedCheckedRouteEntries(filename);

  const selected = candidates[0]!;
  const selectedView = session.views.get(normalize(selected.nativeFilename));

  if (!selectedView || selectedView !== selected.view) return unprovedCheckedRouteEntries(filename);

  const receiptIntact = () =>
    checkedRouteSessions.get(session) === state &&
    state.isActive() &&
    session.project === state.project &&
    session.views.get(normalize(selected.nativeFilename)) === selected.view &&
    routeReceiptSourceEligible(session, state, selected, mode);

  if (!receiptIntact()) return unprovedCheckedRouteEntries(filename);

  const projectSources = await state.project.program.getSourceFileNames();

  if (!state.isActive() || session.project !== state.project)
    return unprovedCheckedRouteEntries(filename);

  const nativeMatches = projectSources.filter(
    (source) => normalize(source) === normalize(selected.nativeFilename),
  );

  if (nativeMatches.length !== 1) return unprovedCheckedRouteEntries(filename);

  const routeLoadCapture = checkingViewRouteLoadCapture(selectedView);

  if (!routeLoadCapture || routeLoadCapture.authoredSource !== selected.source)
    return unprovedCheckedRouteEntries(filename);

  const result = await analyzeRouteEntriesInProject(
    state.project,
    selected.filename,
    nativeMatches[0]!,
    selected.view.mapOffset,
    receiptIntact,
    routeLoadCapture,
    mapCheckedRouteSourceSpan(state, normalize),
    mode,
  );

  return receiptIntact() ? result : unprovedCheckedRouteEntries(filename);
}

/**
 * Read one default route's own inputs declaration from its live native checking project.
 *
 * @internal The returned native symbols, types, and signature belong to this exact active session
 * and must be consumed before its `dispose()` method is called.
 * @param session The compiler-owned session that checked the route and optional importer.
 * @param filename The exact checked filename from the route declaration owner.
 * @param mode The request or static checking view that owns this route declaration.
 * @param artifactFilename The generated route-input importer in the same retained project, if any.
 * @returns Same-session native inputs evidence or its specific refusal reason.
 */
export async function analyzeCheckedRouteInputs(
  session: CheckingSession,
  filename: string,
  mode: RouteCheckingModeV1 = "request",
  artifactFilename?: string,
): Promise<CheckedRouteInputsResult> {
  const modeSessions = checkedRouteModeSessions.get(session);

  if (modeSessions) {
    const selectedSession = modeSessions.get(mode);

    if (!selectedSession)
      return unprovedCheckedRouteInputs(
        filename,
        "The selected route mode has no retained native checking session.",
      );
    if (selectedSession !== session)
      return analyzeCheckedRouteInputs(selectedSession, filename, mode, artifactFilename);
  }

  const state = checkedRouteSessions.get(session);

  if (!state || !state.isActive() || !state.project || session.project !== state.project)
    return unprovedCheckedRouteInputs(
      filename,
      "The route inputs require their live compiler checking session.",
    );

  const requestedPath = normalize(
    isAbsolute(filename) ? resolve(filename) : resolve(state.root, filename),
  );
  const candidates = state.sources.filter(
    (source) => source.filename === filename || normalize(source.nativeFilename) === requestedPath,
  );

  if (candidates.length !== 1)
    return unprovedCheckedRouteInputs(
      filename,
      "The route declaration does not resolve to one unique source in this checking session.",
    );

  const selected = candidates[0]!;
  const selectedView = session.views.get(normalize(selected.nativeFilename));

  if (!selectedView || selectedView !== selected.view)
    return unprovedCheckedRouteInputs(
      filename,
      "The route source is not owned by this checking session.",
    );

  const projectSources = await state.project.program.getSourceFileNames();

  if (!state.isActive() || session.project !== state.project)
    return unprovedCheckedRouteInputs(
      filename,
      "The route inputs checking session was disposed during source enumeration.",
    );

  const nativeMatches = projectSources.filter(
    (source) => normalize(source) === normalize(selected.nativeFilename),
  );

  if (nativeMatches.length !== 1)
    return unprovedCheckedRouteInputs(
      filename,
      "The native project does not contain one unique route source.",
    );

  const routeLoadCapture = checkingViewRouteLoadCapture(selectedView);

  if (!routeLoadCapture || routeLoadCapture.authoredSource !== selected.source)
    return unprovedCheckedRouteInputs(
      filename,
      "The checking view has no exact route-source projection capture.",
    );

  let artifactNativeFilename: string | undefined;
  let artifactExpectedSource: string | undefined;

  if (artifactFilename !== undefined) {
    const requestedArtifactPath = normalize(
      isAbsolute(artifactFilename)
        ? resolve(artifactFilename)
        : resolve(state.root, artifactFilename),
    );
    const artifactCandidates = state.sources.filter(
      (source) =>
        source.filename === artifactFilename ||
        normalize(source.nativeFilename) === requestedArtifactPath,
    );

    if (artifactCandidates.length !== 1)
      return unprovedCheckedRouteInputs(
        filename,
        "The route-input importer does not resolve to one unique source in this checking session.",
      );

    const artifact = artifactCandidates[0]!;
    const artifactView = session.views.get(normalize(artifact.nativeFilename));

    if (!artifactView || artifactView !== artifact.view || artifactView.source !== artifact.source)
      return unprovedCheckedRouteInputs(
        filename,
        "The route-input importer is not owned by this checking session.",
      );

    const nativeArtifactMatches = projectSources.filter(
      (source) => normalize(source) === normalize(artifact.nativeFilename),
    );

    if (nativeArtifactMatches.length !== 1)
      return unprovedCheckedRouteInputs(
        filename,
        "The native project does not contain one unique route-input importer.",
      );

    artifactNativeFilename = nativeArtifactMatches[0]!;
    artifactExpectedSource = artifact.source;
  }

  const result = await analyzeRouteInputsInProject(
    state.project,
    selected.filename,
    nativeMatches[0]!,
    artifactNativeFilename,
    artifactExpectedSource,
    selected.view.mapOffset,
    () => state.isActive() && session.project === state.project,
    routeLoadCapture,
    mapCheckedRouteSourceSpan(state, normalize),
    mode,
  );

  return state.isActive() && session.project === state.project
    ? result
    : unprovedCheckedRouteInputs(
        filename,
        "The route inputs checking session was disposed during native analysis.",
      );
}

function mapCheckedRouteSourceSpan(
  state: CheckedRouteSessionState,
  normalizePath: (filename: string) => string,
): RouteEntriesSourceSpanMapper {
  return (nativeFilename, span) => {
    const matches = state.sources.filter(
      (source) => normalizePath(source.nativeFilename) === normalizePath(nativeFilename),
    );

    if (matches.length > 1) return undefined;

    const source = matches[0];

    if (!source)
      return {
        filename: normalizePath(nativeFilename),
        span: Object.freeze({ ...span }),
      };

    const mapped = Object.freeze({
      start: source.view.mapOffset(span.start),
      end: source.view.mapOffset(span.end),
    });

    if (
      !Number.isSafeInteger(mapped.start) ||
      !Number.isSafeInteger(mapped.end) ||
      mapped.start < 0 ||
      mapped.end < mapped.start ||
      mapped.end > source.source.length
    )
      return undefined;

    return {
      filename: normalizePath(virtualPath(source.filename, state.root)),
      span: mapped,
    };
  };
}

class StaticEntriesBinding {
  readonly #session: CheckingSession;

  constructor(session: CheckingSession) {
    this.#session = session;
  }

  belongsTo(session: CheckingSession): boolean {
    return this.#session === session;
  }
}

/** @internal Live native ownership for one checked entries importer and authored member. */
export type CheckedStaticEntriesBinding = StaticEntriesBinding;

/** @internal Source projection retained alongside the live native owner; never runtime authority. */
export interface CheckedStaticEntriesProjectionV1 {
  readonly version: 1;
  readonly routeId: string;
  readonly routeFilename: string;
  readonly importerFilename: string;
  readonly routeNativeFilename: string;
  readonly importerNativeFilename: string;
  readonly routeSourceDigest: string;
  readonly importerSourceDigest: string;
  readonly declarationSpan: SourceSpan;
}

interface StaticEntriesBindingState {
  readonly session: CheckingSession;
  readonly project: Project;
  readonly origin: CheckedSourceOrigin;
  readonly routeView: CheckingView;
  readonly importerView: CheckingView;
  readonly routeSource: SourceFile;
  readonly importerSource: SourceFile;
  readonly routeAnalysis: ModuleAnalysis;
  readonly importerAnalysis: ModuleAnalysis;
  readonly routeFingerprint: string;
  readonly importerFingerprint: string;
  readonly member: NativeSymbol;
  readonly exported: NativeSymbol;
  readonly projection: CheckedStaticEntriesProjectionV1;
  loaded?: {
    readonly importer: object;
    readonly route: object;
    readonly configuration: object;
    readonly callback: () => unknown;
  };
}

const staticEntriesBindings = new WeakMap<CheckedStaticEntriesBinding, StaticEntriesBindingState>();

/** @internal Resolve the real generated export to its own authored member in one live static Program. */
export async function captureCheckedStaticEntriesBinding(
  session: CheckingSession,
  routeFilename: string,
  importerFilename: string,
): Promise<CheckedStaticEntriesBinding> {
  const selected = checkedRouteModeSession(session, "static");
  const state = checkedRouteSessions.get(session);
  const project = session.project;
  const origin = checkedSourceOrigin(session, session.result);

  if (
    selected !== session ||
    !state ||
    !state.isActive() ||
    !project ||
    state.project !== project ||
    !origin ||
    !origin.isActive() ||
    origin.session !== session ||
    origin.project !== project
  )
    throw new TypeError("Static entries require their actual active static checking session");

  const checked = await analyzeCheckedRouteEntries(session, routeFilename, "static");

  if (checked.kind !== "declared" || checked.value.mode !== "static")
    throw new TypeError("Static entries require the own checked declared callback");

  const routeInputs = origin.population.filter(
    (source) => normalize(source.nativeKey) === normalize(checked.value.sourceFile.fileName),
  );
  const importerInputs = origin.population.filter(
    (source) =>
      normalize(source.filename) === normalize(importerFilename) ||
      normalize(source.nativeKey) === normalize(importerFilename),
  );
  const routeInput = routeInputs[0];
  const importerInput = importerInputs[0];

  if (routeInputs.length !== 1 || importerInputs.length !== 1 || !routeInput || !importerInput)
    throw new TypeError(
      "The entries route and importer must each have one source in the captured Program",
    );

  const routeView = session.views.get(normalize(routeInput.nativeKey));
  const importerView = session.views.get(normalize(importerInput.nativeKey));
  const routeAnalysis = session.analyses.get(routeInput.filename);
  const importerAnalysis = session.analyses.get(importerInput.filename);
  const routeCapture = routeView ? checkingViewRouteLoadCapture(routeView) : undefined;
  const routeProjection =
    routeCapture?.projections.length === 1 ? routeCapture.projections[0] : undefined;
  const declarationSpan =
    routeProjection?.entriesDeclarations.length === 1
      ? routeProjection.entriesDeclarations[0]
      : undefined;

  if (
    !routeView ||
    !importerView ||
    !routeAnalysis ||
    !importerAnalysis ||
    !routeProjection ||
    !declarationSpan ||
    routeProjection.routeMode !== "static" ||
    !routeProjection.routeId ||
    checked.value.sourceFile.text !== routeView.source
  )
    throw new TypeError("The entries importer lost its checked route view or declaration");

  const importerSource = await project.program.getSourceFile(importerInput.nativeKey);

  if (!importerSource || importerSource.text !== importerView.source)
    throw new TypeError("The entries importer is not the retained native source");

  const imports = importerSource.statements.filter(isImportDeclaration);
  const variables = importerSource.statements.filter(isVariableStatement);
  const statement = variables[0];
  const declaration = statement?.declarationList.declarations[0];

  if (
    imports.length !== 1 ||
    variables.length !== 1 ||
    !statement ||
    statement.declarationList.declarations.length !== 1 ||
    !declaration ||
    !isIdentifier(declaration.name) ||
    declaration.name.text !== "entries" ||
    !declaration.initializer
  )
    throw new TypeError("The checked entries importer has no exact exported value");

  const initializer = isNonNullExpression(declaration.initializer)
    ? declaration.initializer.expression
    : declaration.initializer;

  if (
    !isPropertyAccessExpression(initializer) ||
    !isIdentifier(initializer.name) ||
    initializer.name.text !== "entries" ||
    !isIdentifier(initializer.expression)
  )
    throw new TypeError("The checked entries export does not read the original route member");

  const importDeclaration = imports[0];

  if (!importDeclaration || !isStringLiteral(importDeclaration.moduleSpecifier))
    throw new TypeError("The entries importer requires one literal native route import");

  const importClause = importDeclaration.importClause;
  const defaultImport = importClause?.name;

  if (
    !importClause ||
    importClause.phaseModifier === SyntaxKind.TypeKeyword ||
    importClause.namedBindings ||
    !defaultImport ||
    initializer.expression.text !== defaultImport.text
  )
    throw new TypeError("The entries value does not read the checked default import");

  const importedBinding = await project.checker.getSymbolAtLocation(initializer.expression);

  if (!importedBinding || !(importedBinding.flags & SymbolFlags.Alias))
    throw new TypeError("The entries route reference is not its native import alias");

  const defaultTarget = await project.checker.getAliasedSymbol(importedBinding);
  const defaultDeclarations = await Promise.all(
    defaultTarget.declarations.map((handle) => handle.resolve(project)),
  );

  if (!defaultDeclarations.includes(checked.value.exportAssignment))
    throw new TypeError(
      "The entries import alias does not resolve to the original own default route",
    );

  const moduleSymbol = await project.checker.getSymbolAtLocation(importerSource);
  const exported = moduleSymbol
    ? await project.checker.getMemberInModuleExports(moduleSymbol, "entries")
    : undefined;
  const member = await project.checker.getSymbolAtLocation(initializer.name);
  const importedModule = await project.checker.getSymbolAtLocation(
    importDeclaration.moduleSpecifier,
  );

  if (!exported || !member || !importedModule)
    throw new TypeError(
      "The entries importer has no resolved native export/member/module relationship",
    );

  const exportedDeclarations = await Promise.all(
    exported.declarations.map((handle) => handle.resolve(project)),
  );
  const memberDeclarations = await Promise.all(
    member.declarations.map((handle) => handle.resolve(project)),
  );
  const originalDeclarations = await Promise.all(
    checked.value.entriesMember.declarations.map((handle) => handle.resolve(project)),
  );
  const importedDeclarations = await Promise.all(
    importedModule.declarations.map((handle) => handle.resolve(project)),
  );

  if (
    !exportedDeclarations.includes(declaration) ||
    memberDeclarations.length === 0 ||
    memberDeclarations.length !== originalDeclarations.length ||
    memberDeclarations.some(
      (node) =>
        !node ||
        node.getSourceFile() !== checked.value.sourceFile ||
        !originalDeclarations.includes(node),
    ) ||
    !importedDeclarations.includes(checked.value.sourceFile)
  )
    throw new TypeError(
      "The emitted entries export does not resolve to its actual own native declaration",
    );

  if (
    !state.isActive() ||
    session.project !== project ||
    checkedSourceOrigin(session, session.result) !== origin ||
    !origin.isActive() ||
    session.views.get(normalize(routeInput.nativeKey)) !== routeView ||
    session.views.get(normalize(importerInput.nativeKey)) !== importerView
  )
    throw new TypeError("The entries checking owner changed during capture");

  const routeFingerprint = analysisFingerprint(routeAnalysis);
  const importerFingerprint = analysisFingerprint(importerAnalysis);

  if (routeFingerprint === undefined || importerFingerprint === undefined)
    throw new TypeError("The entries route or importer has no stable checked analysis fingerprint");

  const projection: CheckedStaticEntriesProjectionV1 = Object.freeze({
    version: 1,
    routeId: routeProjection.routeId,
    routeFilename: routeInput.filename,
    importerFilename: importerInput.filename,
    routeNativeFilename: routeInput.nativeKey,
    importerNativeFilename: importerInput.nativeKey,
    routeSourceDigest: routeInput.sourceDigest,
    importerSourceDigest: importerInput.sourceDigest,
    declarationSpan: Object.freeze({ start: declarationSpan.start, end: declarationSpan.end }),
  });
  const binding = new StaticEntriesBinding(session);
  Object.freeze(binding);

  staticEntriesBindings.set(binding, {
    session,
    project,
    origin,
    routeView,
    importerView,
    routeSource: checked.value.sourceFile,
    importerSource,
    routeAnalysis,
    importerAnalysis,
    routeFingerprint,
    importerFingerprint,
    member,
    exported,
    projection,
  });

  return binding;
}

/** @internal Read only the exact still-active native binding retained by the compiler owner. */
export function checkedStaticEntriesBindingProjection(
  session: CheckingSession,
  binding: CheckedStaticEntriesBinding,
): CheckedStaticEntriesProjectionV1 {
  const record = staticEntriesBindings.get(binding);

  if (
    !record ||
    !binding.belongsTo(session) ||
    record.session !== session ||
    !isCheckingSessionActive(session) ||
    session.project !== record.project ||
    !record.origin.isActive() ||
    checkedSourceOrigin(session, session.result) !== record.origin ||
    session.views.get(normalize(record.projection.routeNativeFilename)) !== record.routeView ||
    session.views.get(normalize(record.projection.importerNativeFilename)) !==
      record.importerView ||
    session.analyses.get(record.projection.routeFilename) !== record.routeAnalysis ||
    session.analyses.get(record.projection.importerFilename) !== record.importerAnalysis ||
    analysisFingerprint(record.routeAnalysis) !== record.routeFingerprint ||
    analysisFingerprint(record.importerAnalysis) !== record.importerFingerprint ||
    record.routeSource.text !== record.routeView.source ||
    record.importerSource.text !== record.importerView.source
  )
    throw new TypeError("The entries native session/source binding is inactive or changed");

  return record.projection;
}

/** @internal Preserve actual native source-owner identity across prepared emission capture. */
export function checkedStaticEntriesBindingOrigin(
  session: CheckingSession,
  binding: CheckedStaticEntriesBinding,
): CheckedSourceOrigin {
  checkedStaticEntriesBindingProjection(session, binding);

  const record = staticEntriesBindings.get(binding);

  if (!record) throw new TypeError("The entries binding has no native source owner");

  return record.origin;
}

/** @internal Join the actual loaded namespaces and own callback while their native session is live. */
export function assertCheckedStaticEntriesNamespaces(
  session: CheckingSession,
  binding: CheckedStaticEntriesBinding,
  source: {
    readonly routeImporterNamespace: object;
    readonly routeNamespace: object;
    readonly routeConfiguration: object;
    readonly entriesCallback: () => unknown;
  },
): void {
  checkedStaticEntriesBindingProjection(session, binding);

  const record = staticEntriesBindings.get(binding);
  const imported = Object.getOwnPropertyDescriptor(source.routeImporterNamespace, "entries");
  const route = Object.getOwnPropertyDescriptor(source.routeNamespace, "default");
  const own = Object.getOwnPropertyDescriptor(source.routeConfiguration, "entries");

  if (
    !record ||
    !imported ||
    !("value" in imported) ||
    imported.value !== source.entriesCallback ||
    !route ||
    !("value" in route) ||
    route.value !== source.routeConfiguration ||
    !own ||
    !("value" in own) ||
    own.value !== source.entriesCallback ||
    typeof source.entriesCallback !== "function"
  )
    throw new TypeError("The loaded entries namespaces do not retain the actual own callback");

  const loaded = record.loaded;

  if (
    loaded &&
    (loaded.importer !== source.routeImporterNamespace ||
      loaded.route !== source.routeNamespace ||
      loaded.configuration !== source.routeConfiguration ||
      loaded.callback !== source.entriesCallback)
  )
    throw new TypeError("The original loaded entries namespace or callback was replaced");

  record.loaded = Object.freeze({
    importer: source.routeImporterNamespace,
    route: source.routeNamespace,
    configuration: source.routeConfiguration,
    callback: source.entriesCallback,
  });
}

function unprovedCheckedRouteEntries(filename: string): CheckedRouteEntriesResult {
  return Object.freeze({
    kind: "unproved",
    filename,
    reason: "The route source has no authenticated native entries result in this session.",
    diagnostics: Object.freeze([]),
  });
}

function unprovedCheckedRouteInputs(filename: string, reason: string): CheckedRouteInputsResult {
  return Object.freeze({
    kind: "unproved",
    filename,
    reason,
    diagnostics: Object.freeze([]),
  });
}

function registerCheckedRouteSession(
  session: CheckingSession,
  project: Project | undefined,
  root: string,
  modules: readonly VirtualModule[],
  modulePaths: readonly string[],
  views: ReadonlyMap<string, CheckingView>,
  isActive: () => boolean,
  routeMode?: RouteCheckingModeV1,
  routePopulation?: RouteCheckingSelectionPopulation,
  routeAnalyses?: ReadonlyMap<string, RouteAnalysisResult>,
  configuredLoadBindings?: ReadonlyMap<string, ConfiguredLoadBinding>,
  staticRoutesWithoutEntries?: ReadonlySet<string>,
): void {
  const sources = modules.flatMap((module, index) => {
    const nativeFilename = modulePaths[index];
    const view = nativeFilename ? views.get(normalize(nativeFilename)) : undefined;

    return nativeFilename && view
      ? [{ filename: module.filename, nativeFilename, source: module.source, view }]
      : [];
  });

  checkedRouteSessions.set(
    session,
    Object.freeze({
      project,
      root,
      sources: Object.freeze(sources),
      ...(routeMode ? { routeMode } : {}),
      ...(routePopulation ? { routePopulation } : {}),
      ...(staticRoutesWithoutEntries ? { staticRoutesWithoutEntries } : {}),
      ...(routeAnalyses ? { routeAnalyses } : {}),
      ...(configuredLoadBindings ? { configuredLoadBindings } : {}),
      isActive,
    }),
  );
}

function generateCheckingPageDeclarations(
  modules: readonly VirtualModule[],
  root: string,
  staticRoutesWithoutEntries?: ReadonlySet<string>,
): ReturnType<typeof generatePageDeclarations> {
  const routePrefix = normalize(resolve(root, "src/routes")) + "/";
  const authoredPagePropsAliases = new Map<string, string>();

  for (const module of modules) {
    const filename = normalize(virtualPath(module.filename, root));

    if (!filename.startsWith(routePrefix) || basename(filename) !== "+page.tsx") continue;

    const capture = authoredDefaultPagePropsCapture(filename, module.source);
    if (capture.complete) authoredPagePropsAliases.set(filename, capture.alias);
  }

  return pageDeclarationsForSnapshot(
    modules,
    { root, authoredPagePropsAliases },
    staticRoutesWithoutEntries,
  );
}

interface BoundRouteCheckingSelection extends RouteCheckingSelectionV1 {
  readonly staticLoadInputsType?: string;
  readonly staticInputsType?: string;
}

interface RouteCheckingSelectionPopulation {
  readonly selections: readonly RouteCheckingSelectionV1[];
  readonly byFilename: ReadonlyMap<string, BoundRouteCheckingSelection>;
  readonly pagesByFilename: ReadonlyMap<string, ScannerPageForChecking>;
  readonly hasStatic: boolean;
}

interface ScannerPageForChecking {
  readonly filename: string;
  readonly routeId: string;
  readonly pattern: string;
  readonly routeIds: readonly string[];
  readonly routeSources: readonly { readonly filename: string; readonly routeId: string }[];
  readonly parameters: readonly string[];
}

interface ScannerRouteSegmentForChecking {
  readonly kind: string;
  readonly value: string;
}

interface ScannerRouteNodeForChecking {
  readonly id: string;
  readonly pattern: string;
  readonly segments: readonly ScannerRouteSegmentForChecking[];
  readonly files: { readonly route?: string; readonly page?: string };
  readonly children: readonly ScannerRouteNodeForChecking[];
}

function prepareRouteCheckingSelections(
  modules: readonly VirtualModule[],
  options: ProjectCheckingOptions,
  root: string,
): RouteCheckingSelectionPopulation | undefined {
  if (options.routeSelections === undefined) return undefined;
  if (options.routeSelections.length === 0)
    throw new Error("Route checking selections must not be empty.");

  const modulePaths = modules.map((module) => virtualPath(module.filename, root));
  const declarations = generateCheckingPageDeclarations(modules, root);
  const routeRoot = resolve(root, "src/routes");
  const routePrefix = normalize(routeRoot) + "/";
  const routeSourcePaths = modulePaths.filter((filename) =>
    normalize(filename).startsWith(routePrefix),
  );
  const manifest = scanRouteFiles(routeRoot, routeSourcePaths);
  const scannerPages = new Map<string, readonly string[]>();
  const pagesByFilename = new Map<string, ScannerPageForChecking>();
  const scannerRouteFiles = new Map<
    string,
    { readonly routeId: string; readonly pattern: string; readonly ownsPage: boolean }
  >();
  const visit = (
    node: ScannerRouteNodeForChecking,
    ancestors: readonly string[],
    routeSources: readonly { readonly filename: string; readonly routeId: string }[],
  ): void => {
    const nextAncestors = [...ancestors, node.id];
    const ownRouteSource = node.files.route
      ? Object.freeze({ filename: normalize(node.files.route), routeId: node.id })
      : undefined;
    const nextRouteSources = ownRouteSource ? [...routeSources, ownRouteSource] : routeSources;

    if (node.files.page) {
      const filename = normalize(node.files.page);
      scannerPages.set(node.id, Object.freeze(nextAncestors));
      pagesByFilename.set(
        filename,
        Object.freeze({
          filename,
          routeId: node.id,
          pattern: node.pattern,
          routeIds: Object.freeze(nextAncestors),
          routeSources: Object.freeze([...nextRouteSources]),
          parameters: Object.freeze(
            node.segments
              .filter((segment) => segment.kind !== "static")
              .map((segment) => segment.value),
          ),
        }),
      );
    }
    if (node.files.route)
      scannerRouteFiles.set(normalize(node.files.route), {
        routeId: node.id,
        pattern: node.pattern,
        ownsPage: node.files.page !== undefined,
      });

    for (const child of node.children) visit(child, nextAncestors, nextRouteSources);
  };

  visit(manifest.root as ScannerRouteNodeForChecking, [], []);

  const pageInputs = declarations.staticPageInputs;
  const byFilename = new Map<string, BoundRouteCheckingSelection>();
  const seenRouteIds = new Set<string>();
  let hasStatic = false;

  for (const selection of options.routeSelections) {
    if (!selection.filename || !selection.routeId || !selection.pattern)
      throw new Error("Each route checking selection requires a filename, route ID, and pattern.");

    const filename = normalize(virtualPath(selection.filename, root));
    const route = scannerRouteFiles.get(filename);
    const pageRouteFile = declarations.routeFiles.get(filename);

    if (
      !modulePaths.some((modulePath) => normalize(modulePath) === filename) ||
      !route ||
      !pageRouteFile
    )
      throw new Error(
        "A route checking selection does not identify one scanned route source: " +
          selection.filename,
      );
    if (route.routeId !== selection.routeId || route.pattern !== selection.pattern)
      throw new Error(
        "A route checking selection disagrees with the scanner route identity: " +
          selection.filename,
      );
    if (pageRouteFile.routeId !== route.routeId || pageRouteFile.pattern !== route.pattern)
      throw new Error(
        "Generated route declaration metadata disagrees with the scanner: " + selection.filename,
      );
    if (byFilename.has(filename) || seenRouteIds.has(route.routeId))
      throw new Error(
        "Route checking selections contain a duplicate route source or route ID: " +
          selection.filename,
      );
    seenRouteIds.add(route.routeId);

    const modes = [...selection.modes];
    if (
      modes.length === 0 ||
      new Set(modes).size !== modes.length ||
      modes.some((mode) => mode !== "request" && mode !== "static")
    )
      throw new Error("A route checking selection must contain unique request/static modes.");

    let matchedPageRouteIds = selection.matchedPageRouteIds;

    if (matchedPageRouteIds !== undefined && !modes.includes("static"))
      throw new Error("Matched page route IDs require a static route checking mode.");

    if (matchedPageRouteIds === undefined && route.ownsPage && modes.includes("static"))
      matchedPageRouteIds = [route.routeId];

    if (matchedPageRouteIds !== undefined) {
      const uniquePages = new Set<string>();

      for (const pageRouteId of matchedPageRouteIds) {
        const ancestors = scannerPages.get(pageRouteId);

        if (!ancestors || !ancestors.includes(route.routeId))
          throw new Error(
            "A matched page route ID is not a scanner page below its selected route: " +
              pageRouteId,
          );
        if (uniquePages.has(pageRouteId))
          throw new Error(
            "A route checking selection contains a duplicate matched page route ID: " + pageRouteId,
          );
        uniquePages.add(pageRouteId);
      }
    }

    const aliases = (matchedPageRouteIds ?? [])
      .map((pageRouteId) => pageInputs.get(pageRouteId))
      .filter((alias): alias is string => alias !== undefined);

    if (aliases.some((alias) => !/^[$A-Z_a-z][$\w]*$/u.test(alias)))
      throw new Error("A generated StaticPage input alias is not a local type identifier.");

    const uniqueAliases = [...new Set(aliases)];
    const staticLoadInputsType =
      uniqueAliases.length > 0
        ? uniqueAliases.join(" | ")
        : 'import("hesperia/routing").Route.StaticInputs';
    const staticInputsType = pageRouteFile.staticInputsType;

    if (!/^[$A-Z_a-z][$\w]*$/u.test(staticInputsType))
      throw new Error("A generated route entries input alias is not a local type identifier.");
    if (modes.includes("static")) hasStatic = true;

    const normalizedSelection: RouteCheckingSelectionV1 = Object.freeze({
      filename,
      routeId: route.routeId,
      pattern: route.pattern,
      modes: Object.freeze(modes),
      ...(matchedPageRouteIds !== undefined
        ? { matchedPageRouteIds: Object.freeze([...matchedPageRouteIds]) }
        : {}),
    });
    byFilename.set(
      filename,
      Object.freeze({ ...normalizedSelection, staticLoadInputsType, staticInputsType }),
    );
  }

  return Object.freeze({
    selections: Object.freeze(
      [...byFilename.values()].map(({ filename, routeId, pattern, modes, matchedPageRouteIds }) =>
        Object.freeze({
          filename,
          routeId,
          pattern,
          modes,
          ...(matchedPageRouteIds ? { matchedPageRouteIds } : {}),
        }),
      ),
    ),
    byFilename,
    pagesByFilename,
    hasStatic,
  });
}

const checkingCancellationRequests = new WeakMap<ProjectCheckingOptions, AbortSignal>();

/** @internal Bind cancellation to one actual Tooling checker options object. */
export function requestCheckingCancellation<T extends ProjectCheckingOptions>(
  options: T,
  signal: AbortSignal | undefined,
): T {
  if (signal) checkingCancellationRequests.set(options, signal);
  return options;
}

/**
 * Keep the same checking views and TypeScript snapshot available for editor operations.
 *
 * The returned project's async TypeScript services remain usable until `dispose` is awaited.
 *
 * @param modules Authored modules checked together in one project snapshot.
 * @param options Root, auxiliary files, and checking behavior for the project.
 * @returns A promise for the checking session after its diagnostics and component prop metadata
 * have been queried.
 */
export function openCheckingProject(
  modules: readonly VirtualModule[],
  options: ProjectCheckingOptions = {},
): Promise<CheckingSession> {
  return openProjectCheckingSession(modules, options);
}

interface DiscoveredPageLoader {
  routeId: string;
  route: string;
  digest: string;
  artifact: string;
  source: string;
  specifier: string;
}

/** @internal Snapshot the scanner and native import identities while discovery owns its Project. */
export async function captureOrdinaryPageDiscovery(
  session: CheckingSession,
  dispatcher: VirtualModule,
  resolver: ModuleResolver,
  isCurrent: () => boolean,
) {
  const state = checkedRouteSessions.get(session);
  const project = state?.project;
  const active = () =>
    isCurrent() &&
    state?.isActive() === true &&
    checkedRouteSessions.get(session) === state &&
    session.project === project &&
    checkedSessionModuleResolver(session) === resolver;

  if (
    !state ||
    !project ||
    !active() ||
    !ordinaryNativeDiscoverySessions.has(session) ||
    state.routeMode === "static" ||
    state.routePopulation?.hasStatic
  )
    throw new TypeError("Configured discovery requires its original ordinary request Project");

  const root = state.root;
  const dispatcherPath = resolve(root, ".hesperia/generated/server-request.ts");
  if (normalize(virtualPath(dispatcher.filename, root)) !== normalize(dispatcherPath))
    throw new TypeError("Configured discovery changed its ordinary dispatcher root");

  const sources = new Map(
    state.sources.map((source) => [normalize(source.nativeFilename), source]),
  );
  if (sources.size !== state.sources.length)
    throw new TypeError("Configured discovery has ambiguous native source identities");
  const checkedFile = async (filename: string) => {
    if (!active()) throw new TypeError("Configured discovery lost its live Project");
    const row = sources.get(normalize(filename));
    const file = row && (await project.program.getSourceFile(row.nativeFilename));
    if (
      !active() ||
      !row ||
      !file ||
      file.text !== row.view.source ||
      session.views.get(normalize(row.nativeFilename)) !== row.view
    )
      throw new TypeError("Configured discovery lost a checked source: " + filename);
    return { row, file };
  };
  const entry = await checkedFile(dispatcherPath);
  if (entry.row.source !== dispatcher.source)
    throw new TypeError("Configured discovery lost its prepared dispatcher bytes");
  const { pages: arms, first } = checkedNativeDiscoveryDispatch(entry.file);
  const firstComposition =
    first &&
    resolve(
      root,
      ".hesperia/generated/route-compositions",
      createHash("sha256")
        .update(JSON.stringify([first.view, first.routeId]))
        .digest("hex")
        .slice(0, 24) + ".ts",
    );
  if (!arms.size)
    return { root, dispatcher: normalize(dispatcherPath), firstComposition, pages: [] };
  const actions = await checkedNativePageLoadActionRows(project, entry.file, active);
  if (!active()) throw new TypeError("Configured discovery lost its Page loader programs");

  type Ancestor = { readonly routeId: string; readonly filename: string };
  const scannerPages = new Map<string, { filename: string; ancestors: readonly Ancestor[] }>();
  if (state.routePopulation) {
    for (const page of state.routePopulation.pagesByFilename.values())
      scannerPages.set(page.routeId, { filename: page.filename, ancestors: page.routeSources });
  } else {
    const routeRoot = resolve(root, "src/routes");
    const routePrefix = normalize(routeRoot) + "/";
    const manifest = scanRouteFiles(
      routeRoot,
      state.sources
        .map((source) => source.nativeFilename)
        .filter((filename) => normalize(filename).startsWith(routePrefix)),
    );
    const pending: { node: typeof manifest.root; ancestors: readonly Ancestor[] }[] = [
      { node: manifest.root, ancestors: [] },
    ];

    for (const { node, ancestors } of pending) {
      const ancestry = node.files.route
        ? [...ancestors, { routeId: node.id, filename: node.files.route }]
        : ancestors;
      for (const child of node.children) pending.push({ node: child, ancestors: ancestry });
      if (node.files.page)
        scannerPages.set(node.id, { filename: node.files.page, ancestors: ancestry });
    }
  }

  const pages: {
    routeId: string;
    composition: string;
    compositionSpecifier: string;
    page: string;
    source: string;
    pageSpecifier: string;
    actions: DiscoveredPageLoader[];
  }[] = [];
  for (const [routeId, literal] of arms) {
    const scanned = scannerPages.get(routeId);
    if (!scanned) throw new TypeError("Configured discovery selected a foreign Page: " + routeId);
    const filename = scanned.filename;
    const token = createHash("sha256")
      .update(JSON.stringify(["page", routeId]))
      .digest("hex")
      .slice(0, 24);
    const composition = resolve(root, ".hesperia/generated/route-compositions", token + ".ts");
    const compositionFile = await checkedFile(composition);
    const pageFile = await checkedFile(filename);
    const selectedImport = compositionFile.file.statements
      .filter(isImportDeclaration)
      .find((statement) => statement.importClause?.name?.text === "Page")?.moduleSpecifier;
    if (!selectedImport || !isStringLiteral(selectedImport))
      throw new TypeError("Configured discovery lost the selected Page import literal");
    const pageSpecifier = selectedImport.text;
    await assertNativePageDefaultImport(
      project,
      compositionFile.file,
      literal,
      pageFile.file,
      pageSpecifier,
      active,
    );
    const program = actions.get(routeId);
    if (!program || !active())
      throw new TypeError("Configured discovery lost its Page action row: " + routeId);
    const loaders: DiscoveredPageLoader[] = [];
    let previous = -1;
    for (const action of program) {
      const index = scanned.ancestors.findIndex((ancestor) => ancestor.routeId === action.routeId);
      if (index <= previous)
        throw new TypeError("Configured discovery changed scanner loader order");
      previous = index;
      const ancestor = scanned.ancestors[index]!;
      const imports = entry.file.statements.filter(isImportDeclaration).filter((statement) => {
        const named = statement.importClause?.namedBindings;
        return (
          named &&
          isNamedImports(named) &&
          named.elements.some(
            (element) =>
              !element.isTypeOnly &&
              element.name.text === action.load.text &&
              (element.propertyName ?? element.name).text === "routeLoad",
          )
        );
      });
      const imported = imports[0]?.moduleSpecifier;
      if (
        imports.length !== 1 ||
        !imported ||
        !isStringLiteral(imported) ||
        !imported.text.startsWith(".")
      )
        throw new TypeError("Configured discovery lost its checked loader import");
      const artifact = await checkedFile(resolve(dirname(dispatcherPath), imported.text));
      const authored = await checkedFile(ancestor.filename);
      const symbol = await project.checker.getSymbolAtLocation(artifact.file);
      const exported =
        symbol && (await project.checker.getMemberInModuleExports(symbol, "routeLoad"));
      if (!active() || !exported)
        throw new TypeError("Configured discovery lost its routeLoad export");
      await assertNativePageLoadAction(
        project,
        action.load,
        imported.text,
        artifact.file,
        exported,
        active,
      );
      loaders.push({
        routeId: action.routeId,
        route: normalize(ancestor.filename),
        digest: "sha256-" + createHash("sha256").update(authored.row.source).digest("hex"),
        artifact: normalize(artifact.row.nativeFilename),
        source: artifact.row.source,
        specifier: imported.text,
      });
    }
    pages.push({
      routeId,
      composition: normalize(composition),
      compositionSpecifier: literal.text,
      page: normalize(filename),
      source: pageFile.row.source,
      pageSpecifier,
      actions: loaders,
    });
  }
  return { root, dispatcher: normalize(dispatcherPath), firstComposition, pages };
}

/** @internal Freeze selected final source before the original options are consumed. */
export function snapshotConfiguredNativeDispatch(
  selection: ConfiguredNativePageDispatch,
): ConfiguredNativePageDispatch {
  const { dispatcher, pages } = selection;
  return Object.freeze({
    dispatcher: Object.freeze({ filename: dispatcher.filename, source: dispatcher.source }),
    pages: Object.freeze(
      pages.map(({ routeId, composition, page, pageSpecifier, compositionSpecifier, actions }) =>
        Object.freeze({
          routeId,
          composition: Object.freeze({
            filename: composition.filename,
            source: composition.source,
          }),
          page: Object.freeze({ filename: page.filename, source: page.source }),
          pageSpecifier,
          compositionSpecifier,
          actions: Object.freeze(
            actions.map((action) =>
              Object.freeze({
                ...action,
                module: Object.freeze({
                  filename: action.module.filename,
                  source: action.module.source,
                }),
              }),
            ),
          ),
        }),
      ),
    ),
  });
}

/** @internal Enter final checking only from the sealed ordinary discovery continuation. */
export function openVerifiedConfiguredNativeProject(
  modules: readonly VirtualModule[],
  options: ProjectCheckingOptions,
  selection: ConfiguredNativePageDispatch,
): Promise<CheckingSession> {
  if (
    options.browserTarget !== false ||
    !options.resolution ||
    options.renderTarget === "resume" ||
    targetFor(options).kind === "terminal-cli"
  )
    throw new TypeError(
      "Configured Page imports require the final native request checking options",
    );

  return openProjectCheckingSession(modules, options, selection);
}

function openProjectCheckingSession(
  modules: readonly VirtualModule[],
  options: ProjectCheckingOptions,
  configuredDispatch?: ConfiguredNativePageDispatch,
): Promise<CheckingSession> {
  const captured = captureCheckingModules(modules);
  const selectedModules = captured?.modules ?? modules;
  const root = resolve(options.root ?? process.cwd());
  const population = prepareRouteCheckingSelections(selectedModules, options, root);
  const preparedOptions = population
    ? Object.freeze({ ...options, routeSelections: population.selections })
    : options;

  if (configuredDispatch && population?.hasStatic)
    throw new TypeError(
      "Ordinary configured Page imports cannot select a STATIC checking population",
    );

  if (preparedOptions !== options)
    requestCheckingCancellation(preparedOptions, checkingCancellationRequests.get(options));
  if (hasRequestedTypingEvidenceCapture(options)) requestTypingEvidenceCapture(preparedOptions);

  if (!population?.hasStatic)
    return createCheckingSession(
      selectedModules,
      preparedOptions,
      captured,
      population ? "request" : undefined,
      population,
      checkedRouteGuardRequests.get(options),
      configuredDispatch,
    );

  return createRouteModeCheckingSession(
    snapshotVirtualModules(selectedModules),
    preparedOptions,
    captured,
    population,
  );
}

async function createRouteModeCheckingSession(
  modules: readonly VirtualModule[],
  options: ProjectCheckingOptions,
  captured: CapturedCheckingModules | undefined,
  population: RouteCheckingSelectionPopulation,
): Promise<CheckingSession> {
  const requestSession = await createCheckingSession(
    modules,
    options,
    captured,
    "request",
    population,
  );

  try {
    const staticSession = await createCheckingSession(
      modules,
      options,
      captured,
      "static",
      population,
    );

    return combineRouteModeCheckingSessions(requestSession, staticSession);
  } catch (error) {
    try {
      await requestSession.dispose();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "Static route checking and request-session cleanup failed",
        {
          cause: error,
        },
      );
    }

    throw error;
  }
}

function combineRouteModeCheckingSessions(
  requestSession: CheckingSession,
  staticSession: CheckingSession,
): CheckingSession {
  const modes = new Map<RouteCheckingModeV1, CheckingSession>([
    ["request", requestSession],
    ["static", staticSession],
  ]);
  const requestState = checkedRouteSessions.get(requestSession);
  const staticState = checkedRouteSessions.get(staticSession);
  const requestWasActive = requestState?.isActive;
  const staticWasActive = staticState?.isActive;

  if (requestState)
    checkedRouteSessions.set(
      requestSession,
      Object.freeze({
        ...requestState,
        isActive: () =>
          requestState.project === requestSession.project &&
          staticState?.project === staticSession.project &&
          requestWasActive?.() === true &&
          staticWasActive?.() === true,
      }),
    );

  checkedRouteModeSessions.set(requestSession, modes);
  additionalCheckingSessions.set(requestSession, Object.freeze([staticSession]));

  return requestSession;
}

/**
 * @internal Return the actual child result for one mode without issuing a new source origin.
 * @param session The compiler-issued checking session.
 * @param mode The request or static mode whose native result is required.
 * @returns That child Program result, or undefined when the session has no such mode.
 */
export function checkedRouteModeResult(
  session: CheckingSession,
  mode: RouteCheckingModeV1,
): ProjectCheckingResult | undefined {
  const modes = checkedRouteModeSessions.get(session);
  const selected = modes?.get(mode);

  return selected?.result ?? (!modes && mode === "request" ? session.result : undefined);
}

/**
 * @internal Return the exact native child session for one route checking mode.
 * A returned session remains owned and disposed by the original session returned from
 * `openCheckingProject`; this accessor never creates a facade or assumes disposal ownership.
 * @param session Primary checking session or an actual child session.
 * @param mode Native request or static checking mode.
 * @returns The active compiler-owned session for that mode, or undefined when it was not opened.
 */
export function checkedRouteModeSession(
  session: CheckingSession,
  mode: RouteCheckingModeV1,
): CheckingSession | undefined {
  const ownerState = checkedRouteSessions.get(session);

  if (!ownerState || !ownerState.isActive() || ownerState.project !== session.project)
    return undefined;

  const modes = checkedRouteModeSessions.get(session);
  const selected = modes?.get(mode);

  if (selected) {
    const selectedState = checkedRouteSessions.get(selected);

    return selectedState && selectedState.isActive() && selectedState.project === selected.project
      ? selected
      : undefined;
  }

  return ownerState.routeMode === mode ? session : undefined;
}

/**
 * @internal Read one selected static page's scanner and native type dimensions.
 * The page props, scanner ancestry and route entries must all belong to the same live static
 * CheckingSession. The returned native references are non-enumerable and expire at disposal.
 * @param session Primary checking session or its actual static child.
 * @param filename Authored or normalized absolute +page.tsx filename.
 * @returns Serializable scanner/type observations with live native references, or an unproved reason.
 */
export async function analyzeCheckedStaticPageDimensions(
  session: CheckingSession,
  filename: string,
): Promise<CheckedStaticPageDimensionsResult> {
  const unproved = (reason: string): CheckedStaticPageDimensionsResult =>
    Object.freeze({ kind: "unproved", filename, reason });
  const staticSession = checkedRouteModeSession(session, "static");

  if (!staticSession)
    return unproved("The checking owner has no active static-mode native session.");

  const ownerState = checkedRouteSessions.get(session);
  const state = checkedRouteSessions.get(staticSession);

  if (
    !ownerState ||
    !ownerState.isActive() ||
    ownerState.project !== session.project ||
    !state ||
    state.routeMode !== "static" ||
    !state.isActive() ||
    !state.project ||
    staticSession.project !== state.project ||
    !state.routePopulation?.hasStatic
  )
    return unproved(
      "Static page dimensions require the active scanner-bound static checking session.",
    );

  const requestedPath = normalize(
    isAbsolute(filename) ? resolve(filename) : resolve(state.root, filename),
  );
  const candidates = state.sources.filter(
    (source) => source.filename === filename || normalize(source.nativeFilename) === requestedPath,
  );

  if (candidates.length !== 1)
    return unproved(
      "The page filename does not resolve to one unique source in this static session.",
    );

  const selected = candidates[0]!;
  const nativeFilename = normalize(selected.nativeFilename);
  const scannerPage = state.routePopulation.pagesByFilename.get(nativeFilename);
  const pageView = staticSession.views.get(nativeFilename);

  if (
    !scannerPage ||
    scannerPage.filename !== nativeFilename ||
    scannerPage.routeId.length === 0 ||
    !pageView ||
    pageView !== selected.view ||
    pageView.source.length === 0
  )
    return unproved("The page is not one exact scanner-owned +page source in this static session.");

  let nativeSources: readonly string[];

  try {
    nativeSources = await state.project.program.getSourceFileNames();
  } catch (error) {
    if (!ownerState.isActive() || !state.isActive())
      return unproved("The static page session was disposed during source enumeration.");

    throw error;
  }

  const nativeMatches = nativeSources.filter((source) => normalize(source) === nativeFilename);

  if (
    !ownerState.isActive() ||
    !state.isActive() ||
    staticSession.project !== state.project ||
    nativeMatches.length !== 1
  )
    return unproved("The active static Program does not contain one unique page source.");

  if (scannerPage.routeSources.length === 0)
    return unproved(
      "The selected static page has no scanner route source to establish entry absence.",
    );

  for (const route of scannerPage.routeSources) {
    const selection = state.routePopulation.byFilename.get(route.filename);

    if (
      !selection ||
      selection.routeId !== route.routeId ||
      !scannerPage.routeIds.includes(route.routeId) ||
      !selection.modes.includes("static") ||
      !selection.matchedPageRouteIds?.includes(scannerPage.routeId)
    )
      return unproved(
        "A scanner route source in the page ancestry was not selected for this static page.",
      );
  }

  const routeEntries: Extract<
    CheckedRouteEntriesResult,
    { readonly kind: "absent" | "declared" }
  >[] = [];

  for (const route of scannerPage.routeSources) {
    if (!ownerState.isActive() || !state.isActive())
      return unproved("The static page session was disposed during route-chain analysis.");

    const entries = await analyzeCheckedRouteEntries(staticSession, route.filename, "static");

    if (!ownerState.isActive() || !state.isActive())
      return unproved("The static page session was disposed during route-chain analysis.");
    if (entries.kind === "unproved")
      return unproved("A route-chain entries declaration is unproved: " + entries.reason);
    if (entries.kind === "declared" && entries.value.mode !== "static")
      return unproved("A route-chain entries result came from a different native checking mode.");

    routeEntries.push(entries);
  }

  const pageProps = await analyzeStaticPagePropsInProject(
    state.project,
    selected.filename,
    nativeFilename,
    selected.source,
    scannerPage.pattern,
    scannerPage.parameters,
    mapCheckedRouteSourceSpan(state, normalize),
    () =>
      ownerState.isActive() &&
      ownerState.project === session.project &&
      state.isActive() &&
      staticSession.project === state.project,
  );

  if (pageProps.kind === "unproved") return unproved(pageProps.reason);

  const noSearchFields = Object.freeze({
    kind: "closed" as const,
    fields: Object.freeze([]),
  });
  const searchShapes = routeEntries.map((entry) =>
    entry.kind === "absent" ? noSearchFields : entry.value.dimensions.search,
  );
  const search = mergeStaticRowShapes(searchShapes);
  const entryState = routeEntries.some((entry) => entry.kind === "declared")
    ? "declared"
    : "absent";
  const native: CheckedNativeStaticPageDimensions = Object.freeze({
    session: staticSession,
    project: state.project,
    pageSource: pageProps.native.sourceFile,
    pageView,
    pageProps: pageProps.native,
    routeEntries: Object.freeze(routeEntries),
  });
  const output: Extract<CheckedStaticPageDimensionsResult, { readonly kind: "proved" }> = {
    kind: "proved",
    filename: selected.filename,
    routeId: scannerPage.routeId,
    pattern: scannerPage.pattern,
    parameters: scannerPage.parameters,
    entryState,
    params: pageProps.params,
    search,
    inputs: pageProps.inputs,
    native,
  };

  Object.defineProperty(output, "native", {
    value: native,
    enumerable: false,
    configurable: false,
    writable: false,
  });

  if (
    !ownerState.isActive() ||
    ownerState.project !== session.project ||
    !state.isActive() ||
    staticSession.project !== state.project ||
    native.session !== staticSession ||
    native.project !== state.project
  )
    return unproved("The static page session changed while native dimensions were being captured.");

  return Object.freeze(output);
}

/** One-shot diagnostics copy; it is not a live native source-origin token. */
function combineProjectCheckingResults(
  primary: ProjectCheckingResult,
  secondary: ProjectCheckingResult,
): ProjectCheckingResult {
  const modules = new Map<string, { filename: string; diagnostics: CompilerDiagnostic[] }>();
  const seenModules = new Map<string, Set<string>>();

  for (const result of [primary, secondary])
    for (const module of result.modules) {
      const entry = modules.get(module.filename) ?? {
        filename: module.filename,
        diagnostics: [],
      };
      const seen = seenModules.get(module.filename) ?? new Set<string>();

      for (const diagnostic of module.diagnostics) {
        const key = JSON.stringify([
          diagnostic.code,
          diagnostic.severity,
          diagnostic.message,
          diagnostic.span?.start,
          diagnostic.span?.end,
        ]);

        if (seen.has(key)) continue;
        seen.add(key);
        entry.diagnostics.push(diagnostic);
      }

      seenModules.set(module.filename, seen);
      modules.set(module.filename, entry);
    }

  const diagnostics = [primary, secondary].flatMap((result) => result.diagnostics);

  return {
    diagnostics,
    modules: [...modules.values()].map((module) => ({
      filename: module.filename,
      diagnostics: module.diagnostics,
    })),
    checkingInputs: primary.checkingInputs,
    snapshotId: primary.snapshotId,
  };
}

async function createCheckingSession(
  modules: readonly VirtualModule[],
  options: ProjectCheckingOptions,
  captured: CapturedCheckingModules | undefined,
  routeSessionMode?: RouteCheckingModeV1,
  routePopulation?: RouteCheckingSelectionPopulation,
  guardRequest?: true | CheckingSession,
  configuredDispatch?: ConfiguredNativePageDispatch,
): Promise<CheckingSession> {
  const signal = checkingCancellationRequests.get(options);

  signal?.throwIfAborted();

  const captureTypingEvidence = hasRequestedTypingEvidenceCapture(options);
  const configuredPages = configuredDispatch?.pages;
  const configuredResolver = configuredDispatch ? options.resolution : undefined;

  if (captureTypingEvidence) {
    modules = snapshotVirtualModules(modules);
    options = snapshotProjectCheckingOptions(options);
  }

  const terminalCli = targetFor(options).kind === "terminal-cli";
  const targetDiagnostics = terminalOptionDiagnostics(options);
  const root = resolve(options.root ?? process.cwd());
  const population = nativePopulation(captured, root);
  const typingHost = captureTypingEvidence ? new TypingHostObservationRecorder() : undefined;
  const files = new Map<string, string>();
  const resolution =
    options.resolution ??
    (options.browserTarget === true || options.resolutionOverrides !== undefined
      ? new ModuleResolver(
          root,
          new Map(modules.map((module) => [module.filename, module.source])),
          "production",
          options.resolutionOverrides?.browser,
        )
      : undefined);
  const browserTarget = options.browserTarget === true;
  const capabilityDiagnostics = browserTarget
    ? analyzeBrowserCapabilities(modules, root, resolution)
    : [];
  const analyses = new Map<string, ModuleAnalysis>();
  const modulePaths = modules.map((module) => virtualPath(module.filename, root));
  const modulePathKeys = new Set(modulePaths.map(normalize));
  const checkingRootPaths = (options.checkingRoots ?? [])
    .map((module) => virtualPath(module.filename, root))
    .filter((filename) => !modulePathKeys.has(normalize(filename)));
  const absoluteModules = modules.map((module, index) => ({
    ...module,
    filename: modulePaths[index]!,
  }));
  const reusedBrowserGuards =
    guardRequest && guardRequest !== true
      ? readPairedBrowserGuardAnalyses(guardRequest, absoluteModules)
      : undefined;
  const issueGuards =
    guardRequest === true &&
    !terminalCli &&
    resolution?.activeConditions.includes("browser") === true;
  const {
    plans: routePlans,
    diagnostics: routeDiagnostics,
    analyses: routeAnalyses,
    requestScan,
    routesWithoutEntries,
  } = planCheckingRoutes(absoluteModules, root, resolution, issueGuards, reusedBrowserGuards);
  const selectedWithoutEntries = routePopulation?.hasStatic
    ? new Set(
        routesWithoutEntries.filter((filename) =>
          routePopulation.byFilename.get(filename)?.modes.includes("static"),
        ),
      )
    : undefined;
  const pageDeclarations = generateCheckingPageDeclarations(modules, root, selectedWithoutEntries);
  const pageDeclarationPath = normalize(virtualPath(pageDeclarations.declaration.filename, root));
  const needsGuardProof = routePlans.some((plan) => plan.needsGlobalProof);
  const nativeExecutableSelection =
    typingHost || needsGuardProof ? captureNativeExecutableSelection() : undefined;
  const capturedGuardSources = needsGuardProof ? resolution?.capturedSources : undefined;

  for (const source of capturedGuardSources ?? resolution?.capturedSources ?? [])
    files.set(normalize(source.filename), source.source);

  for (const manifest of resolution?.capturedManifests ?? [])
    files.set(normalize(manifest.filename), manifest.source);

  const viewDiagnostics = new Map<string, readonly CompilerDiagnostic[]>();
  const viewOffsets = new Map<string, (offset: number) => number>();
  const views = new Map<string, CheckingView>();
  const projectedPageLoaderViews = new Set<CheckingView>();
  const verifiedPageLoaderViews = new Map<CheckingView, Node | undefined>();
  const rejectedPageLoaderViews = new Set<CheckingView>();
  const configuredPagePaths = new Set(
    configuredPages?.map(({ page }) => normalize(virtualPath(page.filename, root))),
  );

  if (configuredPages && configuredPagePaths.size !== configuredPages.length)
    throw new TypeError("The configured native Page selection contains duplicate Pages");

  const ordinaryRoutePopulation =
    routeSessionMode === "request" &&
    !browserTarget &&
    !terminalCli &&
    options.renderTarget !== "resume" &&
    !routePopulation?.hasStatic
      ? routePopulation
      : undefined;

  for (let index = 0; index < modules.length; index++) {
    const module = modules[index]!;
    const documentShell =
      options.documentShell === true &&
      ((options.root === undefined && modules.length === 1) ||
        normalize(modulePaths[index]!) === normalize(join(root, "app.tsx")));
    const modulePath = normalize(modulePaths[index]!);
    const pageRouteContext = pageDeclarations.contexts.get(modulePath);
    const scannerPage = ordinaryRoutePopulation?.pagesByFilename.get(modulePath);
    const scopePageLoadersToDefault =
      scannerPage &&
      (!configuredPages || configuredPagePaths.has(modulePath)) &&
      scannerPage.routeSources.length > 0 &&
      scannerPage.routeSources.every(({ filename, routeId }) => {
        const selection = ordinaryRoutePopulation?.byFilename.get(filename);

        return selection?.routeId === routeId && selection.modes.includes("request");
      });
    const staticPageRouteContext = pageDeclarations.staticContexts.get(modulePath);
    const authoredPagePropsCapture = staticPageRouteContext
      ? authoredDefaultPagePropsCapture(modulePath, module.source)
      : undefined;
    const selectedRoute = routePopulation?.byFilename.get(modulePath);
    const routeFile = pageDeclarations.routeFiles.get(modulePath);
    const routeMode: RouteCheckingModeV1 | "skip" | undefined =
      routeSessionMode === "static"
        ? selectedRoute?.modes.includes("static")
          ? "static"
          : "skip"
        : selectedRoute
          ? selectedRoute.modes.includes("request")
            ? "request"
            : "skip"
          : routeFile
            ? "request"
            : undefined;
    const routeViewOptions =
      routeMode === "skip"
        ? { routeMode }
        : routeFile && routeMode
          ? {
              routeMode,
              routeId: selectedRoute?.routeId ?? routeFile.routeId,
              routePattern: selectedRoute?.pattern ?? routeFile.pattern,
              staticInputsType: selectedRoute?.staticInputsType ?? routeFile.staticInputsType,
              ...(routeMode === "static" && selectedRoute?.staticLoadInputsType
                ? { staticLoadInputsType: selectedRoute.staticLoadInputsType }
                : {}),
            }
          : undefined;
    const resolvedImportReplacements =
      resolution && options.resolutionOverrides
        ? checkingImportReplacements(
            module.filename,
            root,
            options.resolutionOverrides.browser,
            resolution,
          )
        : undefined;
    const importReplacements = terminalCli
      ? { ...resolvedImportReplacements, ...TERMINAL_CHECKING_IMPORT_REPLACEMENTS }
      : resolvedImportReplacements;
    const analysisOptions = {
      filename: module.filename,
      allowUnsafeHTML: options.allowUnsafeHTML,
      documentShell,
    };

    inheritTarget(options, analysisOptions);

    const analysis = isExecutableCheckedModule(module.filename)
      ? analyzeModule(module.source, analysisOptions)
      : undefined;
    const nativeEventHandlers =
      analysis && !terminalCli
        ? analyzeNativeEventOptions(analysis.result.ir).contexts.flatMap((context) => {
            if (!analysis.mapOffset) return [];

            return [
              {
                ...context,
                span: {
                  start: analysis.mapOffset(context.span.start),
                  end: analysis.mapOffset(context.span.end),
                },
                attributeSpan: {
                  start: analysis.mapOffset(context.attributeSpan.start),
                  end: analysis.mapOffset(context.attributeSpan.end),
                },
              },
            ];
          })
        : [];
    const defaultComponent =
      scopePageLoadersToDefault && analysis
        ? conventionalDefaultComponent(analysis.result.ir)
        : undefined;
    const defaultParameter = defaultComponent?.parameters[0];
    const defaultPattern =
      defaultParameter?.kind === "default" ? defaultParameter.left : defaultParameter;
    const pageLoaderParameter =
      defaultPattern && analysis?.mapOffset
        ? {
            start: analysis.mapOffset(defaultPattern.span.start),
            declarationName:
              defaultComponent?.kind === "function" ? defaultComponent.name : undefined,
          }
        : undefined;
    const view = checkingView(
      module.source,
      module.filename,
      options.allowUnsafeHTML === true,
      terminalCli ||
        pageRouteContext ||
        staticPageRouteContext ||
        routeViewOptions ||
        importReplacements ||
        nativeEventHandlers.length
        ? {
            ...(terminalCli ? { terminalCli: true } : {}),
            ...(pageRouteContext ? { pageRouteContext } : {}),
            ...(scopePageLoadersToDefault
              ? {
                  scopePageLoadersToDefault: true,
                  pageLoaderParameter: pageLoaderParameter ?? null,
                }
              : {}),
            ...(staticPageRouteContext ? { staticPageRouteContext } : {}),
            ...(authoredPagePropsCapture?.complete
              ? { authoredDefaultPropsAlias: authoredPagePropsCapture.alias }
              : {}),
            ...routeViewOptions,
            ...(importReplacements ? { importReplacements } : {}),
            ...(nativeEventHandlers.length ? { nativeEventHandlers } : {}),
          }
        : undefined,
    );

    files.set(normalize(virtualPath(module.filename, root)), view.source);

    if (analysis) analyses.set(module.filename, analysis);

    const compilerDiagnostics = analysis?.result.diagnostics ?? [];

    viewDiagnostics.set(module.filename, [
      ...view.diagnostics,
      ...compilerDiagnostics.filter(
        (item) =>
          item.code !== "HES-RAW-DISABLED" ||
          !view.diagnostics.some((existing) => existing.code === "HES-RAW-DISABLED"),
      ),
    ]);

    viewOffsets.set(module.filename, view.mapOffset);

    views.set(normalize(virtualPath(module.filename, root)), view);

    if (scopePageLoadersToDefault) projectedPageLoaderViews.add(view);
  }

  for (const file of options.additionalFiles ?? []) {
    const filename = normalize(virtualPath(file.filename, root));

    if (!files.has(filename)) files.set(filename, file.source);
  }

  for (const file of options.checkingRoots ?? []) {
    const filename = normalize(virtualPath(file.filename, root));

    if (!files.has(filename)) files.set(filename, file.source);
  }

  const suppliedDeclaration = files.get(pageDeclarationPath);

  const generatedPage =
    !suppliedDeclaration || suppliedDeclaration.includes(PAGE_DECLARATION_MARKER);

  if (generatedPage) files.set(pageDeclarationPath, pageDeclarations.declaration.source);

  const jsxPath = join(root, ".hesperia", "jsx.d.ts");
  const jsxDeclarationSource = terminalCli ? terminalJsxDeclarations() : jsxDeclarations();
  files.set(normalize(jsxPath), jsxDeclarationSource);

  const terminalModulesPath = terminalCli
    ? join(root, ".hesperia", "terminal-modules.d.ts")
    : undefined;

  if (terminalModulesPath)
    files.set(normalize(terminalModulesPath), terminalCheckingModuleDeclarations());

  const configPath = join(root, ".hesperia", "check.tsconfig.json");
  const authorConfig = join(root, "tsconfig.json");
  const hasAuthorConfig = files.has(normalize(authorConfig)) || existsSync(authorConfig);
  const capturedAuthorConfig = !files.has(normalize(authorConfig)) && hasAuthorConfig;

  if (hasAuthorConfig && !files.has(normalize(authorConfig))) {
    try {
      files.set(normalize(authorConfig), readFileSync(authorConfig, "utf8"));
    } catch {
      // TypeScript will report an unreadable author configuration through its project diagnostics.
    }
  }

  for (const declaration of resolution?.resumeCheckingDeclarations ?? []) {
    const filename = normalize(declaration.filename);
    const existing = files.get(filename);
    if (existing !== undefined && existing !== declaration.source)
      throw new TypeError("Generated resume checking declaration conflicts with an input");
    files.set(filename, declaration.source);
  }

  const checkingInputs = new CheckingInputSnapshot(files);

  for (const file of options.checkingRoots ?? []) {
    const filename = virtualPath(file.filename, root);

    if (!modulePathKeys.has(normalize(filename))) checkingInputs.capture(filename, file.source);
  }

  if (capturedAuthorConfig) {
    const source = files.get(normalize(authorConfig));

    if (source !== undefined) checkingInputs.capture(authorConfig, source);
  }

  const virtualDirectories = new Set<string>();

  if (!typingHost) {
    for (const filename of files.keys()) {
      let directory = dirname(filename);

      while (!existsSync(directory) && !virtualDirectories.has(normalize(directory))) {
        virtualDirectories.add(normalize(directory));

        const parent = dirname(directory);

        if (parent === directory) break;

        directory = parent;
      }
    }
  }

  const generatedPaths = generatedCheckingPaths(resolution);

  const api = new API({
    cwd: root,
    ...(nativeExecutableSelection?.identity
      ? { tsserverPath: nativeExecutableSelection.identity.executablePath }
      : {}),
    fs: {
      readFile(filename) {
        const source = checkingInputs.readFile(filename);
        typingHost?.record({
          operation: "readFile",
          path: filename,
          result: source === undefined ? undefined : source === null ? null : source,
        });

        return source;
      },

      fileExists(filename) {
        const exists = checkingInputs.fileExists(filename);
        typingHost?.record({ operation: "fileExists", path: filename, result: exists });

        return exists;
      },

      ...(typingHost
        ? {
            directoryExists(filename: string) {
              const exists = checkingInputs.directoryExists(filename);
              typingHost.record({ operation: "directoryExists", path: filename, result: exists });

              return exists;
            },

            getAccessibleEntries(filename: string) {
              const entries = checkingInputs.getAccessibleEntries(filename);
              typingHost.record({
                operation: "getAccessibleEntries",
                path: filename,
                result: entries,
              });

              return entries
                ? { files: [...entries.files], directories: [...entries.directories] }
                : undefined;
            },

            realpath(filename: string) {
              const realpath = checkingInputs.realpath(filename);
              typingHost.record({ operation: "realpath", path: filename, result: realpath });

              return realpath;
            },
          }
        : virtualDirectories.size > 0
          ? {
              directoryExists: (filename: string) =>
                virtualDirectories.has(normalize(filename)) || undefined,
            }
          : {}),
    },
  });
  const overridePaths = options.resolutionOverrides
    ? Object.fromEntries(
        Object.entries(options.resolutionOverrides.browser).flatMap(([specifier, target]) => {
          if (target.startsWith(".")) return [];

          const selected = resolution?.resolveProjectTypesTarget(target);

          if (selected?.kind !== "resolved") return [];

          const { filename, source } = selected;

          // Resolver reuse must not remove declarations from dependency tracking.
          checkingInputs.capture(filename, source);

          const targetPath = relative(dirname(configPath), filename).replaceAll("\\", "/");
          return [[specifier, [targetPath.startsWith(".") ? targetPath : `./${targetPath}`]]];
        }),
      )
    : {};
  const authorPaths =
    hasAuthorConfig &&
    (Object.keys(overridePaths).length > 0 || Object.keys(generatedPaths).length > 0)
      ? await readAuthorPaths(api, authorConfig)
      : {};
  const checkingPaths = { ...generatedPaths, ...authorPaths, ...overridePaths };

  // Resolving a package's public declaration may discover a captured source after
  // the initial resolver snapshot copy above. Keep the checker on those exact
  // bytes instead of allowing its native FS to reread the working tree.
  for (const source of resolution?.capturedSources ?? []) {
    const filename = normalize(source.filename);

    if (!files.has(filename)) {
      files.set(filename, source.source);

      checkingInputs.capture(source.filename, source.source);
    }
  }

  files.set(
    normalize(configPath),
    JSON.stringify({
      ...(hasAuthorConfig ? { extends: authorConfig } : {}),
      compilerOptions: {
        ...(!hasAuthorConfig
          ? {
              lib: ["ESNext", "DOM"],
              module: "ESNext",
              moduleDetection: "force",
              moduleResolution: "Bundler",
              noUncheckedIndexedAccess: true,
              skipLibCheck: true,
              strict: true,
              target: "ESNext",
              types: [],
              verbatimModuleSyntax: true,
            }
          : {}),
        allowImportingTsExtensions: true,
        ...(terminalCli ? { lib: ["ESNext"] } : {}),
        noEmit: true,
        jsx: "preserve",
        ...(resolution
          ? {
              customConditions: resolution.activeConditions.filter(
                (condition) => condition !== "default" && condition !== "import",
              ),
            }
          : {}),
        ...(Object.keys(checkingPaths).length > 0
          ? {
              paths: Object.fromEntries(
                Object.entries(checkingPaths).map(([specifier, targets]) => [
                  specifier,
                  targets.map((target) =>
                    isAbsolute(target) || /^[A-Za-z]:[\\/]/u.test(target)
                      ? `./${relative(dirname(configPath), target).replaceAll("\\", "/")}`
                      : target,
                  ),
                ]),
              ),
            }
          : {}),
      },
      files: [
        ...modulePaths,
        ...checkingRootPaths,
        ...(files.has(pageDeclarationPath) ? [pageDeclarations.declaration.filename] : []),
        ...(options.additionalFiles ?? [])
          .filter((file) => file.filename.endsWith(".d.ts"))
          .map((file) => virtualPath(file.filename, root)),
        jsxPath,
        ...(terminalModulesPath ? [terminalModulesPath] : []),
      ],
      include: [],
      exclude: [],
    }),
  );

  let snapshot: Awaited<ReturnType<API["updateSnapshot"]>> | undefined;
  let disposal: Promise<void> | undefined;
  let disposed = false;
  let ownedSession: CheckingSession | undefined;

  const dispose = (): Promise<void> => {
    disposed = true;
    typingHost?.close();

    disposal ??= (async () => {
      const failures: unknown[] = [];

      try {
        await snapshot?.dispose();
      } catch (error) {
        failures.push(error);
      }

      try {
        await api.close();
      } catch (error) {
        failures.push(error);
      }

      const additional = ownedSession ? (additionalCheckingSessions.get(ownedSession) ?? []) : [];
      if (ownedSession) additionalCheckingSessions.delete(ownedSession);

      for (const session of additional)
        try {
          await session.dispose();
        } catch (error) {
          failures.push(error);
        }

      if (failures.length === 1) throw failures[0];
      if (failures.length > 1)
        throw new AggregateError(failures, "Native checking-session disposal failed");
    })();
    return disposal;
  };

  try {
    signal?.throwIfAborted();
    snapshot = await api.updateSnapshot({ openProjects: [configPath] });
    signal?.throwIfAborted();
    const project =
      snapshot.getProject(configPath) ??
      (await snapshot.getDefaultProjectForFile(modulePaths[0] ?? configPath));

    if (!project) {
      typingHost?.close();
      const diagnostic: CompilerDiagnostic = {
        code: "HES-TS-PROJECT",
        severity: "error",
        message: `TypeScript could not create a project for ${modules[0]?.filename ?? root}`,
      };
      const result: ProjectCheckingResult = {
        diagnostics: [...targetDiagnostics, diagnostic],
        modules: modules.map((module) => ({
          filename: module.filename,
          diagnostics: [diagnostic],
        })),
        checkingInputs: checkingInputs.captured,
        snapshotId: snapshot.id,
      };
      const session: CheckingSession = {
        analyses,
        project,
        views,
        printCheckedJSDocType: (request) => printCheckedJSDocTypeForSession(session, request),
        dispose,

        get result() {
          return { ...result, checkingInputs: checkingInputs.captured };
        },
      };

      ownedSession = session;

      if (resolution) checkingSessionResolutions.set(session, resolution);

      registerCheckedRouteSession(
        session,
        project,
        root,
        modules,
        modulePaths,
        views,
        () => !disposed,
      );

      return retainCheckingTarget(session, options);
    }

    const guardProof = needsGuardProof
      ? guardGlobalProof(
          project,
          absoluteModules,
          capturedGuardSources ?? [],
          views,
          nativeExecutableSelection?.identity,
          () => !disposed,
        )
      : undefined;

    for (const plan of routePlans) {
      const analysis = await checkRouteModulePlan(plan, guardProof?.prove ?? refuseGuardGlobal);
      routeAnalyses.set(normalize(analysis.filename), analysis);
      appendRouteDiagnostics(routeDiagnostics, analysis);
    }

    const configuredLoadBindings = configuredDispatch
      ? new Map<string, ConfiguredLoadBinding>()
      : undefined;

    if (configuredDispatch && configuredLoadBindings) {
      if (!resolution || resolution !== configuredResolver)
        throw new TypeError("The configured native Page checking resolver changed");

      const originalSources = new Map(
        modules.map((module, index) => [normalize(modulePaths[index]!), module.source]),
      );
      const resolvedSources = new Map(
        resolution.capturedSources.map((source) => [normalize(source.filename), source]),
      );

      const dispatcherPath = virtualPath(configuredDispatch.dispatcher.filename, root);
      const dispatcherKey = normalize(dispatcherPath);
      const dispatcherView = views.get(dispatcherKey);
      const dispatcher = await project.program.getSourceFile(dispatcherPath);

      if (
        originalSources.get(dispatcherKey) !== configuredDispatch.dispatcher.source ||
        !dispatcherView ||
        !dispatcher ||
        dispatcher.text !== dispatcherView.source
      )
        throw new TypeError("The configured dispatcher lost its exact native checking source");

      const dispatchedPages = checkedNativePageDispatchImports(dispatcher);
      const checkedRouteIds = new Set<string>();

      if (dispatchedPages.size !== configuredDispatch.pages.length)
        throw new TypeError("The configured dispatcher lost its complete checked Page roster");

      const configuredActionRows =
        configuredDispatch.pages.length > 0
          ? await checkedNativePageLoadActionRows(project, dispatcher, () => !disposed)
          : undefined;
      const configuredRouteLoads = new Map<string, CheckedRouteLoadResult>();
      const nativeLoadFiles = new Map<string, string | null>();

      if (configuredDispatch.pages.some(({ actions }) => actions.length > 0)) {
        for (const filename of await project.program.getSourceFileNames()) {
          const key = normalize(filename);

          nativeLoadFiles.set(key, nativeLoadFiles.has(key) ? null : filename);
        }
      }

      const bindConfiguredLoad = async (
        action: ConfiguredNativePageLoadAction,
      ): Promise<ConfiguredLoadBinding> => {
        const routeKey = normalize(virtualPath(action.sourceFilename, root));
        const artifactKey = normalize(virtualPath(action.module.filename, root));
        const existing = configuredLoadBindings.get(artifactKey);

        if (existing) {
          if (
            existing.action.routeId !== action.routeId ||
            existing.action.sourceFilename !== action.sourceFilename ||
            existing.action.sourceDigest !== action.sourceDigest ||
            existing.action.module.source !== action.module.source ||
            existing.action.dispatcherSpecifier !== action.dispatcherSpecifier
          )
            throw new TypeError(
              "The configured native loader is reused with a different action: " + action.routeId,
            );

          return existing;
        }

        const routeFile = nativeLoadFiles.get(routeKey);
        const artifactFile = nativeLoadFiles.get(artifactKey);
        const routeView = views.get(routeKey);
        const artifactView = views.get(artifactKey);
        const routeSource = originalSources.get(routeKey);
        const capture = routeView && checkingViewRouteLoadCapture(routeView);
        const routeSelection = routePopulation?.byFilename.get(routeKey);

        if (
          !routeFile ||
          !artifactFile ||
          !routeView ||
          !artifactView ||
          !capture ||
          routeSource === undefined ||
          capture.authoredSource !== routeSource ||
          !capture.projections.some(({ routeMode }) => routeMode === "request") ||
          routeSelection?.routeId !== action.routeId ||
          !routeSelection.modes.includes("request") ||
          "sha256-" + createHash("sha256").update(routeSource).digest("hex") !==
            action.sourceDigest ||
          originalSources.get(artifactKey) !== action.module.source ||
          artifactView.source !== action.module.source
        )
          throw new TypeError(
            "The configured native loader lost its exact request sources: " + action.routeId,
          );

        const load =
          configuredRouteLoads.get(routeKey) ??
          (await analyzeRouteLoadInProject(
            project,
            action.sourceFilename,
            routeFile,
            routeView.mapOffset,
            () => !disposed,
            capture,
          ));

        configuredRouteLoads.set(routeKey, load);

        const retain = (binding: ConfiguredLoadBinding) => {
          configuredLoadBindings.set(artifactKey, Object.freeze(binding));

          return binding;
        };
        const owner = { action, routeView, artifactView };

        if (load.kind !== "callable") return retain({ ...owner, result: load, bound: undefined });

        if (
          normalize(load.value.sourceFile.fileName) !== routeKey ||
          load.value.sourceFile.text !== routeView.source
        )
          return retain({
            ...owner,
            result: unprovedRouteLoad(
              action.sourceFilename,
              "The generated request importer requires the exact checked callable route.",
            ),
            bound: undefined,
          });

        const bound = await bindNativeRouteLoadArtifactInProject(
          project,
          artifactFile,
          artifactView.source,
          load.value,
          () => !disposed,
        );

        if (bound.kind !== "bound")
          return retain({
            ...owner,
            result: unprovedRouteLoad(action.sourceFilename, bound.reason),
            bound: undefined,
          });

        return retain({ ...owner, result: load, bound });
      };

      for (const {
        routeId,
        composition,
        page,
        pageSpecifier,
        compositionSpecifier,
        actions,
      } of configuredDispatch.pages) {
        const compositionImport = dispatchedPages.get(routeId);

        if (
          checkedRouteIds.has(routeId) ||
          !compositionImport ||
          compositionImport.text !== compositionSpecifier
        )
          throw new TypeError(
            "The configured dispatcher changed its checked Page case: " + routeId,
          );

        checkedRouteIds.add(routeId);

        const compositionPath = virtualPath(composition.filename, root);
        const pagePath = virtualPath(page.filename, root);
        const compositionKey = normalize(compositionPath);
        const pageKey = normalize(pagePath);
        const scannerPage = routePopulation?.pagesByFilename.get(pageKey);
        const compositionView = views.get(compositionKey);
        const pageView = views.get(pageKey);
        const pageIdentity = resolution.capturedPathIdentity(page.filename);
        const resolvedPage = pageIdentity
          ? resolvedSources.get(normalize(pageIdentity.canonicalPath))
          : undefined;
        const edge = resolution.capturedRequestEdge(composition.filename, pageSpecifier);

        if (
          (routePopulation && scannerPage?.routeId !== routeId) ||
          !resolvedPage ||
          resolvedPage.source !== page.source ||
          edge?.outcome !== "resolved" ||
          normalize(edge.resolvedFilename) !== normalize(resolvedPage.filename) ||
          edge.resolvedDigest !== resolvedPage.digest ||
          originalSources.get(compositionKey) !== composition.source ||
          originalSources.get(pageKey) !== page.source ||
          !compositionView ||
          !pageView
        )
          throw new TypeError(
            "The configured Page import lost its selected checking view: " + routeId,
          );

        const compositionSource = await project.program.getSourceFile(compositionPath);
        const pageSource = await project.program.getSourceFile(pagePath);

        if (
          !compositionSource ||
          compositionSource.text !== compositionView.source ||
          !pageSource ||
          pageSource.text !== pageView.source
        )
          throw new TypeError(
            "The configured Page import lost its exact native sources: " + routeId,
          );

        await assertNativePageDefaultImport(
          project,
          compositionSource,
          compositionImport,
          pageSource,
          pageSpecifier,
          () => !disposed,
        );

        const nativeActions = configuredActionRows?.get(routeId);

        if (!nativeActions || nativeActions.length !== actions.length)
          throw new TypeError(
            "The configured Page changed its checked loader action count: " + routeId,
          );

        let previousSource = -1;

        for (const [index, action] of actions.entries()) {
          const native = nativeActions[index];
          const scannerIndex = scannerPage?.routeSources.findIndex(
            (source) =>
              source.routeId === action.routeId &&
              source.filename === normalize(virtualPath(action.sourceFilename, root)),
          );

          if (
            !native ||
            native.routeId !== action.routeId ||
            scannerIndex === undefined ||
            scannerIndex <= previousSource
          )
            throw new TypeError(
              "The configured Page changed its checked loader action order: " + routeId,
            );

          previousSource = scannerIndex;
          const { bound } = await bindConfiguredLoad(action);

          if (!bound) {
            rejectedPageLoaderViews.add(pageView);
            break;
          }

          await assertNativePageLoadAction(
            project,
            native.load,
            action.dispatcherSpecifier,
            bound.sourceFile,
            bound.exportSymbol,
            () => !disposed,
          );
        }

        if (projectedPageLoaderViews.has(pageView) && !rejectedPageLoaderViews.has(pageView)) {
          const start = checkingViewRouteLoadCapture(pageView)?.pageLoaderParameterStart;
          let parameter: Node | undefined;

          if (start !== undefined) {
            const bound = await readNativeDefaultPageParameter(
              project,
              pageSource,
              () => !disposed,
              "implementation",
            );

            if (
              disposed ||
              bound.kind !== "bound" ||
              pageView.mapOffset(bound.parameter.getStart(pageSource)) !== start
            )
              throw new TypeError(
                "The configured Page lost its selected loader parameter: " + routeId,
              );

            parameter = bound.parameter;
          }

          verifiedPageLoaderViews.set(pageView, parameter);
        }
      }
    }

    const captureProps = captureTypingEvidence
      ? createStructuralTypeCapture(project, () => !disposed)
      : undefined;
    const readTrustedBrands = createTrustedPropsBrandReader(project);
    const pageLoaderViews = configuredPages ? verifiedPageLoaderViews : projectedPageLoaderViews;
    const analyzeOperationCalls = terminalCli
      ? undefined
      : await createOperationCallAnalyzer(project);

    for (let index = 0; index < modules.length; index++) {
      const module = modules[index]!;
      const analysis = analyses.get(module.filename);
      const view = views.get(normalize(modulePaths[index]!));

      if (!analysis || !view) continue;

      const hasCheckedPageLoaders = pageLoaderViews.has(view);
      const componentProps = await analyzeComponentProps(
        project,
        modulePaths[index]!,
        view.mapOffset,
        captureProps,
        {
          module: analysis.result.ir,
          mapOffset: analysis.mapOffset ?? ((offset) => offset),
          checkingSource: view.source,
          ...(hasCheckedPageLoaders
            ? {
                pageLoaderParameterStart:
                  checkingViewRouteLoadCapture(view)?.pageLoaderParameterStart,
                configuredPageParameter: verifiedPageLoaderViews.get(view),
              }
            : {}),
        },
        hasCheckedPageLoaders || rejectedPageLoaderViews.has(view)
          ? () => !disposed && hasCheckedPageLoaders
          : undefined,
        readTrustedBrands,
      );
      const renderedDiagnostics = unprovedRenderedPropDiagnostics(
        componentProps,
        analysis.result.ir,
        analysis.mapOffset,
      );
      const operationCalls = analyzeOperationCalls
        ? await analyzeOperationCalls(modulePaths[index]!, view.mapOffset)
        : { bySpan: {}, diagnostics: [] };

      const checkedAnalysis: ModuleAnalysis = {
        ...analysis,
        componentProps,
        operationCalls,
        result: {
          ...analysis.result,
          diagnostics: [
            ...analysis.result.diagnostics.filter((item) => !isPendingRenderedPropDiagnostic(item)),
            ...renderedDiagnostics,
            ...componentProps.diagnostics,
            ...operationCalls.diagnostics,
          ],
        },
      };

      inheritTarget(analysis, checkedAnalysis);

      analyses.set(module.filename, checkedAnalysis);

      viewDiagnostics.set(module.filename, [
        ...(viewDiagnostics.get(module.filename) ?? []).filter(
          (item) => !isPendingRenderedPropDiagnostic(item),
        ),
        ...renderedDiagnostics,
        ...componentProps.diagnostics,
        ...operationCalls.diagnostics,
      ]);
    }

    const checked = [] as { filename: string; diagnostics: CompilerDiagnostic[] }[];

    for (let index = 0; index < modules.length; index++) {
      const module = modules[index]!;
      const document = { uri: fileNameToDocumentURI(modulePaths[index]!) };
      const nativeDiagnostics = [
        ...(await project.program.getSyntacticDiagnostics(document)),
        ...(await project.program.getSemanticDiagnostics(document)),
      ];
      const view = views.get(normalize(modulePaths[index]!));
      const routeLoadCapture = view ? checkingViewRouteLoadCapture(view) : undefined;
      const authoredRouteLoadCapture =
        routeLoadCapture?.authoredSource === module.source ? routeLoadCapture : undefined;
      const routeLoadAdmission = routeLoadCapture?.requiresAdmissionWitness
        ? terminalCli
          ? unprovedRouteLoad(
              module.filename,
              "The terminal CLI checking target does not authenticate route-loader output witnesses.",
            )
          : await analyzeRouteLoadInProject(
              project,
              module.filename,
              modulePaths[index]!,
              view?.mapOffset ?? ((offset) => offset),
              () => !disposed,
              authoredRouteLoadCapture,
              { filename: normalize(jsxPath), source: jsxDeclarationSource },
            )
        : undefined;
      const typeDiagnostics = reconcileProjectedRouteLoadDiagnostics(
        nativeDiagnostics,
        view,
        authoredRouteLoadCapture,
      ).map((item) => toDiagnostic(item, viewOffsets.get(module.filename)));
      const diagnostics = [
        ...(viewDiagnostics.get(module.filename) ?? []),
        ...(routeDiagnostics.get(modulePaths[index]!) ?? []),
        ...(routeLoadAdmission?.diagnostics ?? []),
        ...typeDiagnostics,
      ];

      checked.push({ filename: module.filename, diagnostics });
    }

    for (const module of options.checkingRoots ?? []) {
      const filename = virtualPath(module.filename, root);
      const key = normalize(filename);

      if (modulePathKeys.has(key)) {
        const source = module.source;

        if (views.get(key)?.source !== source || files.get(key) !== source) continue;

        const checked = await project.program.getSourceFile(filename);

        if (checked && normalize(checked.fileName) === key && checked.text === source)
          checkingInputs.capture(checked.fileName, checked.text);

        continue;
      }

      const document = { uri: fileNameToDocumentURI(filename) };
      const diagnostics = [
        ...(await project.program.getSyntacticDiagnostics(document)),
        ...(await project.program.getSemanticDiagnostics(document)),
      ].map((item) => toDiagnostic(item));

      checked.push({ filename: module.filename, diagnostics });
    }

    for (const diagnostic of capabilityDiagnostics) {
      const group = checked.find((module) => module.filename === diagnostic.filename);

      if (group) group.diagnostics.push(diagnostic);
      else checked.push({ filename: diagnostic.filename, diagnostics: [diagnostic] });
    }

    const projectDiagnostics = [
      ...(await project.program.getProgramDiagnostics()),
      ...(await project.program.getGlobalDiagnostics()),
      ...(await project.program.getConfigFileParsingDiagnostics()),
    ];

    for (const item of projectDiagnostics) {
      const filename = item.fileName ?? authorConfig;
      const diagnostic = toDiagnostic(item, views.get(normalize(filename))?.mapOffset);
      const group = checked.find(
        (module) => normalize(virtualPath(module.filename, root)) === normalize(filename),
      );

      if (group) group.diagnostics.push(diagnostic);
      else checked.push({ filename, diagnostics: [diagnostic] });
    }

    const result: ProjectCheckingResult = {
      diagnostics: [...targetDiagnostics, ...checked.flatMap((module) => module.diagnostics)],
      modules: checked,
      checkingInputs: checkingInputs.captured,
      snapshotId: snapshot.id,
    };
    let associateResult: (
      value: ProjectCheckingResult,
      capturedInputs: ProjectCheckingResult["checkingInputs"],
    ) => void = () => {};
    const session: CheckingSession = {
      analyses,
      project,
      views,
      printCheckedJSDocType: (request) => printCheckedJSDocTypeForSession(session, request),
      dispose,

      get result() {
        const capturedInputs = checkingInputs.captured;
        const value = { ...result, checkingInputs: capturedInputs };
        associateResult(value, capturedInputs);
        return value;
      },
    };

    ownedSession = session;

    if (resolution) checkingSessionResolutions.set(session, resolution);
    if (browserTarget && !terminalCli) originalBrowserCheckingSessions.add(session);
    if (
      options.browserTarget === false &&
      options.resolution &&
      !terminalCli &&
      options.renderTarget !== "resume" &&
      !configuredDispatch &&
      routeSessionMode !== "static" &&
      !routePopulation?.hasStatic
    )
      ordinaryNativeDiscoverySessions.add(session);

    registerCheckedRouteSession(
      session,
      project,
      root,
      modules,
      modulePaths,
      views,
      () => !disposed,
      routeSessionMode,
      routePopulation,
      issueGuards ? routeAnalyses : undefined,
      configuredLoadBindings,
      selectedWithoutEntries,
    );
    checkingSessionRouteScans.set(session, requestScan);

    const declarationResolver =
      captureTypingEvidence && !terminalCli && resolution?.activeConditions.includes("browser")
        ? resolution
        : undefined;

    associateResult = issueNativeCheckingOrigin(
      project,
      session,
      population,
      analyses,
      views,
      files,
      checkingInputs,
      result,
      () => !disposed,
      () => resolution?.resumeCheckingIntact() ?? true,
      captureTypingEvidence,
      declarationResolver
        ? {
            resolver: declarationResolver,
            root,
            page: generatedPage ? pageDeclarations.declaration.source : undefined,
            jsx: jsxDeclarationSource,
          }
        : undefined,
    );
    captureGeneratedDeclarationPaths(session);

    if (captureProps && !terminalCli) {
      for (let index = 0; index < modules.length; index++) {
        const module = modules[index]!;
        const analysis = analyses.get(module.filename);
        const view = views.get(normalize(modulePaths[index]!));

        if (!analysis || !view) continue;

        await retainNativeMarkupContextForSession(
          session,
          module.filename,
          modulePaths[index]!,
          module.source,
          view,
          analysis,
          normalize(jsxPath),
          jsxDeclarationSource,
          captureProps,
        );
      }
    }

    if (typingHost) {
      let initialTypingOrigin: CheckedSourceOrigin | undefined;
      let initialTypingEnvironment: TypingInputEnvironment | undefined;
      const initialResult = session.result;

      try {
        initialTypingOrigin = checkedSourceOrigin(session, initialResult);
      } catch {
        initialTypingOrigin = undefined;
      }

      const resolutionConditions = resolution
        ? Object.freeze([...resolution.activeConditions])
        : undefined;
      const failedCheck =
        !initialTypingOrigin && isCurrentCheckingFailure(session, initialResult, checkingInputs);
      const executableCapture = nativeExecutableCapture(nativeExecutableSelection);

      try {
        const ownsInitialSession = (): boolean => {
          if (disposed || session.project !== project || session.analyses !== analyses)
            return false;

          const current = session.result;

          if (!initialTypingOrigin)
            return failedCheck && isCurrentCheckingFailure(session, current, checkingInputs);

          return (
            checkedSourceOrigin(session, current) === initialTypingOrigin &&
            initialTypingOrigin.inputSnapshot === checkingInputs &&
            checkingInputs.ownsCaptured(current.checkingInputs)
          );
        };

        initialTypingEnvironment = await captureTypingInputEnvironment(
          project,
          snapshot.id,
          root,
          options,
          checkingInputs,
          typingHost,
          executableCapture,
          resolutionConditions,
          options.resolution ? ["external-resolution-object-unowned"] : [],
          ownsInitialSession,
          routeSessionMode,
        );
      } catch {
        typingHost.close();
      }

      if (initialTypingEnvironment && (initialTypingOrigin || failedCheck)) {
        registerCheckingSessionTypingState(session, {
          project,
          origin: initialTypingOrigin,
          checkingInputs,
          environment: initialTypingEnvironment,
          snapshotId: snapshot.id,
          root,
          options,
          routeCheckingMode: routeSessionMode,
          modules,
          views: modules.flatMap((module, index) => {
            const view = views.get(normalize(modulePaths[index]!));
            return view
              ? [
                  {
                    filename: module.filename,
                    nativeFilename: modulePaths[index]!,
                    source: view.source,
                  },
                ]
              : [];
          }),
          analyses,
          baseline: session.result,
          host: typingHost,
          isDisposed: () => disposed,
          resolver: resolution,
          resolutionConditions,
          nativeExecutableSelection: nativeExecutableSelection ?? {
            gaps: Object.freeze(["native-executable-identity-unobserved"]),
          },
        });
      } else {
        typingHost.close();
      }
    }
    if (issueGuards && resolution && [...routeAnalyses.values()].some((route) => route.artifact)) {
      if (
        !isCheckingSessionActive(session) ||
        session.project !== project ||
        checkedSessionModuleResolver(session) !== resolution
      )
        throw new Error("The checked route guards lost their live browser Program owner.");

      issueCheckedRouteGuardAnalyses(
        routeAnalyses.values(),
        absoluteModules,
        resolution,
        guardProof?.retainEvidence(),
      );
    }

    return retainCheckingTarget(session, options);
  } catch (error) {
    typingHost?.close();
    try {
      await dispose();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "TypeScript checking and cleanup failed", {
        cause: error,
      });
    }

    signal?.throwIfAborted();
    throw error;
  }
}

function retainCheckingTarget(
  session: CheckingSession,
  options: ProjectCheckingOptions,
): CheckingSession {
  inheritTarget(options, session);

  return session;
}

function virtualPath(filename: string, root: string): string {
  return isAbsolute(filename) ? resolve(filename) : resolve(root, filename);
}

function snapshotVirtualModules(modules: readonly VirtualModule[]): readonly VirtualModule[] {
  return Object.freeze(modules.map(({ filename, source }) => Object.freeze({ filename, source })));
}

function snapshotProjectCheckingOptions(options: ProjectCheckingOptions): ProjectCheckingOptions {
  const snapshot = Object.freeze({
    ...options,
    ...(options.additionalFiles
      ? { additionalFiles: snapshotVirtualModules(options.additionalFiles) }
      : {}),
    ...(options.checkingRoots
      ? { checkingRoots: snapshotVirtualModules(options.checkingRoots) }
      : {}),
    ...(options.routeSelections
      ? {
          routeSelections: Object.freeze(
            options.routeSelections.map(
              ({ filename, routeId, pattern, modes, matchedPageRouteIds }) =>
                Object.freeze({
                  filename,
                  routeId,
                  pattern,
                  modes: Object.freeze([...modes]),
                  ...(matchedPageRouteIds
                    ? { matchedPageRouteIds: Object.freeze([...matchedPageRouteIds]) }
                    : {}),
                }),
            ),
          ),
        }
      : {}),
    ...(options.resolutionOverrides
      ? {
          resolutionOverrides: Object.freeze({
            browser: Object.freeze({ ...options.resolutionOverrides.browser }),
          }),
        }
      : {}),
    ...(options.styledEntryIds ? { styledEntryIds: new Set(options.styledEntryIds) } : {}),
  });

  inheritTarget(options, snapshot);

  return snapshot;
}

function nativeExecutableCapture(
  selection: NativeExecutableSelection | undefined,
): NativeExecutableInputCapture {
  const gaps = new Set(selection?.gaps ?? ["native-sdk-selection-unavailable"]);

  gaps.add("native-child-image-unobserved");

  if (selection?.identity) gaps.add("native-executable-final-capture-pending");
  else gaps.add("native-executable-identity-unobserved");

  return Object.freeze({
    ...(selection?.identity ? { initial: selection.identity } : {}),
    gaps: Object.freeze([...gaps].sort()),
  });
}

function generatedCheckingPaths(
  resolution: ModuleResolver | undefined,
): Record<string, readonly string[]> {
  const paths: Record<string, readonly string[]> = Object.create(null);

  if (!resolution) return paths;

  const edges = resolution.capturedEdges;
  const sources = resolution.capturedSources;
  const conditions = resolution.activeConditions;
  const packageAliasOrigins = new Map(
    resolution.capturedGeneratedAliasOrigins.map(
      (origin) => [origin.aliasSpecifier, origin] as const,
    ),
  );
  const specifiers = new Set(
    edges
      .filter(
        (edge) =>
          edge.outcome === "resolved" &&
          edge.conditionPath.length === 2 &&
          edge.conditionPath[0] === "generated-entry" &&
          edge.conditionPath[1] === edge.specifier &&
          edge.specifier.length > 0 &&
          !edge.specifier.startsWith("#") &&
          !edge.specifier.startsWith(".") &&
          !isAbsolute(edge.specifier) &&
          !edge.specifier.includes("*"),
      )
      .map((edge) => edge.specifier),
  );

  for (const specifier of specifiers) {
    let target: CapturedModuleSource | undefined;
    let complete = true;
    const resumeTarget = resolution.resumeCheckingTarget(specifier);

    // TypeScript paths apply globally, so every retained issuer must agree.
    for (const edge of edges.filter((entry) => entry.specifier === specifier)) {
      const issuerPath = resolution.capturedPathIdentity(edge.from)?.canonicalPath;
      const issuers = issuerPath
        ? sources.filter((source) => normalize(source.filename) === normalize(issuerPath))
        : [];
      const current = resolution.capturedRequestEdge(edge.from, specifier);

      if (
        issuers.length !== 1 ||
        bindingDigest(issuers[0]!.source) !== issuers[0]!.digest ||
        edge.outcome !== "resolved" ||
        !current ||
        !sameModuleResolutionEdgeV2(edge, current) ||
        edge.conditionPath.length !== 2 ||
        edge.conditionPath[0] !== "generated-entry" ||
        edge.conditionPath[1] !== specifier ||
        !sameStrings(edge.conditionPath, edge.provenance.conditionPath) ||
        !sameStrings(edge.provenance.conditions, conditions) ||
        (resumeTarget !== undefined && !resolution.resumeCheckingIssuer(specifier, edge.from))
      ) {
        complete = false;
        break;
      }

      const selected = resolution.resolve(edge.from, specifier);
      const targetPath =
        selected.kind === "resolved"
          ? resolution.capturedPathIdentity(selected.filename)?.canonicalPath
          : undefined;
      const targets = targetPath
        ? sources.filter((source) => normalize(source.filename) === normalize(targetPath))
        : [];
      const captured = targets[0];

      if (
        selected.kind !== "resolved" ||
        !sameStrings(selected.provenance.conditions, conditions) ||
        !sameStrings(selected.provenance.conditionPath, edge.provenance.conditionPath) ||
        normalize(edge.resolvedFilename) !== normalize(selected.filename) ||
        edge.resolvedDigest !== selected.digest ||
        targets.length !== 1 ||
        !captured ||
        captured.source !== selected.source ||
        captured.digest !== selected.digest ||
        bindingDigest(captured.source) !== captured.digest ||
        (target && normalize(target.filename) !== normalize(captured.filename))
      ) {
        complete = false;
        break;
      }

      target = captured;
    }

    if (!complete || !target) continue;

    if (resumeTarget !== undefined) {
      paths[specifier] = [resumeTarget];
      continue;
    }

    const origin = packageAliasOrigins.get(specifier);

    if (!origin) {
      paths[specifier] = [target.filename];
      continue;
    }

    if (
      normalize(target.filename) !== normalize(origin.resolvedFilename) ||
      target.digest !== origin.resolvedDigest
    )
      continue;

    const typeSelection = resolution.resolveGeneratedAliasTypesTarget(origin);

    if (!typeSelection || typeSelection.kind !== "resolved") continue;

    const typeSources = resolution.capturedSources.filter(
      (source) => normalize(source.filename) === normalize(typeSelection.filename),
    );
    const typeSource = typeSources[0];

    if (
      typeSources.length !== 1 ||
      !typeSource ||
      typeSource.source !== typeSelection.source ||
      typeSource.digest !== typeSelection.digest ||
      bindingDigest(typeSource.source) !== typeSource.digest ||
      typeSelection.provenance.conditionPath[0] !== "types" ||
      !typeSelection.provenance.conditionPath.slice(1).includes("types") ||
      !sameStrings(typeSelection.provenance.conditions, conditions)
    )
      continue;

    paths[specifier] = [typeSource.filename];
  }

  return paths;
}

function checkingImportReplacements(
  filename: string,
  root: string,
  overrides: Readonly<Record<string, string>>,
  resolution: ModuleResolver,
): Readonly<Record<string, string>> {
  const importer = resolve(root, filename);
  const replacements: Record<string, string> = Object.create(null);

  for (const [specifier, target] of Object.entries(overrides)) {
    const selected = resolution.resolveProjectTarget(target);

    if (selected.kind !== "resolved") continue;

    if (!target.startsWith(".")) {
      continue;
    }

    let replacement = relative(dirname(importer), selected.filename).replaceAll("\\", "/");

    if (!replacement.startsWith(".")) replacement = `./${replacement}`;

    replacements[specifier] = replacement;
  }

  return Object.freeze(replacements);
}

/** @internal Read the admitted route analyses of this actual live checking session. */
export function readCheckedRouteAnalyses(
  session: CheckingSession,
): ReadonlyMap<string, RouteAnalysisResult> {
  const owner = checkedRouteSessions.get(session);

  return owner && owner.isActive() && owner.project === session.project
    ? new Map(owner.routeAnalyses)
    : new Map();
}

function readPairedBrowserGuardAnalyses(
  owner: CheckingSession,
  modules: readonly VirtualModule[],
): ReadonlyMap<string, RouteAnalysisResult> {
  const resolver = checkedSessionModuleResolver(owner);
  if (!resolver || !isCheckingSessionActive(owner) || !owner.project)
    throw new Error("The paired native checker has no live browser guard owner.");

  const analyses = readCheckedRouteAnalyses(owner);
  const admitted = readIssuedRouteGuardAnalyses(analyses.values(), modules, resolver);
  if (
    [...analyses.values()].some(
      (route) => route.artifact && !admitted.has(normalize(route.filename)),
    )
  )
    throw new Error("The paired native checker has different browser guard inputs.");

  return admitted;
}

async function refuseGuardGlobal(): Promise<boolean> {
  return false;
}

interface GuardDefaultLibraryPin {
  readonly filename: string;
  readonly canonicalPath: string;
  readonly digest: string;
}

function retainGuardLibraryEvidence(
  identity: NativeExecutableIdentity,
  libraries: Iterable<GuardDefaultLibraryPin>,
): () => boolean {
  const pins = Object.freeze([...libraries]);

  return () => {
    const current = captureNativeExecutableSelection().identity;
    if (!current || !sameExecutableIdentity(identity, current)) return false;

    try {
      return pins.every(({ filename, canonicalPath, digest }) => {
        const physical = realpathSync.native(filename);
        return (
          normalize(physical) === normalize(canonicalPath) &&
          createHash("sha256").update(readFileSync(physical)).digest("hex") === digest
        );
      });
    } catch {
      return false;
    }
  };
}

function guardGlobalProof(
  project: Project,
  modules: readonly VirtualModule[],
  capturedSources: readonly VirtualModule[],
  views: ReadonlyMap<string, CheckingView>,
  identity: NativeExecutableIdentity | undefined,
  isActive: () => boolean,
) {
  const authored = new Map(modules.map((module) => [normalize(module.filename), module.source]));
  const captured = new Map(capturedSources.map((item) => [normalize(item.filename), item.source]));
  const libraryRoot = identity && normalize(dirname(identity.executableCanonicalPath));
  const libraries = new Map<string, GuardDefaultLibraryPin>();
  const observedLibraries = new Set<SourceFile>();

  return {
    async prove({ filename, name, source, span }: GuardGlobalReference): Promise<boolean> {
      if (
        !libraryRoot ||
        !isActive() ||
        name === "eval" ||
        name === "Function" ||
        span.end <= span.start ||
        source.slice(span.start, span.end) !== name
      )
        return false;

      const path = normalize(filename);
      const view = views.get(path);
      if (view ? authored.get(path) !== source : captured.get(path) !== source) return false;

      try {
        const file = await project.program.getSourceFile(filename);
        if (
          !isActive() ||
          !file ||
          normalize(file.fileName) !== path ||
          file.text !== (view?.source ?? source)
        )
          return false;

        const start = view ? view.generatedOffset(span.start) : span.start;
        const end = view ? view.generatedOffset(span.end - 1) + 1 : span.end;
        if (
          view &&
          (view.mapOffset(start) !== span.start || view.mapOffset(end - 1) + 1 !== span.end)
        )
          return false;

        const selected = exactCheckingJSDocNode(file, {
          kind: "identifier",
          filename,
          start,
          end,
          expectedText: name,
        });
        if (!selected || selected.identifierText !== name) return false;

        const symbol = await project.checker.getSymbolAtLocation(selected.identifier);
        if (
          !isActive() ||
          symbol?.name !== name ||
          !symbol.valueDeclaration ||
          (symbol.flags & SymbolFlags.Alias) !== 0 ||
          symbol.declarations.length === 0
        )
          return false;

        for (const handle of new Set([symbol.valueDeclaration, ...symbol.declarations])) {
          const declaration = await handle.resolve(project);
          if (!declaration || !isActive()) return false;

          const library = declaration.getSourceFile();
          if (observedLibraries.has(library)) continue;
          if (!(await project.program.isSourceFileDefaultLibrary(library)) || !isActive())
            return false;

          const physical = realpathSync.native(library.fileName);
          if (
            normalize(dirname(physical)) !== libraryRoot ||
            !/^lib\.(?:dom(?:\.[a-z]+)*|es(?:5|6|20\d\d|next)(?:\.[a-z0-9]+)*)\.d\.ts$/u.test(
              basename(physical),
            )
          )
            return false;

          const bytes = readFileSync(physical);
          if (bytes.toString("utf8") !== library.text) return false;

          const digest = createHash("sha256").update(bytes).digest("hex");
          const prior = libraries.get(library.fileName);
          if (prior && (prior.canonicalPath !== physical || prior.digest !== digest)) return false;
          libraries.set(
            library.fileName,
            Object.freeze({ filename: library.fileName, canonicalPath: physical, digest }),
          );
          observedLibraries.add(library);
        }

        return true;
      } catch {
        return false;
      }
    },
    retainEvidence(): (() => boolean) | undefined {
      return identity && libraries.size
        ? retainGuardLibraryEvidence(identity, libraries.values())
        : undefined;
    },
  };
}

function planCheckingRoutes(
  modules: readonly VirtualModule[],
  root: string,
  resolution: ModuleResolver | undefined,
  issueGuards: boolean,
  reusedBrowserGuards: ReadonlyMap<string, RouteAnalysisResult> | undefined,
): {
  readonly plans: readonly RouteModulePlan[];
  readonly diagnostics: Map<string, CompilerDiagnostic[]>;
  readonly analyses: Map<string, RouteAnalysisResult>;
  readonly requestScan: CheckedRouteScan;
  readonly routesWithoutEntries: readonly string[];
} {
  const routesWithoutEntries: string[] = [];
  const routeRoot = resolve(root, "src/routes");
  const prefix = `${normalize(routeRoot)}/`;
  const paths = modules
    .map((module) => module.filename)
    .filter((filename) => normalize(filename).startsWith(prefix));
  const diagnostics = new Map<string, CompilerDiagnostic[]>();
  const analyses = new Map<string, RouteAnalysisResult>();
  let manifest;

  try {
    manifest = scanRouteFiles(routeRoot, paths);
  } catch (error) {
    if (!(error instanceof RouteScanError)) throw error;

    const implicated = error.paths.map(normalize);

    for (const filename of paths) {
      const normalized = normalize(filename);

      if (implicated.some((path) => normalized === path || normalized.startsWith(`${path}/`)))
        diagnostics.set(filename, [
          { code: "HES-ROUTE-SCAN", severity: "error", message: error.message },
        ]);
    }

    return {
      plans: [],
      diagnostics,
      analyses,
      routesWithoutEntries,
      requestScan: Object.freeze({ kind: "unproved", routes: Object.freeze([]) }),
    };
  }

  const sources = new Map(modules.map((module) => [module.filename, module.source]));
  const plans: RouteModulePlan[] = [];
  const pending = [manifest.root];
  const routes: { filename: string; routeId: string; pattern: string }[] = [];

  for (const node of pending) {
    pending.push(...node.children);

    const filename = node.files.route;

    if (!filename) continue;

    routes.push(Object.freeze({ filename, routeId: node.id, pattern: node.pattern }));

    const source = sources.get(filename)!;
    const options = { filename, modules, resolution };

    const plan = issueGuards ? planRouteModule(source, options) : undefined;
    const analysis =
      plan?.analysis ??
      reusedBrowserGuards?.get(normalize(filename)) ??
      analyzeRouteModule(source, options);

    if (plan) plans.push(plan);
    else appendRouteDiagnostics(diagnostics, analysis);

    if (
      analysis.entries?.declarations.length === 0 &&
      !analysis.diagnostics.some((item) => item.severity === "error")
    )
      routesWithoutEntries.push(normalize(filename));
  }

  return {
    plans,
    diagnostics,
    analyses,
    routesWithoutEntries,
    requestScan: Object.freeze({ kind: "complete", routes: Object.freeze(routes) }),
  };
}

function appendRouteDiagnostics(
  diagnostics: Map<string, CompilerDiagnostic[]>,
  analysis: RouteAnalysisResult,
): void {
  for (const item of analysis.diagnostics) {
    const target = item.filename;
    const existing = diagnostics.get(target) ?? [];

    if (
      !existing.some(
        (prior) =>
          prior.code === item.code &&
          prior.message === item.message &&
          prior.span?.start === item.span?.start &&
          prior.span?.end === item.span?.end,
      )
    )
      existing.push(item);

    diagnostics.set(target, existing);
  }
}

async function readAuthorPaths(
  api: API,
  filename: string,
): Promise<Readonly<Record<string, readonly string[]>>> {
  try {
    const parsed = await api.parseConfigFile(filename);
    const paths = parsed.options.paths;

    if (!paths || typeof paths !== "object" || Array.isArray(paths)) return {};

    const basePath =
      typeof parsed.options.pathsBasePath === "string"
        ? parsed.options.pathsBasePath
        : dirname(filename);
    return Object.fromEntries(
      Object.entries(paths).flatMap(([specifier, targets]) => {
        if (!Array.isArray(targets) || !targets.every((target) => typeof target === "string"))
          return [];

        return [
          [
            specifier,
            (targets as string[]).map((target) =>
              target.startsWith(".") ? resolve(basePath, target) : target,
            ),
          ],
        ];
      }),
    );
  } catch {
    return {};
  }
}

function reconcileProjectedRouteLoadDiagnostics<
  Diagnostic extends {
    readonly code: number;
    readonly category: number;
    readonly pos: number;
    readonly end: number;
  },
>(
  diagnostics: readonly Diagnostic[],
  view: CheckingView | undefined,
  capture: CheckingViewRouteLoadCapture | undefined,
): Diagnostic[] {
  if (
    !view ||
    !capture?.complete ||
    capture.generatedSource !== view.source ||
    capture.projections.length !== 1 ||
    capture.authoredLineStarts.length === 0
  )
    return [...diagnostics];

  const projection = capture.projections[0]!;
  const projectedSpans = [
    projection.generatedConfigurationBindingSpan,
    ...(projection.generatedArgumentPatternSpan ? [projection.generatedArgumentPatternSpan] : []),
  ];
  const source = capture.authoredSource;
  const lineStarts = capture.authoredLineStarts;

  const lineNumberAt = (offset: number): number => {
    let low = 0;
    let high = lineStarts.length;

    while (low + 1 < high) {
      const middle = (low + high) >>> 1;

      if (lineStarts[middle]! <= offset) low = middle;
      else high = middle;
    }

    return low;
  };

  const precedingDirective = (offset: number) => {
    const diagnosticLine = lineNumberAt(Math.max(0, Math.min(offset, source.length)));

    for (let lineNumber = diagnosticLine - 1; lineNumber >= 0; lineNumber--) {
      const directives = capture.directives.filter(
        (directive) => directive.lineNumber === lineNumber,
      );

      if (directives.length > 0) return directives[directives.length - 1];

      const lineStart = lineStarts[lineNumber]!;
      let lineEnd = lineStarts[lineNumber + 1] ?? source.length;

      while (
        lineEnd > lineStart &&
        (source[lineEnd - 1] === "\r" ||
          source[lineEnd - 1] === "\n" ||
          source[lineEnd - 1] === "\u2028" ||
          source[lineEnd - 1] === "\u2029")
      )
        lineEnd--;

      let first = lineStart;

      while (first < lineEnd && (source[first] === " " || source[first] === "\t")) first++;

      if (first === lineEnd || source.startsWith("//", first)) continue;

      return undefined;
    }

    return undefined;
  };

  // A valid tag tuple or loader can fail at the same token because its configuration
  // lacks a required member. Only use the argument origin when the guard must be never.
  const constraint = projection.invalidArgumentConstraintSpan;
  const directiveOffset = (item: Diagnostic): number => {
    const pattern = projection.authoredPatternSpan;

    if (
      item.code === 1360 &&
      constraint &&
      item.pos === constraint.start &&
      item.end === constraint.end &&
      pattern
    )
      return pattern.start;

    return view.mapOffset(item.pos);
  };
  const suppressedByProjection = new Set<number>();

  for (const item of diagnostics) {
    if (
      item.category !== 1 ||
      !projectedSpans.some((span) => item.pos >= span.start && item.pos < span.end)
    )
      continue;

    const directive = precedingDirective(directiveOffset(item));

    if (directive) suppressedByProjection.add(directive.commentSpan.start);
  }

  return diagnostics.filter((item) => {
    if (
      item.category === 1 &&
      projectedSpans.some((span) => item.pos >= span.start && item.pos < span.end) &&
      precedingDirective(directiveOffset(item))
    )
      return false;

    if (item.code !== 2578 || item.pos < 0) return true;

    const authoredOffset = view.mapOffset(item.pos);
    const directive = capture.directives.find(
      (candidate) =>
        candidate.kind === "expect-error" &&
        authoredOffset >= candidate.commentSpan.start &&
        authoredOffset <= candidate.commentSpan.end,
    );

    return !directive || !suppressedByProjection.has(directive.commentSpan.start);
  });
}

function toDiagnostic(
  item: {
    readonly code: number;
    readonly category: number;
    readonly text: string;
    readonly messageChain?: readonly DiagnosticMessage[];
    readonly pos: number;
    readonly end: number;
  },
  mapOffset: ((offset: number) => number) | undefined = undefined,
): CompilerDiagnostic {
  const start = mapOffset?.(item.pos) ?? item.pos;
  // The exclusive end can point into inserted checking code with a different anchor.
  const end =
    mapOffset && item.end > item.pos
      ? Math.max(start, mapOffset(item.end - 1) + 1)
      : (mapOffset?.(item.end) ?? item.end);
  return {
    code: `TS${item.code}`,
    severity: item.category === 1 ? "error" : item.category === 2 ? "warning" : "info",
    message: diagnosticText(item),
    span: { start, end },
  };
}

interface DiagnosticMessage {
  readonly text: string;
  readonly messageChain?: readonly DiagnosticMessage[];
}

function diagnosticText(message: DiagnosticMessage): string {
  return [message.text, ...(message.messageChain ?? []).map(diagnosticText)].join("\n");
}

function jsxDeclarations(): string {
  return `
export {};
declare global {
  type HesperiaNativeEvents<E extends Element> = E extends HTMLElement ? HTMLElementEventMap : E extends SVGElement ? SVGElementEventMap : MathMLElementEventMap;
  interface HesperiaNativeListenerOptions { readonly capture?: boolean; readonly once?: boolean; readonly passive?: boolean; }
  type HesperiaNativeEventType<E extends Element, Name extends string> = Name extends keyof HesperiaNativeEvents<E> ? Extract<HesperiaNativeEvents<E>[Name], Event> : Event;
  type HesperiaNativeHandler<E extends Element, V extends Event> = { handle(this: E, event: V): unknown }["handle"];
  type HesperiaNativeEventValue<E extends Element, Name extends string> = HesperiaNativeHandler<E, HesperiaNativeEventType<E, Name>> | readonly [HesperiaNativeHandler<E, HesperiaNativeEventType<E, Name>>, HesperiaNativeListenerOptions];
  type HesperiaNativeEventHandler<K extends string, N extends "html" | "svg" | "mathml", Name extends string> = HesperiaNativeHandler<HesperiaNativeElement<K, N>, HesperiaNativeEventType<HesperiaNativeElement<K, N>, Name>>;
  type HesperiaEventAttributes<E extends Element> = {
    [K in keyof HesperiaNativeEvents<E> as \`on:\${K & string}\`]?: HesperiaNativeEventValue<E, K & string>;
  } & {
    [name: \`on:\${string}\`]: HesperiaNativeEventValue<E, string> | undefined;
  };
  type HesperiaAttributeValue<T> = T extends CSSStyleDeclaration | SVGAnimatedString | SVGAnimatedRect | SVGAnimatedLengthList | SVGAnimatedNumberList | SVGAnimatedTransformList | SVGAnimatedPreserveAspectRatio | SVGPointList ? string : T extends SVGAnimatedLength | SVGAnimatedNumber | SVGAnimatedInteger | SVGAnimatedEnumeration | SVGAnimatedAngle ? string | number : T extends SVGAnimatedBoolean ? boolean : T;
  type HesperiaNativeProperties<E extends Element> = { [K in keyof E as string extends K ? never : number extends K ? never : K]?: HesperiaAttributeValue<K extends "htmlFor" ? E extends HTMLOutputElement ? string : E[K] : E[K]> };
  type HesperiaSourceDescriptor = \`\${number}w\` | \`\${number}x\`;
  type HesperiaSourceSet = string | readonly (readonly [Blob | string, HesperiaSourceDescriptor])[];
  type HesperiaSrcAttribute<E extends Element> = E extends HTMLScriptElement ? string : E extends HTMLIFrameElement | HTMLEmbedElement | HTMLObjectElement ? never : E extends HTMLElement ? string | Blob : string;
  type HesperiaPosterAttribute<E extends Element> = E extends HTMLVideoElement ? string | Blob : string;
  type HesperiaSrcSetAttribute<E extends Element> = E extends HTMLImageElement | HTMLSourceElement ? HesperiaSourceSet : string;
  type HesperiaSourceAttributes<E extends Element> = {
    src?: HesperiaSrcAttribute<E>;
    poster?: HesperiaPosterAttribute<E>;
    srcset?: HesperiaSrcSetAttribute<E>;
  };
  type HesperiaNativeAttributes<E extends Element> = {
    [name: string]: unknown;
    bind?: import("hesperia/runtime").Binding<E | undefined>;
    key?: string | number;
    textContent?: Node["textContent"];
  } & HesperiaEventAttributes<E> & Omit<HesperiaNativeProperties<E>, "src" | "poster" | "srcset" | "textContent"> & HesperiaSourceAttributes<E>;
  function __hesperia_fragment(children: readonly unknown[]): DocumentFragment;
  function __hesperia_child(read: () => unknown): Node;
  function __hesperia_component(definition: typeof import("hesperia").AsyncBoundary, props: import("hesperia").AsyncBoundaryProps & { readonly key?: string | number }): Node;
  function __hesperia_component(definition: () => unknown, props: import("hesperia/runtime").CallerProps<{}> & { readonly key?: string | number }): Node;
  function __hesperia_component<P>(definition: (props: import("hesperia/runtime").ComponentProps<P>) => unknown, props: import("hesperia/runtime").CallerProps<P> & { readonly key?: string | number }): Node;
  function __hesperia_component<B>(definition: (props: B) => unknown, props: HesperiaCallerProps<B>): Node;
  type HesperiaLocalTag<K extends string> = K extends \`svg:\${infer T}\` | \`math:\${infer T}\` ? T : K;
  type HesperiaNativeElement<K extends string, N extends "html" | "svg" | "mathml"> = N extends "svg" ? K extends keyof SVGElementTagNameMap ? SVGElementTagNameMap[K] : SVGElement : N extends "mathml" ? K extends keyof MathMLElementTagNameMap ? MathMLElementTagNameMap[K] : MathMLElement : K extends keyof HTMLElementTagNameMap ? HTMLElementTagNameMap[K] : HTMLElement;
  function __hesperia_element<K extends string, N extends "html" | "svg" | "mathml">(tag: K, namespace: N, props: HesperiaNativeAttributes<HesperiaNativeElement<HesperiaLocalTag<K>, N>>, children: readonly unknown[]): HesperiaNativeElement<HesperiaLocalTag<K>, N>;
  namespace JSX {
    type Element = Node;
    interface ElementClass {}
    interface ElementChildrenAttribute { children: {}; }
    interface IntrinsicElements {
      [name: string]: HesperiaNativeAttributes<Element>;
      a: HesperiaNativeAttributes<HTMLAnchorElement>;
      button: HesperiaNativeAttributes<HTMLButtonElement>;
      form: HesperiaNativeAttributes<HTMLFormElement>;
      input: HesperiaNativeAttributes<HTMLInputElement>;
      label: HesperiaNativeAttributes<HTMLLabelElement>;
      main: HesperiaNativeAttributes<HTMLElement>;
      option: HesperiaNativeAttributes<HTMLOptionElement>;
      select: HesperiaNativeAttributes<HTMLSelectElement>;
      textarea: HesperiaNativeAttributes<HTMLTextAreaElement>;
    }
  }
}
type HesperiaCallerProps<B> = B extends import("hesperia/runtime").ComponentProps<infer P> ? import("hesperia/runtime").CallerProps<P> & { readonly key?: string | number } : never;
type HesperiaPagePropsBrand<P> = import("hesperia/runtime").PagePropsBrand<P>;
type HesperiaStaticPagePropsBrand<P> = import("hesperia/runtime").StaticPagePropsBrand<P>;
type HesperiaCheckedContractApi<C extends import("aeolia").Contract> = import("hesperia/aeolia").ImportedApi<C>;
type HesperiaCheckedAeoliaApi<C extends import("aeolia").Contract> = import("aeolia").ContractApi<C>;
type HesperiaCheckedStoreOptions<T> = import("aeolia").StoreOptions<T>;
type HesperiaCheckedMutationOptions = import("aeolia").MutationOptions;
type HesperiaCheckedQueryOptions = typeof import("aeolia").queryOptions;
`;
}

interface CaptureQueryProgress {
  boundary(state: CaptureQueryProgressState, completed?: boolean): void;
  close(): void;
}

function observeCaptureQueries(
  report: (phase: WorkerdCapturePhase) => void,
): CaptureQueryProgress | undefined {
  let state: CaptureQueryProgressState = "setup";
  let completed = 0;
  let validationMs = 0;
  let operationMs = 0;
  let lastTime = 0;
  let nextSample = 0;
  let samples = 0;
  let sampler: ReturnType<typeof setInterval> | undefined;

  function close(): void {
    samples = 11;
    try {
      if (sampler !== undefined) clearInterval(sampler);
    } catch {
      // Diagnostics cannot replace the original capture result.
    }
  }

  function boundary(next: CaptureQueryProgressState, successful = false): void {
    if (samples >= 11) return;

    try {
      const now = performance.now();
      const elapsed = now - lastTime;

      if (state === "pre" || state === "post") validationMs += elapsed;
      if (state === "await") operationMs += elapsed;
      lastTime = now;
      if (successful) completed = Math.min(completed + 1, 999_999_999);
      state = next;
      if (now < nextSample) return;

      samples += 1;
      nextSample = now + 10_000;
      const validation = Math.min(Math.trunc(validationMs), 999_999);
      const operation = Math.min(Math.trunc(operationMs), 999_999);

      report(`capture-progress-${completed}-${state}-${validation}-${operation}`);
    } catch {
      close();
    }
  }

  try {
    lastTime = performance.now();
    nextSample = lastTime + 10_000;
    sampler = setInterval(() => boundary(state), 10_000);
    if (typeof sampler === "object" && "unref" in sampler) sampler.unref();
    else {
      close();
      return undefined;
    }

    return { boundary, close };
  } catch {
    close();
    return undefined;
  }
}

interface BindingSessionContext {
  queryProgress?: CaptureQueryProgress;
  managedRoute?: ManagedRouteProjectionOwner;
  readonly target: BindingTarget;
  readonly session: CheckingSession | undefined;
  project?: Project;
  result?: ProjectCheckingResult;
  origin?: CheckedSourceOrigin;
  resolver?: ModuleResolver;
  liveTyping?: LiveTypingInputCapture;
  baselineInputs: readonly CapturedCheckingInput[];
  halted: boolean;
  ready: boolean;
  browserBindingEvidenceScope: boolean;
  pairedBindingEvidenceScope: boolean;
  pairedProgram?: Project["program"];
  pairedOptions?: ReturnType<typeof actualPairedOptions>;
  externalResolverAssociation?: {
    readonly resolver: ModuleResolver;
    state: "pending" | "closed";
  };
}

interface BindingRootOwner {
  readonly observation: BindingRootObservation;
  readonly programFilename: string;
  readonly expectedProgramSource: string;
}

type BrowserBindingRootSourceFact = CapturedCheckingModules["sourceFacts"][number] & {
  readonly linkedProgramFilename?: string;
  readonly owner: "checked-module" | "checking-root" | "additional-file" | "compiler-generated";
};

interface BindingProgramSource {
  readonly sourceFile: SourceFile;
  readonly sourceDigest: string;
  readonly canonicalFilename: string | undefined;
}

interface BindingRequestRecord {
  readonly key: string;
  readonly observation: ModuleBindingObservation;
}

interface BindingModuleDeclarationRead {
  readonly declarations: ModuleBindingObservation["declarations"];
  readonly exportedMembers: readonly BindingExportedMemberObservation[];
  readonly skipTraversal: boolean;
}

interface MutableBindingTargetCapture {
  readonly target: BindingTarget;
  readonly session: { readonly projectId?: string; readonly snapshotId?: number };
  readonly roots: BindingRootObservation[];
  readonly requests: ModuleBindingObservation[];
  readonly analyses: BindingAnalysisObservation[];
  readonly generatedAliasAnchors: BindingGeneratedAliasAnchorObservation[];
  readonly requestRecords: BindingRequestRecord[];
  nativeOwnerAssociation?: NativeOwnerBindingAssociationObservation;
  resolver: CapturedResolverObservation | undefined;
  liveTyping: LiveTypingCapture;
}

interface ParsedBindingRequest {
  readonly kind: BindingRequestKind;
  readonly typeOnly: boolean;
  readonly specifier: string | undefined;
  readonly specifierNode: Node;
  readonly requestNode: Node;
  readonly bindings: readonly {
    readonly importedName?: string;
    readonly localName?: string;
    readonly typeOnly: boolean;
  }[];
}

type NativePromiseBrandBinding = {
  readonly importedName: "nativePromiseBrand";
  readonly localName?: string;
  readonly typeOnly: boolean;
};

interface BindingNativePromiseBrandShapeRead {
  readonly observation?: BindingMemberTypeObservation;
  readonly complete: boolean;
  readonly shapeComplete: boolean;
  readonly matchesTargetShape: boolean;
  readonly reason?: BindingExportedMemberObservation["reason"];
}

interface BindingSignatureDeclarationNode extends Node {
  readonly parameters?: readonly BindingParameterNode[];
}

interface BindingParameterNode extends Node {
  readonly questionToken?: Node;
  readonly initializer?: Node;
  readonly dotDotDotToken?: Node;
}

type BindingQueryResult<Value> =
  | { readonly ok: true; readonly value: Value }
  | { readonly ok: false };

function createBindingSessionContext(
  target: BindingTarget,
  session: CheckingSession | undefined,
  issues: BindingReadIssue[],
  browserBindingEvidenceScope = false,
  pairedBindingEvidenceScope = false,
): BindingSessionContext {
  const context: BindingSessionContext = {
    target,
    session,
    baselineInputs: Object.freeze([]),
    halted: false,
    ready: false,
    browserBindingEvidenceScope,
    pairedBindingEvidenceScope,
  };

  try {
    if (!session || !isCheckingSessionActive(session)) {
      pushBindingIssue(issues, {
        code: "SESSION_INACTIVE",
        target,
        message: "The binding read requires the exact active checker session retained by Tooling.",
      });

      return context;
    }

    const project = session.project;

    if (!project) {
      pushBindingIssue(issues, {
        code: "PROJECT_UNAVAILABLE",
        target,
        message: "The active checker session has no native Project to query.",
      });

      return context;
    }

    const result = session.result;
    const origin = checkedSourceOrigin(session, result);

    if (!origin || origin.session !== session || origin.project !== project || !origin.isActive()) {
      pushBindingIssue(issues, {
        code: "RESULT_ORIGIN_UNOWNED",
        target,
        message: "The session result is not issued by this active Project source owner.",
      });

      return context;
    }

    context.project = project;
    if (pairedBindingEvidenceScope) {
      context.pairedProgram = project.program;
      context.pairedOptions = actualPairedOptions(project);
    }
    context.result = result;
    context.origin = origin;
    context.baselineInputs = Object.freeze([...result.checkingInputs]);
    context.resolver = checkedSessionModuleResolver(session);
    context.liveTyping = readLiveTypingInputCapture(session);
    context.ready = true;

    if (
      (browserBindingEvidenceScope || pairedBindingEvidenceScope) &&
      context.resolver &&
      context.resolver === checkedSessionModuleResolver(session) &&
      context.liveTyping?.environment.projectInputs.externalResolverProvided === true &&
      context.liveTyping.environment.gaps.includes("external-resolution-object-unowned")
    )
      context.externalResolverAssociation = {
        resolver: context.resolver,
        state: "pending",
      };

    if (!context.liveTyping) {
      pushBindingIssue(issues, {
        code: "LIVE_WITNESS_UNAVAILABLE",
        target,
        message: "No authentic live typing-input capture is registered for this checker session.",
      });
    } else if (context.browserBindingEvidenceScope) {
      validateBrowserBindingTypingInputs(context, issues);
    } else if (!pairedBindingEvidenceScope) {
      const environmentGaps = bindingTypingEnvironmentGaps(
        context,
        context.liveTyping.environment,
        true,
      );

      if (environmentGaps.length > 0)
        pushBindingIssue(issues, {
          code: "LIVE_WITNESS_INCOMPLETE",
          target,
          message:
            "The retained typing-input witness remains incomplete: " + environmentGaps.join(", "),
        });
    }

    if (
      context.liveTyping?.currentHost.delegated ||
      context.liveTyping?.currentHost.lateObservation
    )
      pushBindingIssue(issues, {
        code: "LIVE_WITNESS_INCOMPLETE",
        target,
        message:
          "The live host snapshot already records delegated or late operations; preserve them as unproved witness gaps.",
      });

    if (!context.resolver)
      pushBindingIssue(issues, {
        code: "RESOLVER_UNAVAILABLE",
        target,
        message: "This checking session has no authentic retained ModuleResolver.",
      });
  } catch {
    pushBindingIssue(issues, {
      code: "RESULT_ORIGIN_UNOWNED",
      target,
      message: "The checker session could not be authenticated as an active source owner.",
    });
  }

  return context;
}

async function captureBindingTarget(
  context: BindingSessionContext,
  roots: readonly (CapturedCheckingModules["sourceFacts"][number] | BrowserBindingRootSourceFact)[],
  contexts: readonly BindingSessionContext[],
  issues: BindingReadIssue[],
  executables?: BrowserExecutableGraph,
): Promise<MutableBindingTargetCapture> {
  const capture: MutableBindingTargetCapture = {
    target: context.target,
    session: Object.freeze(
      context.liveTyping
        ? {
            projectId: context.liveTyping.environment.projectId,
            snapshotId: context.liveTyping.environment.snapshotId,
          }
        : context.result
          ? { snapshotId: context.result.snapshotId }
          : {},
    ),
    roots: [],
    requests: [],
    analyses: [],
    generatedAliasAnchors: [],
    requestRecords: [],
    resolver: undefined,
    liveTyping: liveTypingView(context),
  };

  if (!context.ready || !context.session || !context.project || !context.origin) {
    for (const root of roots)
      capture.roots.push(
        Object.freeze({
          filename: root.filename,
          sourceDigest: root.sourceDigest,
          owner: "unowned",
        }),
      );

    return capture;
  }

  const initialPaths = bindingResolverPathCandidates(
    context,
    roots.map((root) => root.filename),
  );
  const initialResolver = snapshotBindingResolver(context, initialPaths, issues);
  captureResolverMissing(context, issues);

  if (initialResolver) capture.resolver = initialResolver;

  capture.generatedAliasAnchors.push(
    ...(await observeGeneratedAliasAnchors(context, contexts, capture.resolver, issues)),
  );

  const queue: BindingProgramSource[] = [];
  const seen = new Set<string>();

  for (const root of roots) {
    const owner = resolveBindingRootOwner(context, root, issues);
    capture.roots.push(owner.observation);
    const rootIndex = capture.roots.length - 1;

    if (!owner.programFilename) continue;

    const query = await queryBindingProject(
      context,
      contexts,
      issues,
      owner.programFilename,
      undefined,
      () => context.project!.program.getSourceFile(owner.programFilename),
    );

    if (!query.ok) break;

    if (!query.value) {
      pushBindingIssue(issues, {
        code: "PROGRAM_SOURCE_MISSING",
        target: context.target,
        filename: owner.programFilename,
        message: "The actual checking Program has no SourceFile for this owned root.",
      });

      continue;
    }

    const sourceFile = query.value;

    if (
      normalize(sourceFile.fileName) !== normalize(owner.programFilename) ||
      sourceFile.text !== owner.expectedProgramSource
    ) {
      pushBindingIssue(issues, {
        code: "PROGRAM_SOURCE_MISMATCH",
        target: context.target,
        filename: sourceFile.fileName,
        message: "The root Program SourceFile path or bytes differ from its exact source owner.",
      });

      continue;
    }

    const programSource = bindingProgramSource(context, sourceFile, owner.expectedProgramSource);

    if (!programSource.sourceDigest)
      pushBindingIssue(issues, {
        code: "LIVE_WITNESS_INCOMPLETE",
        target: context.target,
        filename: sourceFile.fileName,
        message: "The owned root has no independently retained Program source digest.",
      });
    else
      capture.roots[rootIndex] = Object.freeze({
        ...owner.observation,
        programFilename: sourceFile.fileName,
        programSourceDigest: programSource.sourceDigest,
      });

    queue.push(programSource);
    recordBindingAnalysis(context, root, owner, capture, issues);
  }

  while (queue.length > 0 && !context.halted) {
    const current = queue.shift()!;
    const sourceKey = current.canonicalFilename ?? normalize(current.sourceFile.fileName);

    if (seen.has(sourceKey)) continue;

    seen.add(sourceKey);
    recordReachableBindingAnalysis(context, current.sourceFile, capture, issues);

    let parsed: readonly ParsedBindingRequest[];

    try {
      parsed = collectBindingRequests(current.sourceFile);
    } catch (error) {
      pushBindingIssue(issues, {
        code: "QUERY_FAILED",
        target: context.target,
        filename: current.sourceFile.fileName,
        message:
          "The actual Program AST could not be read" +
          (error instanceof Error && error.message ? ": " + error.message : "."),
      });

      continue;
    }

    for (const request of parsed) {
      if (context.halted) break;

      let observation: Awaited<ReturnType<typeof observeBindingRequest>> | undefined;

      try {
        observation = await observeBindingRequest(
          context,
          request,
          current,
          contexts,
          capture,
          issues,
        );
      } catch (error) {
        pushBindingIssue(issues, {
          code: "QUERY_FAILED",
          target: context.target,
          filename: current.sourceFile.fileName,
          message:
            "The actual module binding could not be observed" +
            (error instanceof Error && error.message ? ": " + error.message : "."),
          ...(request.specifier ? { specifier: request.specifier } : {}),
        });

        continue;
      }

      if (!observation) continue;

      capture.requests.push(observation.observation);
      capture.requestRecords.push(observation.record);

      if (
        observation.skipTraversal ||
        !isRuntimeBindingRequest(request) ||
        !request.specifier ||
        !observation.selectedSource
      )
        continue;

      const selected = await loadResolvedBindingSource(
        context,
        observation,
        contexts,
        issues,
        executables,
        initialResolver,
      );

      if (selected) queue.push(selected);
    }
  }

  const finalLive = readLiveTypingInputCapture(context.session);

  if (context.liveTyping && !finalLive) {
    pushBindingIssue(issues, {
      code: "LIVE_WITNESS_UNAVAILABLE",
      target: context.target,
      message: "The live typing-input owner changed during binding queries.",
    });

    context.liveTyping = undefined;
    capture.liveTyping = liveTypingView(context);
  } else if (finalLive) {
    context.liveTyping = finalLive;
    capture.liveTyping = liveTypingView(context);
  }

  const finalPaths = bindingResolverPathCandidates(
    context,
    capture.requests.flatMap((request) => [
      request.importer.filename,
      ...(request.edge?.resolvedFilename ? [request.edge.resolvedFilename] : []),
      ...request.declarations.map((declaration) => declaration.filename),
    ]),
  );
  const finalResolver = snapshotBindingResolver(context, finalPaths, issues, initialResolver);

  if (
    initialResolver &&
    finalResolver &&
    (!sameResolverObservation(initialResolver, finalResolver) ||
      !capturedResolverPathIdentitiesIntact(context.resolver, initialResolver.pathIdentities))
  )
    pushBindingIssue(issues, {
      code: "HOST_OBSERVATION_CHANGED",
      target: context.target,
      message: "Resolver source, request, or captured path observations changed during the read.",
    });

  if (finalResolver) capture.resolver = finalResolver;

  return capture;
}

interface NativeOwnerProgramSource {
  readonly sourceFile: SourceFile;
  readonly sourceDigest: string;
  readonly packageJsonDirectory: string;
}

interface NativeOwnerMemberRead {
  readonly publicDeclarations: readonly NativeOwnerDeclarationObservation[];
  readonly targetDeclarations: readonly NativeOwnerDeclarationObservation[];
  readonly targetSourceFile: SourceFile;
  readonly publicReExportSpecifier?: string;
}

interface NativeOwnerRuntimeReExportSite {
  readonly specifier: string;
  readonly start: number;
  readonly end: number;
  readonly textDigest: string;
}

async function observeNativeOwnerBindingAssociation(
  context: BindingSessionContext,
  contexts: readonly BindingSessionContext[],
  issues: BindingReadIssue[],
): Promise<NativeOwnerBindingAssociationObservation | undefined> {
  const resolver = context.resolver;
  const environment = context.liveTyping?.environment;
  const project = context.project;

  if (!context.ready || !context.session || !resolver || !environment || !project) return undefined;

  const fail = (message: string, filename?: string, specifier?: string): undefined => {
    pushBindingIssue(issues, {
      code: "NATIVE_OWNER_ASSOCIATION_UNAVAILABLE",
      target: context.target,
      message,
      ...(filename ? { filename } : {}),
      ...(specifier ? { specifier } : {}),
    });

    return undefined;
  };

  let aliasOrigins: readonly CapturedGeneratedAliasOrigin[];

  try {
    aliasOrigins = resolver.capturedGeneratedAliasOrigins;
  } catch (error) {
    return fail(
      "The same-session resolver refused its Runtime package-origin inventory" +
        (error instanceof Error && error.message ? ": " + error.message : "."),
    );
  }

  const runtimeOrigins = aliasOrigins.filter(
    (origin) =>
      origin.requestSpecifier === "hesperia/runtime" &&
      origin.packageSubpath === "./runtime" &&
      origin.packageManifest.length > 0,
  );

  if (runtimeOrigins.length !== 1)
    return fail(
      runtimeOrigins.length === 0
        ? "No unique resolver-owned Runtime package origin for hesperia/runtime is captured."
        : "More than one resolver-owned Runtime package origin for hesperia/runtime is captured.",
      undefined,
      "hesperia/runtime",
    );

  const runtimeOrigin = runtimeOrigins[0]!;
  const conditions = [...resolver.activeConditions];

  if (!sameStrings(runtimeOrigin.effectiveConditions, conditions))
    return fail(
      "The Runtime package origin conditions or selected package-map path do not match this resolver.",
      runtimeOrigin.issuerFilename,
      runtimeOrigin.requestSpecifier,
    );

  let typesTarget: ReturnType<ModuleResolver["resolveGeneratedAliasTypesTarget"]>;

  try {
    typesTarget = resolver.resolveGeneratedAliasTypesTarget(runtimeOrigin);
  } catch (error) {
    return fail(
      "The resolver could not revalidate the Runtime package's public type selection" +
        (error instanceof Error && error.message ? ": " + error.message : "."),
      runtimeOrigin.issuerFilename,
      runtimeOrigin.requestSpecifier,
    );
  }

  if (!typesTarget)
    return fail(
      "The Runtime package origin has no exact captured public TypeScript declaration target.",
      runtimeOrigin.issuerFilename,
      runtimeOrigin.requestSpecifier,
    );

  const resolverSnapshot = snapshotBindingResolver(
    context,
    bindingResolverPathCandidates(context, [
      runtimeOrigin.issuerFilename,
      runtimeOrigin.resolvedFilename,
      runtimeOrigin.packageManifest,
      typesTarget.filename,
    ]),
    issues,
  );

  if (!resolverSnapshot) return fail("The Runtime resolver snapshot is unavailable.");

  const sourceMatches = resolverSnapshot.sources.filter(
    (source) =>
      source.filename === runtimeOrigin.resolvedFilename &&
      source.digest === runtimeOrigin.resolvedDigest &&
      bindingDigest(source.source) === source.digest,
  );
  const issuerSourceMatches = resolverSnapshot.sources.filter(
    (source) =>
      sameCapturedResolverPath(resolver, source.filename, runtimeOrigin.issuerFilename) &&
      source.digest === runtimeOrigin.issuerSourceDigest &&
      bindingDigest(source.source) === source.digest,
  );
  const manifestMatches = resolverSnapshot.manifests.filter(
    (manifest) =>
      manifest.filename === runtimeOrigin.packageManifest &&
      manifest.digest === runtimeOrigin.packageManifestDigest &&
      bindingDigest(manifest.source) === manifest.digest &&
      manifest.packageName === runtimeOrigin.packageName &&
      manifest.exportsPresent,
  );
  const typeSourceMatches = resolverSnapshot.sources.filter(
    (source) =>
      source.filename === typesTarget.filename &&
      source.digest === typesTarget.digest &&
      source.source === typesTarget.source &&
      bindingDigest(source.source) === source.digest,
  );

  if (
    sourceMatches.length !== 1 ||
    issuerSourceMatches.length !== 1 ||
    manifestMatches.length !== 1 ||
    typeSourceMatches.length !== 1 ||
    manifestMatches[0]?.packageName !== "hesperia"
  )
    return fail(
      "The selected Runtime source, public types source, or package manifest lacks one exact captured byte owner.",
      runtimeOrigin.resolvedFilename,
      runtimeOrigin.requestSpecifier,
    );

  const runtimeSource = sourceMatches[0]!;
  const manifest = manifestMatches[0]!;
  const manifestRoot = normalize(resolve(dirname(manifest.filename)));
  const capturedManifestInputs = environment.checkingInputs.filter(
    (input) =>
      normalize(input.filename) === normalize(manifest.filename) &&
      input.source === manifest.source &&
      input.digest === manifest.digest &&
      input.digestMatchesSource,
  );

  if (capturedManifestInputs.length !== 1)
    return fail(
      "The exact selected Runtime manifest is not one conflict-free input of this checking Project.",
      manifest.filename,
      runtimeOrigin.requestSpecifier,
    );

  const runtimeIssuer = await readNativeOwnerProgramSource(
    context,
    contexts,
    issues,
    runtimeOrigin.issuerFilename,
    issuerSourceMatches[0]!.source,
    runtimeOrigin.issuerSourceDigest,
    runtimeOrigin.requestSpecifier,
  );

  if (!runtimeIssuer) return undefined;

  let runtimeIssuerRequests: readonly ParsedBindingRequest[];

  try {
    runtimeIssuerRequests = collectBindingRequests(runtimeIssuer.sourceFile);
  } catch (error) {
    return fail(
      "The actual Runtime package issuer AST could not be read" +
        (error instanceof Error && error.message ? ": " + error.message : "."),
      runtimeIssuer.sourceFile.fileName,
      runtimeOrigin.requestSpecifier,
    );
  }

  const runtimeRequestCandidates = runtimeIssuerRequests.filter(
    (request) =>
      request.kind === "import" &&
      request.specifier === runtimeOrigin.requestSpecifier &&
      isRuntimeValueImport(request),
  );

  if (runtimeRequestCandidates.length !== 1)
    return fail(
      "The authenticated Runtime issuer has no unique actual value import for its selected package request.",
      runtimeIssuer.sourceFile.fileName,
      runtimeOrigin.requestSpecifier,
    );

  const runtimeRequest = runtimeRequestCandidates[0]!;
  const runtimeRequestEdges = resolverSnapshot.edges.filter(
    (edge) =>
      sameCapturedResolverPath(resolver, edge.from, runtimeIssuer.sourceFile.fileName) &&
      edge.specifier === runtimeOrigin.requestSpecifier,
  );

  if (
    runtimeRequestEdges.length !== 1 ||
    !bindingAliasPackageEdgeMatches(runtimeOrigin, runtimeRequestEdges[0]!, resolverSnapshot)
  )
    return fail(
      "The actual Runtime package import does not join one matching same-session package edge and manifest.",
      runtimeIssuer.sourceFile.fileName,
      runtimeOrigin.requestSpecifier,
    );

  const runtimeTypesProgramSource = await readNativeOwnerProgramSource(
    context,
    contexts,
    issues,
    typesTarget.filename,
    typesTarget.source,
    typesTarget.digest,
    runtimeOrigin.requestSpecifier,
  );

  if (!runtimeTypesProgramSource) return undefined;

  if (normalize(resolve(runtimeTypesProgramSource.packageJsonDirectory)) !== manifestRoot)
    return fail(
      "The actual TypeScript-selected Runtime declaration belongs to a different package directory than the resolver-selected manifest.",
      runtimeTypesProgramSource.sourceFile.fileName,
      runtimeOrigin.requestSpecifier,
    );

  const runtimeMember = await readNativeOwnerModuleMember(
    context,
    contexts,
    issues,
    runtimeRequest,
    "createNativeModuleRuntime",
    manifestRoot,
    runtimeTypesProgramSource.sourceFile,
    true,
  );

  if (!runtimeMember) return undefined;

  if (!runtimeMember.publicReExportSpecifier)
    return fail(
      "The actual public Runtime declaration is not a unique createNativeModuleRuntime re-export.",
      runtimeTypesProgramSource.sourceFile.fileName,
      runtimeOrigin.requestSpecifier,
    );
  const publicTypeSpecifier = runtimeMember.publicReExportSpecifier;

  const compilerEntryEdges = resolverSnapshot.edges.filter((edge) => {
    const path = edge.provenance?.conditionPath ?? edge.conditionPath;

    return edge.outcome === "resolved" && path?.[0] === "compiler-entry";
  });
  const bridgeCandidates: {
    edge: ModuleResolutionEdge;
    source: NativeOwnerProgramSource;
    request: ParsedBindingRequest;
  }[] = [];

  for (const edge of compilerEntryEdges) {
    const programIssuerCandidates = environment.sourceFiles.filter((source) =>
      sameCapturedResolverPath(resolver, source.filename, edge.from),
    );

    if (programIssuerCandidates.length !== 1) continue;

    const selectedSources = resolverSnapshot.sources.filter(
      (source) =>
        source.filename === edge.resolvedFilename &&
        source.digest === edge.resolvedDigest &&
        bindingDigest(source.source) === source.digest,
    );

    if (selectedSources.length !== 1) continue;

    const issuerSources = resolverSnapshot.sources.filter((source) =>
      sameCapturedResolverPath(resolver, source.filename, edge.from),
    );

    if (
      issuerSources.length !== 1 ||
      bindingDigest(issuerSources[0]!.source) !== issuerSources[0]!.digest ||
      programIssuerCandidates[0]!.source !== issuerSources[0]!.source ||
      programIssuerCandidates[0]!.digest !== issuerSources[0]!.digest
    )
      continue;

    const issuer = await readNativeOwnerProgramSource(
      context,
      contexts,
      issues,
      edge.from,
      issuerSources[0]!.source,
      issuerSources[0]!.digest,
      edge.specifier,
    );

    if (!issuer) continue;

    let requests: readonly ParsedBindingRequest[];

    try {
      requests = collectBindingRequests(issuer.sourceFile);
    } catch {
      continue;
    }

    const namedCreatorSites = requests.filter(
      (request) =>
        request.kind === "import" &&
        request.bindings.some(
          (binding) =>
            binding.importedName === "createNativeModuleEntryBridge" && !binding.typeOnly,
        ),
    );
    const exactSite = namedCreatorSites.filter(
      (request) => request.specifier === edge.specifier && isRuntimeValueImport(request),
    );

    if (namedCreatorSites.length === 1 && exactSite.length === 1)
      bridgeCandidates.push({ edge, source: issuer, request: exactSite[0]! });
  }

  if (bridgeCandidates.length !== 1)
    return fail(
      bridgeCandidates.length === 0
        ? "No compiler-entry edge joins a unique actual createNativeModuleEntryBridge import site."
        : "More than one compiler-entry edge joins a createNativeModuleEntryBridge import site.",
      undefined,
      "createNativeModuleEntryBridge",
    );

  const bridge = bridgeCandidates[0]!;
  const bridgeEdges = resolverSnapshot.edges.filter(
    (edge) =>
      sameCapturedResolverPath(resolver, edge.from, bridge.source.sourceFile.fileName) &&
      edge.specifier === bridge.request.specifier,
  );

  if (bridgeEdges.length !== 1 || !sameModuleResolutionEdgeV2(bridgeEdges[0]!, bridge.edge))
    return fail(
      "The unique creator import does not join one intact resolver-owned compiler-entry edge.",
      bridge.source.sourceFile.fileName,
      bridge.request.specifier,
    );

  const bridgeSources = resolverSnapshot.sources.filter(
    (source) =>
      source.filename === bridge.edge.resolvedFilename &&
      source.digest === bridge.edge.resolvedDigest &&
      bindingDigest(source.source) === source.digest,
  );

  if (bridgeSources.length !== 1)
    return fail(
      "The selected physical creator owner has no unique captured resolver source.",
      bridge.edge.resolvedFilename,
      bridge.edge.specifier,
    );

  const creatorMember = await readNativeOwnerModuleMember(
    context,
    contexts,
    issues,
    bridge.request,
    "createNativeModuleEntryBridge",
    manifestRoot,
    undefined,
    false,
  );

  if (!creatorMember) return undefined;

  if (creatorMember.targetSourceFile !== runtimeMember.targetSourceFile)
    return fail(
      "The Runtime public export and physical creator import resolve to different TypeScript declaration SourceFiles.",
      creatorMember.targetSourceFile.fileName,
      bridge.request.specifier,
    );

  const runtimeSourceSite = nativeRuntimeReExportSpecifier(runtimeSource);

  if (!runtimeSourceSite)
    return fail(
      "The captured Runtime source has no unique parsed createNativeModuleRuntime re-export site.",
      runtimeSource.filename,
      "createNativeModuleRuntime",
    );

  const runtimeReexportEdges = resolverSnapshot.edges.filter(
    (edge) =>
      edge.outcome === "resolved" &&
      sameCapturedResolverPath(resolver, edge.from, runtimeOrigin.resolvedFilename) &&
      edge.specifier === runtimeSourceSite.specifier &&
      edge.resolvedFilename === bridge.edge.resolvedFilename &&
      edge.resolvedDigest === bridge.edge.resolvedDigest,
  );

  if (runtimeReexportEdges.length !== 1)
    return fail(
      runtimeReexportEdges.length === 0
        ? "The parsed Runtime re-export has no exact same-session edge to the physical creator owner."
        : "The parsed Runtime re-export has multiple same-session edges to the physical creator owner.",
      runtimeOrigin.resolvedFilename,
      runtimeSourceSite.specifier,
    );

  return Object.freeze({
    session: Object.freeze({
      projectId: environment.projectId,
      snapshotId: environment.snapshotId,
    }),
    runtimePackage: Object.freeze({
      requestSpecifier: runtimeOrigin.requestSpecifier,
      ...(manifest.packageName === undefined ? {} : { packageName: manifest.packageName }),
      packageSubpath: runtimeOrigin.packageSubpath,
      packageManifest: manifest.filename,
      packageManifestDigest: manifest.digest,
      runtimeSource: Object.freeze({
        filename: runtimeSource.filename,
        digest: runtimeSource.digest,
      }),
      typesSource: Object.freeze({
        filename: typesTarget.filename,
        digest: typesTarget.digest,
      }),
    }),
    runtimeReexport: Object.freeze({
      publicTypeSpecifier,
      runtimeSourceSpecifier: runtimeSourceSite.specifier,
      runtimeSourceSite: Object.freeze({
        start: runtimeSourceSite.start,
        end: runtimeSourceSite.end,
        textDigest: runtimeSourceSite.textDigest,
      }),
      edge: copyModuleResolutionEdgeV2(runtimeReexportEdges[0]!),
    }),
    bridge: Object.freeze({
      issuer: Object.freeze({
        filename: bridge.source.sourceFile.fileName,
        sourceDigest: bridge.source.sourceDigest,
      }),
      request: Object.freeze({
        specifier: bridge.request.specifier!,
        checkedSpan: Object.freeze({
          start: bridge.request.requestNode.getStart(bridge.source.sourceFile),
          end: bridge.request.requestNode.getEnd(),
        }),
        textDigest: bindingDigest(bridge.request.requestNode.getText(bridge.source.sourceFile)),
        importedName: "createNativeModuleEntryBridge",
      }),
      edge: copyModuleResolutionEdgeV2(bridge.edge),
      selectedOwner: Object.freeze({
        filename: bridge.edge.resolvedFilename!,
        digest: bridge.edge.resolvedDigest!,
      }),
    }),
    declarations: Object.freeze({
      runtimePublic: runtimeMember.publicDeclarations,
      runtimeTarget: runtimeMember.targetDeclarations,
      creatorPublic: creatorMember.publicDeclarations,
      creatorTarget: creatorMember.targetDeclarations,
    }),
  });
}

async function readNativeOwnerProgramSource(
  context: BindingSessionContext,
  contexts: readonly BindingSessionContext[],
  issues: BindingReadIssue[],
  filename: string,
  expectedSource?: string,
  expectedDigest?: string,
  specifier?: string,
): Promise<NativeOwnerProgramSource | undefined> {
  const resolver = context.resolver;
  const environment = context.liveTyping?.environment;
  const project = context.project;
  const requestedIdentity = resolver?.capturedPathIdentity(filename);

  if (!resolver || !environment || !project || !requestedIdentity) {
    pushBindingIssue(issues, {
      code: "PATH_IDENTITY_NOT_CAPTURED",
      target: context.target,
      filename,
      message: "The native-owner source has no existing same-session resolver path identity.",
      ...(specifier ? { specifier } : {}),
    });

    return undefined;
  }

  const candidates = environment.sourceFiles.filter((source) => {
    const identity = resolver.capturedPathIdentity(source.filename);

    return (
      identity !== undefined &&
      normalize(identity.canonicalPath) === normalize(requestedIdentity.canonicalPath) &&
      (expectedSource === undefined || source.source === expectedSource) &&
      (expectedDigest === undefined || source.digest === expectedDigest) &&
      source.digest === bindingDigest(source.source)
    );
  });

  if (candidates.length !== 1) {
    pushBindingIssue(issues, {
      code: candidates.length === 0 ? "PROGRAM_SOURCE_MISSING" : "PROGRAM_SOURCE_MISMATCH",
      target: context.target,
      filename,
      message:
        candidates.length === 0
          ? "No unique authenticated Program source matches the native-owner resolver path and bytes."
          : "Multiple Program sources match one native-owner resolver path and bytes.",
      ...(specifier ? { specifier } : {}),
    });

    return undefined;
  }

  const expected = candidates[0]!;
  const query = await queryBindingProject(
    context,
    contexts,
    issues,
    expected.filename,
    specifier,
    () => project.program.getSourceFile(expected.filename),
  );

  if (!query.ok || !query.value) return undefined;

  const sourceFile = query.value;
  const sourceIdentity = resolver.capturedPathIdentity(sourceFile.fileName);

  if (
    !sourceIdentity ||
    normalize(sourceIdentity.canonicalPath) !== normalize(requestedIdentity.canonicalPath) ||
    sourceFile.text !== expected.source ||
    bindingDigest(sourceFile.text) !== expected.digest ||
    (expectedSource !== undefined && sourceFile.text !== expectedSource) ||
    (expectedDigest !== undefined && expected.digest !== expectedDigest)
  ) {
    pushBindingIssue(issues, {
      code: "PROGRAM_SOURCE_MISMATCH",
      target: context.target,
      filename: sourceFile.fileName,
      message:
        "The same-Project native-owner SourceFile differs from its exact resolver-owned bytes.",
      ...(specifier ? { specifier } : {}),
    });

    return undefined;
  }

  const metadata = nativeOwnerProgramSourceMetadata(context, sourceFile);

  if (!metadata) {
    pushBindingIssue(issues, {
      code: "PROGRAM_SOURCE_MISMATCH",
      target: context.target,
      filename: sourceFile.fileName,
      message: "The native-owner SourceFile has no unique full-byte Program metadata record.",
      ...(specifier ? { specifier } : {}),
    });

    return undefined;
  }

  return Object.freeze({
    sourceFile,
    sourceDigest: metadata.digest,
    packageJsonDirectory: metadata.packageJsonDirectory,
  });
}

function nativeOwnerProgramSourceMetadata(
  context: BindingSessionContext,
  sourceFile: SourceFile,
): TypingInputEnvironment["sourceFiles"][number] | undefined {
  const environment = context.liveTyping?.environment;

  if (!environment) return undefined;

  const matches = environment.sourceFiles.filter((source) => {
    return (
      source.filename === sourceFile.fileName &&
      source.source === sourceFile.text &&
      source.digest === bindingDigest(sourceFile.text)
    );
  });

  return matches.length === 1 ? matches[0] : undefined;
}

async function readNativeOwnerModuleMember(
  context: BindingSessionContext,
  contexts: readonly BindingSessionContext[],
  issues: BindingReadIssue[],
  request: ParsedBindingRequest,
  memberName: "createNativeModuleRuntime" | "createNativeModuleEntryBridge",
  packageRoot: string,
  expectedPublicSource: SourceFile | undefined,
  requirePublicReExport: boolean,
): Promise<NativeOwnerMemberRead | undefined> {
  const project = context.project;
  const sourceFile = request.requestNode.getSourceFile();
  const fail = (message: string): undefined => {
    pushBindingIssue(issues, {
      code: "NATIVE_OWNER_ASSOCIATION_UNAVAILABLE",
      target: context.target,
      filename: sourceFile.fileName,
      message,
      ...(request.specifier ? { specifier: request.specifier } : {}),
    });

    return undefined;
  };

  if (!project || !request.specifier)
    return fail("A native-owner member query has no Project or literal import.");

  const moduleQuery = await queryBindingProject(
    context,
    contexts,
    issues,
    sourceFile.fileName,
    request.specifier,
    () => project.checker.getSymbolAtLocation(request.specifierNode),
  );

  if (!moduleQuery.ok || !moduleQuery.value)
    return fail("The actual Project returned no module symbol for a native-owner import.");

  const memberQuery = await queryBindingProject(
    context,
    contexts,
    issues,
    sourceFile.fileName,
    request.specifier,
    () => project.checker.getMemberInModuleExports(moduleQuery.value as NativeSymbol, memberName),
  );

  if (!memberQuery.ok || !memberQuery.value)
    return fail(`The actual module symbol has no ${memberName} export.`);

  const member = memberQuery.value as NativeSymbol;
  const publicHandles = member.declarations;

  if (publicHandles.length === 0 || (requirePublicReExport && publicHandles.length !== 1))
    return fail(
      requirePublicReExport
        ? `The actual ${memberName} Runtime export has ${publicHandles.length} public declaration handles; one is required.`
        : `The actual ${memberName} creator export has no public declaration handles.`,
    );

  const publicDeclarations: NativeOwnerDeclarationObservation[] = [];
  let publicSourceFile: SourceFile | undefined;
  let publicReExportSpecifier: string | undefined;

  for (const handle of publicHandles) {
    const publicNodeQuery: BindingQueryResult<Node | undefined> = await queryBindingProject(
      context,
      contexts,
      issues,
      sourceFile.fileName,
      request.specifier,
      (): Promise<Node | undefined> => handle.resolve(project),
    );

    if (!publicNodeQuery.ok || !publicNodeQuery.value)
      return fail(
        `The actual ${memberName} public declaration handle did not resolve in its Project.`,
      );

    const publicNode: Node = publicNodeQuery.value;
    const declarationSourceFile = publicNode.getSourceFile();
    const publicMetadata = nativeOwnerProgramSourceMetadata(context, declarationSourceFile);
    const publicDigest = authenticatedProgramSourceDigest(context, declarationSourceFile);

    if (
      handle.kind !== publicNode.kind ||
      !publicMetadata ||
      !publicDigest ||
      publicDigest !== publicMetadata.digest ||
      normalize(resolve(publicMetadata.packageJsonDirectory)) !== packageRoot ||
      (expectedPublicSource !== undefined && declarationSourceFile !== expectedPublicSource) ||
      (publicSourceFile !== undefined && publicSourceFile !== declarationSourceFile)
    )
      return fail(
        `The actual ${memberName} public declaration is not authenticated to one selected Runtime package SourceFile.`,
      );

    publicSourceFile = declarationSourceFile;

    if (requirePublicReExport) {
      publicReExportSpecifier = nativeOwnerExportSpecifier(
        publicNode,
        declarationSourceFile,
        memberName,
      );

      if (!publicReExportSpecifier)
        return fail(
          `The actual ${memberName} Runtime export is not one public ExportSpecifier in the selected types source.`,
        );
    }

    publicDeclarations.push(
      nativeOwnerDeclarationObservation(
        "public-export",
        publicNode,
        declarationSourceFile,
        publicDigest,
        publicMetadata,
      ),
    );
  }

  const visited = new Set<NativeSymbol>();
  let target = member;
  let aliasDepth = 0;

  while ((target.flags & SymbolFlags.Alias) !== 0) {
    if (visited.has(target) || aliasDepth >= 16)
      return fail(`The actual ${memberName} export alias chain is cyclic or exceeds its bound.`);

    visited.add(target);
    aliasDepth++;
    const targetQuery = await queryBindingProject(
      context,
      contexts,
      issues,
      sourceFile.fileName,
      request.specifier,
      () => project.checker.getAliasedSymbol(target),
    );

    if (!targetQuery.ok || !targetQuery.value)
      return fail(`The actual ${memberName} alias target could not be resolved in its Project.`);

    target = targetQuery.value as NativeSymbol;
  }

  const targetHandles = target.declarations;

  if (targetHandles.length === 0)
    return fail(`The resolved ${memberName} target has no declaration handles in its Project.`);

  const targetDeclarations: NativeOwnerDeclarationObservation[] = [];
  let targetSourceFile: SourceFile | undefined;

  for (const handle of targetHandles) {
    const targetNodeQuery: BindingQueryResult<Node | undefined> = await queryBindingProject(
      context,
      contexts,
      issues,
      sourceFile.fileName,
      request.specifier,
      (): Promise<Node | undefined> => handle.resolve(project),
    );

    if (!targetNodeQuery.ok || !targetNodeQuery.value)
      return fail(`A resolved ${memberName} declaration handle did not resolve in its Project.`);

    const node: Node = targetNodeQuery.value;
    const declarationSourceFile = node.getSourceFile();
    const metadata = nativeOwnerProgramSourceMetadata(context, declarationSourceFile);
    const digest = authenticatedProgramSourceDigest(context, declarationSourceFile);

    if (
      handle.kind !== node.kind ||
      !metadata ||
      !digest ||
      digest !== metadata.digest ||
      normalize(resolve(metadata.packageJsonDirectory)) !== packageRoot ||
      (targetSourceFile !== undefined && targetSourceFile !== declarationSourceFile)
    )
      return fail(
        `A resolved ${memberName} declaration is not authenticated to one selected package SourceFile.`,
      );

    targetSourceFile = declarationSourceFile;
    targetDeclarations.push(
      nativeOwnerDeclarationObservation(
        "resolved-target",
        node,
        declarationSourceFile,
        digest,
        metadata,
      ),
    );
  }

  if (!targetSourceFile) return fail(`The actual ${memberName} target has no Program SourceFile.`);

  return Object.freeze({
    publicDeclarations: Object.freeze(publicDeclarations),
    targetDeclarations: Object.freeze(targetDeclarations),
    targetSourceFile,
    ...(publicReExportSpecifier ? { publicReExportSpecifier } : {}),
  });
}

function nativeOwnerExportSpecifier(
  node: Node,
  sourceFile: SourceFile,
  memberName: string,
): string | undefined {
  if (node.kind !== SyntaxKind.ExportSpecifier) return undefined;

  const exportSpecifier = node as Node & {
    readonly name?: Node;
    readonly parent?: Node;
  };
  const exportedName = exportSpecifier.name?.getText(sourceFile);
  const namedExports = exportSpecifier.parent as (Node & { readonly parent?: Node }) | undefined;
  const declaration = namedExports?.parent as
    | (Node & { readonly moduleSpecifier?: Node })
    | undefined;
  const specifier = declaration?.moduleSpecifier;

  if (
    exportedName !== memberName ||
    declaration?.kind !== SyntaxKind.ExportDeclaration ||
    !specifier ||
    !isStringLiteral(specifier)
  )
    return undefined;

  const text = (specifier as Node & { readonly text?: unknown }).text;

  return typeof text === "string" && text.length > 0 ? text : undefined;
}

function nativeRuntimeReExportSpecifier(
  runtimeSource: CapturedModuleSource,
): NativeOwnerRuntimeReExportSite | undefined {
  try {
    const filename = runtimeSource.filename;
    const parsed = parseSync(filename, runtimeSource.source, {
      lang: /\.(?:tsx|jsx)$/u.test(filename)
        ? "tsx"
        : /\.(?:ts|mts|cts)$/u.test(filename)
          ? "ts"
          : "js",
      astType: "ts",
      range: true,
      sourceType: "module",
    });

    if (parsed.errors.some((error) => error.severity === "Error")) return undefined;

    const program = parsed.program as unknown as { readonly body?: readonly unknown[] };
    const sites: NativeOwnerRuntimeReExportSite[] = [];

    for (const statementValue of program.body ?? []) {
      if (typeof statementValue !== "object" || statementValue === null) continue;

      const statement = statementValue as Record<string, unknown>;

      if (statement.type !== "ExportNamedDeclaration") continue;

      const sourceValue = statement.source;
      const specifiersValue = statement.specifiers;

      if (
        typeof sourceValue !== "object" ||
        sourceValue === null ||
        !Array.isArray(specifiersValue)
      )
        continue;

      const sourceNode = sourceValue as Record<string, unknown>;
      const runtimeExportSpecifier = sourceNode.value;

      if (sourceNode.type !== "StringLiteral" || typeof runtimeExportSpecifier !== "string")
        continue;

      for (const specifierValue of specifiersValue) {
        if (typeof specifierValue !== "object" || specifierValue === null) continue;

        const specifier = specifierValue as Record<string, unknown>;
        const exportedValue = specifier.exported;

        if (
          specifier.type !== "ExportSpecifier" ||
          typeof exportedValue !== "object" ||
          exportedValue === null
        )
          continue;

        const exported = exportedValue as Record<string, unknown>;
        const exportedName =
          typeof exported.name === "string"
            ? exported.name
            : exported.type === "StringLiteral" && typeof exported.value === "string"
              ? exported.value
              : undefined;

        if (exportedName === "createNativeModuleRuntime") {
          const start = specifier.start;
          const end = specifier.end;

          if (
            typeof start === "number" &&
            typeof end === "number" &&
            start >= 0 &&
            end >= start &&
            end <= runtimeSource.source.length
          )
            sites.push({
              specifier: runtimeExportSpecifier,
              start,
              end,
              textDigest: bindingDigest(runtimeSource.source.slice(start, end)),
            });
        }
      }
    }

    return sites.length === 1 ? sites[0] : undefined;
  } catch {
    return undefined;
  }
}

function nativeOwnerDeclarationObservation(
  role: NativeOwnerDeclarationObservation["role"],
  node: Node,
  sourceFile: SourceFile,
  sourceDigest: string,
  metadata: TypingInputEnvironment["sourceFiles"][number],
): NativeOwnerDeclarationObservation {
  return Object.freeze({
    role,
    filename: sourceFile.fileName,
    sourceDigest,
    packageJsonDirectory: metadata.packageJsonDirectory,
    syntaxKind: node.kind,
    start: node.getStart(sourceFile),
    end: node.getEnd(),
    textDigest: bindingDigest(node.getText(sourceFile)),
  });
}

function sameCapturedResolverPath(resolver: ModuleResolver, left: string, right: string): boolean {
  const leftIdentity = resolver.capturedPathIdentity(left);
  const rightIdentity = resolver.capturedPathIdentity(right);

  return (
    leftIdentity !== undefined &&
    rightIdentity !== undefined &&
    normalize(leftIdentity.canonicalPath) === normalize(rightIdentity.canonicalPath)
  );
}

function validateNativeOwnerBindingAssociation(
  context: BindingSessionContext,
  association: NativeOwnerBindingAssociationObservation | undefined,
  issues: BindingReadIssue[],
): NativeOwnerBindingAssociationObservation | undefined {
  if (!association) return undefined;

  const fail = (message: string, filename?: string): undefined => {
    pushBindingIssue(issues, {
      code: "NATIVE_OWNER_ASSOCIATION_UNAVAILABLE",
      target: context.target,
      message,
      ...(filename ? { filename } : {}),
      specifier: association.bridge.request.specifier,
    });

    return undefined;
  };

  if (!context.session || !context.project || !context.resolver || !context.liveTyping)
    return fail(
      "The final same-session Project, resolver, or typing-input owner is unavailable.",
      association.bridge.issuer.filename,
    );

  const environment = context.liveTyping.environment;
  const resolver = context.resolver;
  const root = resolve(dirname(association.runtimePackage.packageManifest));
  const ownerBlockingGaps = new Set([
    "filesystem-observation-conflict",
    "filesystem-positive-file-read-unavailable",
    "native-filesystem-fallback",
    "late-filesystem-observation",
    "module-resolution-conditions-unavailable",
    "module-resolution-conditions-changed",
    "final-program-owner-changed",
    "final-program-inventory-abandoned",
    "final-program-inventory-unavailable",
    "final-program-source-missing",
    "final-program-source-unavailable",
    "final-program-options-roots-or-prior-source-changed",
    "final-program-prior-source-changed-or-missing",
    "final-input-owner-changed",
    "final-input-capture-unavailable",
    "paired-final-owner-changed",
    "paired-final-observations-changed-after-program-capture",
    "paired-final-capture-unavailable",
    "checking-input-digest-mismatch",
  ]);
  const gaps = environment.gaps.filter((gap) => ownerBlockingGaps.has(gap));

  if (
    !isCheckingSessionActive(context.session) ||
    context.session.project !== context.project ||
    checkedSessionModuleResolver(context.session) !== resolver ||
    !environment.resolutionConditions ||
    !sameStrings([...resolver.activeConditions], [...environment.resolutionConditions]) ||
    association.session.projectId !== environment.projectId ||
    association.session.snapshotId !== environment.snapshotId ||
    gaps.length > 0 ||
    context.origin?.inputSnapshot.hasConflicts ||
    context.origin?.inputSnapshot.hasIncompleteObservations ||
    context.liveTyping.currentHost.delegated ||
    context.liveTyping.currentHost.lateObservation
  )
    return fail(
      "The post-query typing owner, Program input set, or host observations changed or remain incomplete.",
      association.bridge.issuer.filename,
    );

  let aliases: readonly CapturedGeneratedAliasOrigin[];

  try {
    aliases = resolver.capturedGeneratedAliasOrigins;
  } catch {
    return fail("The final session resolver refused its Runtime origin inventory.");
  }

  const matchingAliases = aliases.filter(
    (origin) =>
      origin.requestSpecifier === association.runtimePackage.requestSpecifier &&
      origin.packageSubpath === association.runtimePackage.packageSubpath &&
      origin.packageManifest === association.runtimePackage.packageManifest &&
      origin.packageManifestDigest === association.runtimePackage.packageManifestDigest &&
      origin.resolvedFilename === association.runtimePackage.runtimeSource.filename &&
      origin.resolvedDigest === association.runtimePackage.runtimeSource.digest,
  );
  const manifests = resolver.capturedManifests.filter(
    (manifest) =>
      manifest.filename === association.runtimePackage.packageManifest &&
      manifest.digest === association.runtimePackage.packageManifestDigest &&
      manifest.packageName === association.runtimePackage.packageName &&
      bindingDigest(manifest.source) === manifest.digest &&
      manifest.exportsPresent,
  );
  const manifestInputs = environment.checkingInputs.filter(
    (input) =>
      normalize(input.filename) === normalize(association.runtimePackage.packageManifest) &&
      input.digest === association.runtimePackage.packageManifestDigest &&
      input.digestMatchesSource &&
      manifests.some((manifest) => input.source === manifest.source),
  );

  if (matchingAliases.length !== 1 || manifests.length !== 1 || manifestInputs.length !== 1)
    return fail(
      "The final Project no longer has one exact Runtime package origin and matching manifest input.",
      association.runtimePackage.packageManifest,
    );

  const runtimeSources = resolver.capturedSources.filter(
    (source) =>
      source.filename === association.runtimePackage.runtimeSource.filename &&
      source.digest === association.runtimePackage.runtimeSource.digest &&
      bindingDigest(source.source) === source.digest,
  );
  const selectedOwnerSources = resolver.capturedSources.filter(
    (source) =>
      source.filename === association.bridge.selectedOwner.filename &&
      source.digest === association.bridge.selectedOwner.digest &&
      bindingDigest(source.source) === source.digest,
  );
  const typeSources = environment.sourceFiles.filter(
    (source) =>
      normalize(source.filename) === normalize(association.runtimePackage.typesSource.filename) &&
      source.digest === association.runtimePackage.typesSource.digest &&
      source.digest === bindingDigest(source.source) &&
      normalize(resolve(source.packageJsonDirectory)) === normalize(root),
  );
  const bridgeIssuers = environment.sourceFiles.filter(
    (source) =>
      normalize(source.filename) === normalize(association.bridge.issuer.filename) &&
      source.digest === association.bridge.issuer.sourceDigest &&
      source.digest === bindingDigest(source.source),
  );
  const declarations = [
    ...association.declarations.runtimePublic,
    ...association.declarations.runtimeTarget,
    ...association.declarations.creatorPublic,
    ...association.declarations.creatorTarget,
  ];
  const declarationsIntact = declarations.every((declaration) => {
    const matches = environment.sourceFiles.filter(
      (source) =>
        source.filename === declaration.filename &&
        source.digest === declaration.sourceDigest &&
        source.digest === bindingDigest(source.source) &&
        source.packageJsonDirectory === declaration.packageJsonDirectory &&
        normalize(resolve(source.packageJsonDirectory)) === normalize(root),
    );

    return matches.length === 1;
  });
  const currentRuntimeEdge = resolver.capturedEdges.filter((edge) =>
    sameModuleResolutionEdgeV2(edge, association.runtimeReexport.edge),
  );
  const currentBridgeEdge = resolver.capturedEdges.filter((edge) =>
    sameModuleResolutionEdgeV2(edge, association.bridge.edge),
  );

  if (
    runtimeSources.length !== 1 ||
    selectedOwnerSources.length !== 1 ||
    typeSources.length !== 1 ||
    bridgeIssuers.length !== 1 ||
    !declarationsIntact ||
    currentRuntimeEdge.length !== 1 ||
    currentBridgeEdge.length !== 1
  )
    return fail(
      "The final Project no longer contains every captured Runtime, bridge, declaration, and manifest input.",
      association.bridge.selectedOwner.filename,
    );

  return association;
}

function compareNativeOwnerBindingAssociations(
  browser: NativeOwnerBindingAssociationObservation | undefined,
  native: NativeOwnerBindingAssociationObservation | undefined,
  issues: BindingReadIssue[],
): void {
  if (!browser || !native) return;

  const sameOwner =
    browser.runtimePackage.packageName === native.runtimePackage.packageName &&
    browser.runtimePackage.packageSubpath === native.runtimePackage.packageSubpath &&
    normalize(browser.runtimePackage.packageManifest) ===
      normalize(native.runtimePackage.packageManifest) &&
    browser.runtimePackage.packageManifestDigest === native.runtimePackage.packageManifestDigest &&
    normalize(browser.bridge.issuer.filename) === normalize(native.bridge.issuer.filename) &&
    browser.bridge.issuer.sourceDigest === native.bridge.issuer.sourceDigest &&
    browser.bridge.request.specifier === native.bridge.request.specifier &&
    browser.bridge.request.checkedSpan.start === native.bridge.request.checkedSpan.start &&
    browser.bridge.request.checkedSpan.end === native.bridge.request.checkedSpan.end &&
    browser.bridge.request.textDigest === native.bridge.request.textDigest &&
    normalize(browser.bridge.selectedOwner.filename) ===
      normalize(native.bridge.selectedOwner.filename) &&
    browser.bridge.selectedOwner.digest === native.bridge.selectedOwner.digest &&
    sameNativeOwnerDeclarationRecords(
      browser.declarations.runtimePublic,
      native.declarations.runtimePublic,
    ) &&
    sameNativeOwnerDeclarationRecords(
      browser.declarations.runtimeTarget,
      native.declarations.runtimeTarget,
    ) &&
    sameNativeOwnerDeclarationRecords(
      browser.declarations.creatorPublic,
      native.declarations.creatorPublic,
    ) &&
    sameNativeOwnerDeclarationRecords(
      browser.declarations.creatorTarget,
      native.declarations.creatorTarget,
    );

  if (!sameOwner)
    pushBindingIssue(issues, {
      code: "NATIVE_OWNER_ASSOCIATION_MISMATCH",
      target: "both",
      filename: browser.bridge.issuer.filename,
      message:
        "Browser and native sessions do not retain the same Runtime package, creator site, physical owner, and TypeScript declarations.",
      specifier: browser.bridge.request.specifier,
    });
}

async function captureBrowserProgramPopulation(
  context: BindingSessionContext,
  issues: BindingReadIssue[],
): Promise<readonly BrowserModuleProgramSourceObservation[]> {
  if (!context.ready || !context.session || !context.project || !context.liveTyping) {
    pushBindingIssue(issues, {
      code: "BROWSER_GRAPH_INCOMPLETE",
      target: "browser",
      message:
        "The complete Program inventory requires an active same-session Project and input capture.",
    });

    return Object.freeze([]);
  }

  const environment = context.liveTyping.environment;
  const sourceNamesQuery = await queryBindingProject(
    context,
    [context],
    issues,
    context.project.configFileName,
    undefined,
    () => context.project!.program.getSourceFileNames(),
  );

  if (!sourceNamesQuery.ok || !Array.isArray(sourceNamesQuery.value)) {
    pushBindingIssue(issues, {
      code: "BROWSER_GRAPH_INCOMPLETE",
      target: "browser",
      message: "The active Program did not expose its complete source filename inventory.",
    });

    return Object.freeze([]);
  }

  const sourceNames = sourceNamesQuery.value;
  const baselineByPath = new Map<string, TypingInputEnvironment["sourceFiles"][number]>();
  const sourcePathKeys = new Set<string>();
  const projectRootFiles = [...context.project.rootFiles];

  for (const file of environment.sourceFiles) {
    const key = bindingPathKey(file.filename, environment.projectInputs.root);

    if (baselineByPath.has(key))
      pushBindingIssue(issues, {
        code: "BROWSER_GRAPH_INCOMPLETE",
        target: "browser",
        filename: file.filename,
        message: "The retained typing environment contains duplicate Program source paths.",
      });

    baselineByPath.set(key, file);
  }

  for (const filename of sourceNames) {
    if (typeof filename !== "string") {
      pushBindingIssue(issues, {
        code: "BROWSER_GRAPH_INCOMPLETE",
        target: "browser",
        message: "The actual Program source inventory contains a non-string filename.",
      });

      continue;
    }

    const key = bindingPathKey(filename, environment.projectInputs.root);

    if (sourcePathKeys.has(key))
      pushBindingIssue(issues, {
        code: "BROWSER_GRAPH_INCOMPLETE",
        target: "browser",
        filename,
        message: "The actual Program source inventory contains duplicate source identities.",
      });

    sourcePathKeys.add(key);
  }

  if (
    !sameBindingPathInventory(
      sourceNames,
      environment.sourceFiles.map((source) => source.filename),
      environment.projectInputs.root,
    ) ||
    !sameBindingPathInventory(
      projectRootFiles,
      environment.rootFiles,
      environment.projectInputs.root,
    )
  )
    pushBindingIssue(issues, {
      code: "BROWSER_GRAPH_INCOMPLETE",
      target: "browser",
      message:
        "The actual Program roots or sources differ from the retained complete input inventory.",
    });

  const population: BrowserModuleProgramSourceObservation[] = [];

  for (const filename of sourceNames) {
    if (typeof filename !== "string") continue;

    const sourceQuery = await queryBindingProject(
      context,
      [context],
      issues,
      filename,
      undefined,
      () => context.project!.program.getSourceFile(filename),
    );

    if (!sourceQuery.ok || !sourceQuery.value) {
      pushBindingIssue(issues, {
        code: "PROGRAM_SOURCE_MISSING",
        target: "browser",
        filename,
        message: "A source named by the active Program inventory has no current SourceFile.",
      });

      continue;
    }

    const metadataQuery = await queryBindingProject(
      context,
      [context],
      issues,
      filename,
      undefined,
      () => context.project!.program.getSourceFileMetadata(filename),
    );

    if (!metadataQuery.ok || !metadataQuery.value) {
      pushBindingIssue(issues, {
        code: "BROWSER_GRAPH_INCOMPLETE",
        target: "browser",
        filename,
        message: "The active Program did not expose module metadata for one source file.",
      });

      continue;
    }

    const source = sourceQuery.value;
    const metadata = metadataQuery.value;
    const key = bindingPathKey(filename, environment.projectInputs.root);
    const expected = baselineByPath.get(key);
    const sourceDigest = bindingDigest(source.text);

    if (
      !expected ||
      bindingPathKey(source.fileName, environment.projectInputs.root) !== key ||
      source.text !== expected.source ||
      sourceDigest !== expected.digest ||
      metadata.isDefaultLibrary !== expected.isDefaultLibrary ||
      metadata.isFromExternalLibrary !== expected.isFromExternalLibrary ||
      metadata.packageJsonType !== expected.packageJsonType ||
      bindingPathKey(metadata.packageJsonDirectory, environment.projectInputs.root) !==
        bindingPathKey(expected.packageJsonDirectory, environment.projectInputs.root) ||
      metadata.impliedNodeFormat !== expected.impliedNodeFormat
    )
      pushBindingIssue(issues, {
        code: "PROGRAM_SOURCE_MISMATCH",
        target: "browser",
        filename: source.fileName,
        message:
          "The current Program source bytes or module metadata differ from their retained input capture.",
      });

    population.push(
      Object.freeze({
        filename: source.fileName,
        sourceDigest,
        isDeclarationFile: source.isDeclarationFile,
        isDefaultLibrary: metadata.isDefaultLibrary,
        isFromExternalLibrary: metadata.isFromExternalLibrary,
        packageJsonType: metadata.packageJsonType,
        packageJsonDirectory: metadata.packageJsonDirectory,
        impliedNodeFormat: metadata.impliedNodeFormat,
      }),
    );
  }

  if (population.length !== baselineByPath.size)
    pushBindingIssue(issues, {
      code: "BROWSER_GRAPH_INCOMPLETE",
      target: "browser",
      message: "The Program inventory read did not account for every retained source file.",
    });

  return Object.freeze(population);
}

function linkedBrowserDeclaration(
  context: BindingSessionContext,
  filename: string,
  population: readonly BrowserModuleProgramSourceObservation[],
): BrowserModuleProgramSourceObservation | undefined {
  const typing = context.liveTyping;
  const identity = context.resolver?.capturedPathIdentity(filename);

  if (!typing || !identity) return undefined;

  const { environment, currentHost } = typing;
  const { root, additionalFiles } = environment.projectInputs;
  const requested = bindingPathKey(filename, root);
  const canonical = bindingPathKey(identity.canonicalPath, root);

  if (requested === canonical) return undefined;

  const observations = currentHost.observations.filter(
    (row) => row.operation === "realpath" && bindingPathKey(row.path, root) === requested,
  );

  if (
    observations.length === 0 ||
    observations.some(
      (row) => typeof row.result !== "string" || bindingPathKey(row.result, root) !== canonical,
    )
  )
    return undefined;

  const matches = (path: string) =>
    bindingPathKey(path, root) === canonical || sameBindingCapturedPath(context, filename, path);

  if (
    environment.rootFiles.filter(matches).length !== 1 ||
    additionalFiles.filter((file) => matches(file.filename)).length !== 1
  )
    return undefined;

  const sources = population.filter((file) => matches(file.filename));
  const actual = sources[0];

  if (
    sources.length !== 1 ||
    !actual?.isDeclarationFile ||
    bindingPathKey(actual.filename, root) !== canonical ||
    !sameBindingCapturedPath(context, filename, actual.filename)
  )
    return undefined;

  return actual;
}

function browserBindingRootFacts(
  context: BindingSessionContext,
  programPopulation: readonly BrowserModuleProgramSourceObservation[],
  issues: BindingReadIssue[],
): readonly BrowserBindingRootSourceFact[] {
  const environment = context.liveTyping?.environment;
  const origin = context.origin;
  const project = context.project;

  if (!environment || !origin || !project) return Object.freeze([]);

  const rootFiles = [...project.rootFiles];
  const rootFileKeys = rootFiles.map((filename) =>
    bindingPathKey(filename, environment.projectInputs.root),
  );
  const rootKeys = new Set(rootFileKeys);

  if (rootKeys.size !== rootFileKeys.length)
    pushBindingIssue(issues, {
      code: "BROWSER_GRAPH_INCOMPLETE",
      target: "browser",
      message: "The actual Program root inventory contains duplicate source identities.",
    });
  const programByPath = new Map(
    programPopulation.map((source) => [
      bindingPathKey(source.filename, environment.projectInputs.root),
      source,
    ]),
  );
  const roots = new Map<string, BrowserBindingRootSourceFact>();

  const add = (
    filename: string,
    source: string,
    sourceDigest: string,
    owner: BrowserBindingRootSourceFact["owner"],
    requireProgramBytes = true,
  ): void => {
    const key = bindingPathKey(filename, environment.projectInputs.root);

    if (!rootKeys.has(key)) return;

    const direct = programByPath.get(key);
    const linked =
      !direct && owner === "additional-file"
        ? linkedBrowserDeclaration(context, filename, programPopulation)
        : undefined;
    const actual = direct ?? linked;

    if (
      !actual ||
      (requireProgramBytes && actual.sourceDigest !== sourceDigest) ||
      bindingDigest(source) !== sourceDigest
    ) {
      pushBindingIssue(issues, {
        code: "BROWSER_GRAPH_INCOMPLETE",
        target: "browser",
        filename,
        message: "A Program root does not match its exact compiler-owned source input.",
      });

      return;
    }

    const existing = roots.get(key);

    if (existing) {
      if (existing.source !== source || existing.sourceDigest !== sourceDigest) {
        pushBindingIssue(issues, {
          code: "ROOT_SELECTOR_AMBIGUOUS",
          target: "browser",
          filename,
          message: "Two captured source owners disagree on the bytes of one Program root.",
        });

        return;
      }

      if (existing.owner === "checked-module" || existing.owner === owner) return;

      if (owner === "checked-module" || owner === "checking-root")
        roots.set(key, Object.freeze({ filename, source, sourceDigest, owner }));

      return;
    }

    roots.set(
      key,
      Object.freeze({
        filename,
        source,
        sourceDigest,
        owner,
        ...(linked ? { linkedProgramFilename: linked.filename } : {}),
      }),
    );
  };

  for (const module of origin.population)
    add(module.filename, module.source, module.sourceDigest, "checked-module", false);

  for (const checkingRoot of environment.projectInputs.checkingRoots)
    add(checkingRoot.filename, checkingRoot.source, checkingRoot.digest, "checking-root");

  const modules = origin.population.map(({ filename, source }) => ({ filename, source }));
  const routeSession = checkedRouteSessions.get(origin.session);
  // Browser checking uses authored Page parameter aliases, even when the alias map is empty.
  const pageDeclarations =
    routeSession && routeSession.routeMode !== "static"
      ? generateCheckingPageDeclarations(
          modules,
          environment.projectInputs.root,
          routeSession.staticRoutesWithoutEntries,
        )
      : generatePageDeclarations(modules, { root: environment.projectInputs.root });
  const pageKey = bindingPathKey(
    pageDeclarations.declaration.filename,
    environment.projectInputs.root,
  );
  const pageSource = programByPath.get(pageKey);
  const additionalPage = environment.projectInputs.additionalFiles.find(
    (file) => bindingPathKey(file.filename, environment.projectInputs.root) === pageKey,
  );
  const generatedPageWins =
    pageSource?.sourceDigest === bindingDigest(pageDeclarations.declaration.source) &&
    (!additionalPage?.source || additionalPage.source.includes(PAGE_DECLARATION_MARKER));
  const jsxFilename = join(environment.projectInputs.root, ".hesperia", "jsx.d.ts");
  const jsxSource = jsxDeclarations();
  const jsxKey = bindingPathKey(jsxFilename, environment.projectInputs.root);

  if (generatedPageWins)
    add(
      pageDeclarations.declaration.filename,
      pageDeclarations.declaration.source,
      bindingDigest(pageDeclarations.declaration.source),
      "compiler-generated",
    );

  for (const additionalFile of environment.projectInputs.additionalFiles) {
    if (!additionalFile.filename.endsWith(".d.ts")) continue;

    const key = bindingPathKey(additionalFile.filename, environment.projectInputs.root);

    if ((key === pageKey && generatedPageWins) || key === jsxKey) continue;

    add(additionalFile.filename, additionalFile.source, additionalFile.digest, "additional-file");
  }

  add(jsxFilename, jsxSource, bindingDigest(jsxSource), "compiler-generated");

  const coveredRootKeys = new Set(roots.keys());

  for (const filename of rootFiles) {
    const key = bindingPathKey(filename, environment.projectInputs.root);

    if (!coveredRootKeys.has(key))
      pushBindingIssue(issues, {
        code: "BROWSER_GRAPH_INCOMPLETE",
        target: "browser",
        filename,
        message:
          "A real Program root has no exact checking, additional-file, module, or compiler-generated owner.",
      });
  }

  if (roots.size !== rootKeys.size)
    pushBindingIssue(issues, {
      code: "BROWSER_GRAPH_INCOMPLETE",
      target: "browser",
      message: "The captured root owners do not cover the complete actual Program root inventory.",
    });

  return Object.freeze([...roots.values()]);
}

function sameBindingPathInventory(
  left: readonly string[],
  right: readonly string[],
  root: string,
): boolean {
  if (left.length !== right.length) return false;

  const leftKeys = left.map((filename) => bindingPathKey(filename, root)).sort();
  const rightKeys = right.map((filename) => bindingPathKey(filename, root)).sort();

  return leftKeys.every((key, index) => key === rightKeys[index]);
}

function sameBrowserProgramPopulation(
  left: readonly BrowserModuleProgramSourceObservation[],
  right: readonly BrowserModuleProgramSourceObservation[],
): boolean {
  if (left.length !== right.length) return false;

  const byPath = new Map(left.map((source) => [normalize(resolve(source.filename)), source]));

  return right.every((source) => {
    const previous = byPath.get(normalize(resolve(source.filename)));

    return (
      previous !== undefined &&
      previous.sourceDigest === source.sourceDigest &&
      previous.isDeclarationFile === source.isDeclarationFile &&
      previous.isDefaultLibrary === source.isDefaultLibrary &&
      previous.isFromExternalLibrary === source.isFromExternalLibrary &&
      previous.packageJsonType === source.packageJsonType &&
      normalize(resolve(previous.packageJsonDirectory)) ===
        normalize(resolve(source.packageJsonDirectory)) &&
      previous.impliedNodeFormat === source.impliedNodeFormat
    );
  });
}

function sameNativeOwnerDeclarationRecords(
  left: readonly NativeOwnerDeclarationObservation[],
  right: readonly NativeOwnerDeclarationObservation[],
): boolean {
  if (left.length !== right.length) return false;

  const key = (declaration: NativeOwnerDeclarationObservation) =>
    [
      declaration.role,
      normalize(declaration.filename),
      declaration.sourceDigest,
      normalize(declaration.packageJsonDirectory),
      declaration.syntaxKind,
      declaration.start,
      declaration.end,
      declaration.textDigest,
    ].join("\0");
  const leftKeys = left.map(key).sort();
  const rightKeys = right.map(key).sort();

  return leftKeys.every((value, index) => value === rightKeys[index]);
}

function validateBrowserModuleBindingPopulation(
  capture: MutableBindingTargetCapture,
  roots: readonly BrowserBindingRootSourceFact[],
  programPopulation: readonly BrowserModuleProgramSourceObservation[],
  environment: TypingInputEnvironment | undefined,
  issues: BindingReadIssue[],
): void {
  if (!environment) {
    pushBindingIssue(issues, {
      code: "LIVE_WITNESS_UNAVAILABLE",
      target: "browser",
      message: "The module-binding population has no retained source environment to join.",
    });

    return;
  }

  const sourceRoot = environment.projectInputs.root;
  const programByPath = new Map(
    programPopulation.map((source) => [bindingPathKey(source.filename, sourceRoot), source]),
  );
  const expectedRootPaths = new Set(roots.map((root) => bindingPathKey(root.filename, sourceRoot)));
  const observedRootPaths = new Set(
    capture.roots.map((root) => bindingPathKey(root.filename, sourceRoot)),
  );
  const rootsComplete =
    expectedRootPaths.size === roots.length &&
    observedRootPaths.size === capture.roots.length &&
    capture.roots.length === roots.length &&
    capture.roots.every((root) => {
      const source = root.programFilename
        ? programByPath.get(bindingPathKey(root.programFilename, sourceRoot))
        : undefined;

      return (
        root.owner !== "unowned" &&
        root.owner !== "ambiguous" &&
        root.programFilename !== undefined &&
        root.programSourceDigest !== undefined &&
        source !== undefined &&
        source.sourceDigest === root.programSourceDigest &&
        expectedRootPaths.has(bindingPathKey(root.filename, sourceRoot))
      );
    });

  if (!rootsComplete)
    pushBindingIssue(issues, {
      code: "BROWSER_GRAPH_INCOMPLETE",
      target: "browser",
      message:
        "The actual Program roots do not have a complete one-to-one set of owned binding roots.",
    });

  const programComplete =
    programPopulation.length === environment.sourceFiles.length &&
    sameBindingPathInventory(
      programPopulation.map((source) => source.filename),
      environment.sourceFiles.map((source) => source.filename),
      sourceRoot,
    );

  if (!programComplete)
    pushBindingIssue(issues, {
      code: "BROWSER_GRAPH_INCOMPLETE",
      target: "browser",
      message:
        "The binding source inventory does not cover the finalized actual Program population.",
    });

  const requestKeys = new Set<string>();
  const requestsAndDeclarationsComplete =
    capture.requests.length === capture.requestRecords.length &&
    capture.requests.every((request, index) => {
      const record = capture.requestRecords[index];
      const importer = programByPath.get(bindingPathKey(request.importer.filename, sourceRoot));
      const unsupportedRequest =
        request.request.kind === "unsupported" ||
        request.request.kind === "dynamic-import-nonliteral" ||
        !request.request.specifier;
      const keyIsUnique = record !== undefined && !requestKeys.has(record.key);

      if (record) requestKeys.add(record.key);

      return (
        record !== undefined &&
        record.observation === request &&
        keyIsUnique &&
        !unsupportedRequest &&
        importer !== undefined &&
        importer.sourceDigest === request.importer.sourceDigest &&
        request.declarations.every((declaration) => {
          const declarationSource = programByPath.get(
            bindingPathKey(declaration.filename, sourceRoot),
          );

          return (
            declarationSource !== undefined &&
            declarationSource.sourceDigest === declaration.sourceDigest &&
            declaration.start >= 0 &&
            declaration.end >= declaration.start &&
            declaration.textDigest.length > 0
          );
        })
      );
    });

  if (!requestsAndDeclarationsComplete)
    pushBindingIssue(issues, {
      code: "BROWSER_GRAPH_INCOMPLETE",
      target: "browser",
      message:
        "The actual module request or declaration population is unsupported, incomplete, or detached from Program sources.",
    });

  if (!capture.resolver || capture.resolver.generatedAliasOrigins.state !== "captured")
    pushBindingIssue(issues, {
      code: "RESOLVER_SNAPSHOT_UNAVAILABLE",
      target: "browser",
      message:
        "The browser binding population lacks a complete same-session resolver alias and edge snapshot.",
    });
}

function sameResolverPathIdentityPopulation(
  left: CapturedResolverObservation,
  right: CapturedResolverObservation,
): boolean {
  return (
    left.pathIdentities.length === right.pathIdentities.length &&
    left.pathIdentities.every((identity, index) => {
      const other = right.pathIdentities[index];

      return (
        other !== undefined &&
        normalize(identity.lexicalPath) === normalize(other.lexicalPath) &&
        normalize(identity.canonicalPath) === normalize(other.canonicalPath)
      );
    })
  );
}

function sameTypingHostObservation(
  left: LiveTypingCapture["currentHost"] | undefined,
  right: LiveTypingCapture["currentHost"] | undefined,
): boolean {
  return (
    left !== undefined &&
    right !== undefined &&
    left.delegated === right.delegated &&
    left.lateObservation === right.lateObservation &&
    JSON.stringify(left.observations) === JSON.stringify(right.observations)
  );
}

function sameBrowserBindingRootFacts(
  left: readonly BrowserBindingRootSourceFact[],
  right: readonly BrowserBindingRootSourceFact[],
): boolean {
  if (left.length !== right.length) return false;

  const byPath = new Map(left.map((root) => [normalize(resolve(root.filename)), root]));

  return right.every((root) => {
    const previous = byPath.get(normalize(resolve(root.filename)));

    return (
      previous !== undefined &&
      previous.source === root.source &&
      previous.sourceDigest === root.sourceDigest &&
      previous.linkedProgramFilename === root.linkedProgramFilename &&
      previous.owner === root.owner
    );
  });
}

function sameCapturedCheckingInputInventory(
  left: readonly CapturedCheckingInput[],
  right: readonly CapturedCheckingInput[],
): boolean {
  return left.length === right.length && left.every((input, index) => input === right[index]);
}

function closeBrowserExternalResolverAssociation(
  context: BindingSessionContext,
  resolver: CapturedResolverObservation | undefined,
  issues: BindingReadIssue[],
): void {
  const association = context.externalResolverAssociation;

  if (!association) return;

  const environment = context.liveTyping?.environment;

  if (
    issues.length === 0 &&
    context.session &&
    !context.liveTyping?.currentHost.delegated &&
    !context.liveTyping?.currentHost.lateObservation &&
    context.resolver === association.resolver &&
    checkedSessionModuleResolver(context.session) === association.resolver &&
    environment?.projectInputs.externalResolverProvided === true &&
    environment.gaps.includes("external-resolution-object-unowned") &&
    resolver?.generatedAliasOrigins.state === "captured" &&
    resolver.effectiveConditions.includes("browser") &&
    environment.resolutionConditions !== undefined &&
    sameStrings(
      [...resolver.effectiveConditions].sort(),
      [...environment.resolutionConditions].sort(),
    )
  ) {
    association.state = "closed";

    return;
  }

  pushBindingIssue(issues, {
    code: "RESOLVER_SNAPSHOT_UNAVAILABLE",
    target: "browser",
    message:
      "The supplied resolver gap lacks an intact same-session source, edge, manifest, condition, alias, and path snapshot.",
  });
}

function createBrowserModuleBindingsEvidence(
  capture: MutableBindingTargetCapture,
  programPopulation: readonly BrowserModuleProgramSourceObservation[],
  executableModules: readonly BrowserExecutableModule[],
  externalResolverProvided: boolean,
  externalOwnershipClosed: boolean,
): BrowserModuleBindingsEvidence {
  if (!capture.resolver)
    throw new Error("A complete browser module capture requires its resolver inventory.");

  const environment = capture.liveTyping.environment;

  if (!environment)
    throw new Error("A complete browser module capture requires its retained typing environment.");

  const target = freezeBindingTarget(capture);
  const preservedOutOfScopeTypingGaps = Object.freeze(
    [...new Set(environment.gaps.filter(isBrowserModuleOutOfScopeTypingGap))].sort(),
  );
  const resolverAssociation: BrowserModuleResolverAssociationObservation = Object.freeze({
    kind: "session-registered",
    origin: externalResolverProvided ? "checking-options" : "checker-created",
    ...(externalOwnershipClosed
      ? { externalOwnershipClosure: "same-session-object-and-complete-population" as const }
      : {}),
    effectiveConditions: capture.resolver.effectiveConditions,
  });

  return Object.freeze({
    ...target,
    target: "browser",
    proofScope: "browser-module-bindings",
    bindingCompleteness: Object.freeze({
      scope: "browser-module-bindings",
      session: "same-session-current",
      typingInputs: "same-owner-current",
      sdkExecutableInputs: "initial-final-match",
      host: "current-without-delegation-or-late-observation",
      program: "complete-source-inventory",
      roots: "complete-owned-population",
      requestsAndDeclarations: "complete-binding-population",
      executableModules: "complete-package-closure",
      resolver: "complete-same-session-population",
      queryCapsules: "not-captured",
      routeRoles: "not-captured",
      styleRoles: "not-captured",
    }),
    preservedOutOfScopeTypingGaps,
    programPopulation: Object.freeze([...programPopulation]),
    executableModules,
    resolverAssociation,
    resolver: capture.resolver,
  });
}

function unprovedBrowserModuleBindings(
  issues: readonly BindingReadIssue[],
): BrowserModuleBindingsCaptureResult {
  const deduplicated = deduplicateBindingIssues(
    issues.length > 0
      ? issues
      : [
          {
            code: "BROWSER_GRAPH_INCOMPLETE",
            target: "browser",
            message: "The browser binding population could not be authenticated.",
          },
        ],
  );

  return Object.freeze({ kind: "unproved", issues: deduplicated });
}

function unprovedBrowserModuleBindingsRead(
  issues: readonly BindingReadIssue[],
): BrowserModuleBindingsReadResult {
  const deduplicated = deduplicateBindingIssues(
    issues.length > 0
      ? issues
      : [
          {
            code: "BROWSER_GRAPH_INCOMPLETE",
            target: "browser",
            message: "The issued browser binding evidence could not be authenticated.",
          },
        ],
  );

  return Object.freeze({ kind: "unproved", issues: deduplicated });
}

function liveTypingView(context: BindingSessionContext): LiveTypingCapture {
  const environment = context.liveTyping?.environment;
  const currentHost = context.liveTyping?.currentHost;
  const gaps = [...(environment?.gaps ?? [])];

  if (!environment) gaps.push("live-typing-state-unavailable");
  if (currentHost?.delegated) gaps.push("reader-current-host-delegated");
  if (currentHost?.lateObservation) gaps.push("reader-current-host-late-observation");

  return Object.freeze({
    ...(environment ? { environment } : {}),
    ...(currentHost ? { currentHost } : {}),
    gaps: Object.freeze(gaps),
  });
}

function resolveBindingRootOwner(
  context: BindingSessionContext,
  root: CapturedCheckingModules["sourceFacts"][number] | BrowserBindingRootSourceFact,
  issues: BindingReadIssue[],
): BindingRootOwner {
  const environment = context.liveTyping?.environment;
  const projectRoot = environment?.projectInputs.root;
  const rootKey = bindingPathKey(root.filename, projectRoot);
  const requestedOwner = "owner" in root ? root.owner : undefined;

  if (requestedOwner === "compiler-generated") {
    const programFilename = isAbsolute(root.filename)
      ? resolve(root.filename)
      : resolve(projectRoot ?? process.cwd(), root.filename);

    return {
      observation: Object.freeze({
        filename: root.filename,
        sourceDigest: root.sourceDigest,
        owner: "compiler-generated",
        programFilename,
      }),
      programFilename,
      expectedProgramSource: root.source,
    };
  }

  const populationMatches =
    context.origin?.population.filter(
      (item) =>
        bindingPathKey(item.filename, projectRoot) === rootKey &&
        item.source === root.source &&
        item.sourceDigest === root.sourceDigest,
    ) ?? [];
  const populationPathMatches =
    context.origin?.population.filter(
      (item) => bindingPathKey(item.filename, projectRoot) === rootKey,
    ) ?? [];
  const checkingRoots = environment?.projectInputs.checkingRoots ?? [];
  const checkingMatches = checkingRoots.filter(
    (item) =>
      bindingPathKey(item.filename, projectRoot) === rootKey &&
      item.source === root.source &&
      item.digest === root.sourceDigest,
  );
  const checkingPathMatches = checkingRoots.filter(
    (item) => bindingPathKey(item.filename, projectRoot) === rootKey,
  );
  const additionalFiles = environment?.projectInputs.additionalFiles ?? [];
  const additionalMatches = additionalFiles.filter(
    (item) =>
      bindingPathKey(item.filename, projectRoot) === rootKey &&
      item.source === root.source &&
      item.digest === root.sourceDigest,
  );
  const additionalPathMatches = additionalFiles.filter(
    (item) => bindingPathKey(item.filename, projectRoot) === rootKey,
  );

  if (
    populationPathMatches.some(
      (item) => item.source !== root.source || item.sourceDigest !== root.sourceDigest,
    ) ||
    checkingPathMatches.some(
      (item) => item.source !== root.source || item.digest !== root.sourceDigest,
    ) ||
    (requestedOwner !== undefined &&
      additionalPathMatches.some(
        (item) => item.source !== root.source || item.digest !== root.sourceDigest,
      )) ||
    populationMatches.length > 1 ||
    checkingMatches.length > 1 ||
    (requestedOwner !== undefined && additionalMatches.length > 1)
  ) {
    pushBindingIssue(issues, {
      code: "ROOT_SELECTOR_AMBIGUOUS",
      target: context.target,
      filename: root.filename,
      message:
        "The root selector has conflicting or multiple exact owners in this checker session.",
    });

    return {
      observation: Object.freeze({
        filename: root.filename,
        sourceDigest: root.sourceDigest,
        owner: "ambiguous",
      }),
      programFilename: "",
      expectedProgramSource: "",
    };
  }

  if (populationMatches.length === 1) {
    const module = populationMatches[0]!;
    const view = context.session?.views.get(module.nativeKey);
    const viewOwned = context.origin?.viewEntries.some(
      ([filename, retained]) =>
        normalize(filename) === normalize(module.nativeKey) && retained === view,
    );

    if (!view || !viewOwned) {
      pushBindingIssue(issues, {
        code: "ROOT_SELECTOR_UNOWNED",
        target: context.target,
        filename: root.filename,
        message: "The checked module has no matching source view retained by its origin owner.",
      });

      return {
        observation: Object.freeze({
          filename: root.filename,
          sourceDigest: root.sourceDigest,
          owner: "unowned",
        }),
        programFilename: "",
        expectedProgramSource: "",
      };
    }

    if (checkingMatches.length === 1 && checkingMatches[0]!.source !== module.source) {
      pushBindingIssue(issues, {
        code: "ROOT_SELECTOR_AMBIGUOUS",
        target: context.target,
        filename: root.filename,
        message: "The checking-root and checked-module owners disagree on the exact source bytes.",
      });

      return {
        observation: Object.freeze({
          filename: root.filename,
          sourceDigest: root.sourceDigest,
          owner: "ambiguous",
        }),
        programFilename: "",
        expectedProgramSource: "",
      };
    }

    return {
      observation: Object.freeze({
        filename: root.filename,
        sourceDigest: root.sourceDigest,
        owner: "checked-module",
        programFilename: module.nativeKey,
      }),
      programFilename: module.nativeKey,
      expectedProgramSource: view.source,
    };
  }

  if (checkingMatches.length === 1 && environment) {
    const checkingRoot = checkingMatches[0]!;
    const programFilename = isAbsolute(checkingRoot.filename)
      ? resolve(checkingRoot.filename)
      : resolve(environment.projectInputs.root, checkingRoot.filename);

    return {
      observation: Object.freeze({
        filename: root.filename,
        sourceDigest: root.sourceDigest,
        owner: "checking-root",
        programFilename,
      }),
      programFilename,
      expectedProgramSource: checkingRoot.source,
    };
  }

  if (requestedOwner === "additional-file" && additionalMatches.length === 1 && environment) {
    const additionalFile = additionalMatches[0]!;
    const programFilename =
      ("owner" in root ? root.linkedProgramFilename : undefined) ??
      resolve(environment.projectInputs.root, additionalFile.filename);

    return {
      observation: Object.freeze({
        filename: root.filename,
        sourceDigest: root.sourceDigest,
        owner: "additional-file",
        programFilename,
      }),
      programFilename,
      expectedProgramSource: additionalFile.source,
    };
  }

  pushBindingIssue(issues, {
    code: "ROOT_SELECTOR_UNOWNED",
    target: context.target,
    filename: root.filename,
    message:
      "The selector does not match one exact checking-root, additional-file, or checked-module source owner.",
  });

  return {
    observation: Object.freeze({
      filename: root.filename,
      sourceDigest: root.sourceDigest,
      owner: "unowned",
    }),
    programFilename: "",
    expectedProgramSource: "",
  };
}

async function observeGeneratedAliasAnchors(
  context: BindingSessionContext,
  contexts: readonly BindingSessionContext[],
  resolver: CapturedResolverObservation | undefined,
  issues: BindingReadIssue[],
): Promise<readonly BindingGeneratedAliasAnchorObservation[]> {
  if (!resolver || resolver.generatedAliasOrigins.state !== "captured") return Object.freeze([]);

  const anchors: BindingGeneratedAliasAnchorObservation[] = [];

  for (const origin of resolver.generatedAliasOrigins.records) {
    if (context.halted) {
      anchors.push(
        Object.freeze({
          origin,
          state: "unavailable",
          issuerOwner: "unavailable",
          requests: Object.freeze([]),
        }),
      );

      continue;
    }

    const owner = resolveBindingGeneratedAliasIssuerOwner(context, origin, resolver, issues);

    if (
      !owner.programFilename ||
      owner.observation.owner === "unowned" ||
      owner.observation.owner === "ambiguous"
    ) {
      anchors.push(
        Object.freeze({
          origin,
          state: "unavailable",
          issuerOwner: owner.observation.owner,
          requests: Object.freeze([]),
        }),
      );

      continue;
    }

    const query = await queryBindingProject(
      context,
      contexts,
      issues,
      owner.programFilename,
      origin.requestSpecifier,
      () => context.project!.program.getSourceFile(owner.programFilename!),
    );

    if (!query.ok || !query.value) {
      if (query.ok)
        pushBindingIssue(issues, {
          code: "GENERATED_ALIAS_ANCHOR_UNAVAILABLE",
          target: context.target,
          filename: owner.programFilename,
          message: "The origin issuer has no SourceFile in this actual checking Program.",
          specifier: origin.requestSpecifier,
        });

      anchors.push(
        Object.freeze({
          origin,
          state: "unavailable",
          issuerOwner: owner.observation.owner,
          requests: Object.freeze([]),
        }),
      );

      continue;
    }

    const sourceFile = query.value;
    const expectedIdentity = context.resolver?.capturedPathIdentity(owner.programFilename);
    const actualIdentity = context.resolver?.capturedPathIdentity(sourceFile.fileName);
    const sourceDigest = authenticatedProgramSourceDigest(
      context,
      sourceFile,
      owner.expectedProgramSource,
    );
    const pathMatches =
      expectedIdentity !== undefined &&
      actualIdentity !== undefined &&
      normalize(expectedIdentity.canonicalPath) === normalize(actualIdentity.canonicalPath);

    if (!pathMatches || sourceFile.text !== owner.expectedProgramSource || !sourceDigest) {
      pushBindingIssue(issues, {
        code: pathMatches ? "PROGRAM_SOURCE_MISMATCH" : "PATH_IDENTITY_NOT_CAPTURED",
        target: context.target,
        filename: sourceFile.fileName,
        message:
          "The origin issuer Program source path or full bytes do not join its retained source view.",
        specifier: origin.requestSpecifier,
      });
      anchors.push(
        Object.freeze({
          origin,
          state: "unavailable",
          issuerOwner: owner.observation.owner,
          requests: Object.freeze([]),
        }),
      );

      continue;
    }

    let parsed: readonly ParsedBindingRequest[];

    try {
      parsed = collectBindingRequests(sourceFile);
    } catch (error) {
      pushBindingIssue(issues, {
        code: "QUERY_FAILED",
        target: context.target,
        filename: sourceFile.fileName,
        message:
          "The actual origin issuer Program AST could not be read" +
          (error instanceof Error && error.message ? ": " + error.message : "."),
        specifier: origin.requestSpecifier,
      });
      anchors.push(
        Object.freeze({
          origin,
          state: "unavailable",
          issuerOwner: owner.observation.owner,
          programSource: Object.freeze({ filename: sourceFile.fileName, sourceDigest }),
          requests: Object.freeze([]),
        }),
      );

      continue;
    }

    const requests: BindingGeneratedAliasAnchorObservation["requests"][number][] = [];
    let matchedOriginRequest = false;

    for (const request of parsed) {
      if (
        request.kind !== "import" ||
        (request.specifier !== origin.requestSpecifier &&
          request.specifier !== origin.aliasSpecifier)
      )
        continue;

      const relation =
        request.specifier === origin.requestSpecifier ? "package-request" : "generated-alias";
      const valueImport = isRuntimeValueImport(request);
      const matchingEdges = valueImport
        ? resolver.edges.filter(
            (edge) =>
              actualIdentity !== undefined &&
              normalize(edge.from) === normalize(actualIdentity.canonicalPath) &&
              edge.specifier === request.specifier,
          )
        : [];
      const edge = matchingEdges.length === 1 ? matchingEdges[0] : undefined;
      const edgeMatchesOrigin =
        valueImport &&
        edge !== undefined &&
        (relation === "package-request"
          ? bindingAliasPackageEdgeMatches(origin, edge, resolver)
          : bindingAliasGeneratedEdgeMatches(origin, edge, resolver));

      if (edgeMatchesOrigin) matchedOriginRequest = true;

      if (valueImport && !edgeMatchesOrigin)
        pushBindingIssue(issues, {
          code: "GENERATED_ALIAS_ANCHOR_UNAVAILABLE",
          target: context.target,
          filename: sourceFile.fileName,
          message:
            matchingEdges.length === 0
              ? "The issuer value import has no exact edge in its same-session resolver."
              : matchingEdges.length > 1
                ? "The issuer value import has more than one matching same-session resolver edge."
                : "The issuer import edge does not match the captured package origin or alias target.",
          specifier: request.specifier,
        });

      requests.push(
        Object.freeze({
          relation,
          kind: "import",
          specifier: request.specifier!,
          typeOnly: request.typeOnly,
          valueImport,
          bindings: request.bindings,
          checkedSpan: Object.freeze({
            start: request.requestNode.getStart(sourceFile),
            end: request.requestNode.getEnd(),
          }),
          textDigest: bindingDigest(request.requestNode.getText(sourceFile)),
          ...(edge ? { edge: copyBindingResolutionEdge(edge) } : {}),
        }),
      );
    }

    const state = matchedOriginRequest ? "observed" : "unavailable";

    if (!matchedOriginRequest)
      pushBindingIssue(issues, {
        code: "GENERATED_ALIAS_ANCHOR_UNAVAILABLE",
        target: context.target,
        filename: sourceFile.fileName,
        message:
          "The authenticated issuer Program source has no matching value import with an exact resolver edge for this alias origin.",
        specifier: origin.requestSpecifier,
      });

    anchors.push(
      Object.freeze({
        origin,
        state,
        issuerOwner: owner.observation.owner,
        programSource: Object.freeze({ filename: sourceFile.fileName, sourceDigest }),
        requests: Object.freeze(requests),
      }),
    );
  }

  return Object.freeze(anchors);
}

function resolveBindingGeneratedAliasIssuerOwner(
  context: BindingSessionContext,
  origin: CapturedGeneratedAliasOrigin,
  resolver: CapturedResolverObservation,
  issues: BindingReadIssue[],
): BindingRootOwner {
  const issuerSources = resolver.sources.filter(
    (source) =>
      sameBindingCapturedPath(context, source.filename, origin.issuerFilename) &&
      source.digest === origin.issuerSourceDigest &&
      bindingDigest(source.source) === source.digest,
  );

  if (issuerSources.length !== 1) {
    const owner: BindingRootObservation["owner"] =
      issuerSources.length > 1 ? "ambiguous" : "unowned";

    pushBindingIssue(issues, {
      code: "GENERATED_ALIAS_ANCHOR_UNAVAILABLE",
      target: context.target,
      filename: origin.issuerFilename,
      message:
        issuerSources.length === 0
          ? "The issuer has no unique already-captured source and path identity in this resolver."
          : "The resolver has multiple captured issuer source owners for one canonical path.",
      specifier: origin.requestSpecifier,
    });

    return {
      observation: Object.freeze({
        filename: origin.issuerFilename,
        sourceDigest: origin.issuerSourceDigest,
        owner,
      }),
      programFilename: "",
      expectedProgramSource: "",
    };
  }

  const issuer = issuerSources[0]!;
  const owner = resolveBindingRootOwner(
    context,
    {
      filename: issuer.filename,
      source: issuer.source,
      sourceDigest: issuer.digest,
    },
    issues,
  );

  if (
    !owner.programFilename ||
    owner.observation.owner === "unowned" ||
    owner.observation.owner === "ambiguous"
  ) {
    pushBindingIssue(issues, {
      code: "GENERATED_ALIAS_ANCHOR_UNAVAILABLE",
      target: context.target,
      filename: origin.issuerFilename,
      message: "The captured issuer has no authenticated Project source owner.",
      specifier: origin.requestSpecifier,
    });
  }

  return owner;
}

function sameBindingCapturedPath(
  context: BindingSessionContext,
  left: string,
  right: string,
): boolean {
  const leftIdentity = context.resolver?.capturedPathIdentity(left);
  const rightIdentity = context.resolver?.capturedPathIdentity(right);

  return (
    leftIdentity !== undefined &&
    rightIdentity !== undefined &&
    normalize(leftIdentity.canonicalPath) === normalize(rightIdentity.canonicalPath)
  );
}

function isRuntimeValueImport(request: ParsedBindingRequest): boolean {
  if (request.typeOnly || request.kind !== "import") return false;

  return request.bindings.length === 0 || request.bindings.some((binding) => !binding.typeOnly);
}

function isRuntimeBindingRequest(
  request: Pick<ParsedBindingRequest, "kind" | "bindings" | "typeOnly">,
): boolean {
  if (request.typeOnly) return false;

  if (request.kind === "import" || request.kind === "export" || request.kind === "require-literal")
    return request.bindings.length === 0 || request.bindings.some((binding) => !binding.typeOnly);

  return request.kind === "dynamic-import-literal";
}

function copyBindingResolutionEdge(
  edge: ModuleResolutionEdge,
): NonNullable<ModuleBindingObservation["edge"]> {
  return copyModuleResolutionEdgeV2(edge);
}

function bindingAliasPackageEdgeMatches(
  origin: CapturedGeneratedAliasOrigin,
  edge: ModuleResolutionEdge,
  resolver: CapturedResolverObservation,
): boolean {
  const provenance = edge.provenance;
  const sourceMatches = resolver.sources.filter(
    (source) =>
      source.filename === origin.resolvedFilename &&
      source.digest === origin.resolvedDigest &&
      bindingDigest(source.source) === source.digest,
  );
  const issuerMatches = resolver.sources.filter(
    (source) =>
      source.filename === origin.issuerFilename &&
      source.digest === origin.issuerSourceDigest &&
      bindingDigest(source.source) === source.digest,
  );
  const manifestMatches = resolver.manifests.filter(
    (manifest) =>
      manifest.filename === origin.packageManifest &&
      manifest.digest === origin.packageManifestDigest &&
      bindingDigest(manifest.source) === manifest.digest &&
      manifest.packageName === origin.packageName &&
      manifest.exportsPresent,
  );

  const packageSelectionMatches =
    sourceMatches.length === 1 &&
    issuerMatches.length === 1 &&
    manifestMatches.length === 1 &&
    sameStrings(origin.effectiveConditions, resolver.effectiveConditions) &&
    normalize(edge.from) === normalize(origin.issuerFilename) &&
    edge.specifier === origin.requestSpecifier;

  if (origin.selectionKind === "framework-package")
    return (
      packageSelectionMatches &&
      sameModuleResolutionEdgeV2(edge, origin.normalRequestEdge) &&
      origin.conditionPath[0] !== "override" &&
      (edge.outcome === "failed" ||
        sameStrings(edge.provenance.conditions, resolver.effectiveConditions))
    );

  return (
    packageSelectionMatches &&
    edge.outcome === "resolved" &&
    edge.resolvedFilename === origin.resolvedFilename &&
    edge.resolvedDigest === origin.resolvedDigest &&
    provenance !== undefined &&
    sameStrings(provenance.conditions, origin.effectiveConditions) &&
    sameStrings(provenance.conditionPath, origin.conditionPath) &&
    sameOptionalStrings(edge.conditionPath, origin.conditionPath) &&
    provenance.packageName === origin.packageName &&
    provenance.packageSubpath === origin.packageSubpath &&
    provenance.packageManifest === origin.packageManifest
  );
}

function bindingAliasGeneratedEdgeMatches(
  origin: CapturedGeneratedAliasOrigin,
  edge: ModuleResolutionEdge,
  resolver: CapturedResolverObservation,
): boolean {
  const path = edge.provenance?.conditionPath ?? edge.conditionPath;
  const sources = resolver.sources.filter(
    (source) =>
      source.filename === origin.resolvedFilename &&
      source.digest === origin.resolvedDigest &&
      bindingDigest(source.source) === source.digest,
  );

  return (
    sources.length === 1 &&
    edge.outcome === "resolved" &&
    edge.resolvedFilename === origin.resolvedFilename &&
    edge.resolvedDigest === origin.resolvedDigest &&
    edge.specifier === origin.aliasSpecifier &&
    (path?.[0] === "generated-entry" || path?.[0] === "compiler-entry") &&
    path[1] === origin.aliasSpecifier &&
    edge.provenance !== undefined &&
    sameStrings(edge.provenance.conditions, resolver.effectiveConditions) &&
    sameOptionalStrings(edge.conditionPath, path) &&
    edge.provenance.packageName === undefined &&
    edge.provenance.packageSubpath === undefined &&
    edge.provenance.packageManifest === undefined
  );
}

function findBindingGeneratedAliasForRequest(
  context: BindingSessionContext,
  resolver: CapturedResolverObservation | undefined,
  importerIdentity: string | undefined,
  request: ParsedBindingRequest,
  edge: ModuleResolutionEdge | undefined,
  selectedSource: CapturedModuleSource | undefined,
  filename: string,
  importerSourceDigest: string,
  anchors: readonly BindingGeneratedAliasAnchorObservation[],
  issues: BindingReadIssue[],
):
  | {
      readonly origin: CapturedGeneratedAliasOrigin;
      readonly relation: "package-request" | "generated-alias";
    }
  | undefined {
  if (!resolver || !request.specifier || !isRuntimeBindingRequest(request)) return undefined;

  const inventory = resolver.generatedAliasOrigins;
  const generatedEdge =
    edge?.provenance?.conditionPath[0] === "generated-entry" ||
    edge?.provenance?.conditionPath[0] === "compiler-entry";
  const candidates = inventory.records.filter(
    (origin) =>
      origin.aliasSpecifier === request.specifier ||
      (origin.requestSpecifier === request.specifier &&
        importerIdentity !== undefined &&
        sameBindingCapturedPath(context, importerIdentity, origin.issuerFilename)),
  );

  if (inventory.state !== "captured") {
    if (generatedEdge || candidates.length > 0)
      pushBindingIssue(issues, {
        code: "GENERATED_ALIAS_ORIGIN_UNAVAILABLE",
        target: context.target,
        filename,
        message:
          "The resolver alias inventory is unavailable; retained prior records cannot authorize this import.",
        specifier: request.specifier,
      });

    return undefined;
  }

  if (candidates.length === 0) {
    if (generatedEdge)
      pushBindingIssue(issues, {
        code: "GENERATED_ALIAS_ORIGIN_UNAVAILABLE",
        target: context.target,
        filename,
        message: "This generated resolver edge has no unique captured package origin.",
        specifier: request.specifier,
      });

    return undefined;
  }

  if (candidates.length !== 1) {
    pushBindingIssue(issues, {
      code: "GENERATED_ALIAS_ORIGIN_UNAVAILABLE",
      target: context.target,
      filename,
      message: "More than one same-session package origin matches this Program import.",
      specifier: request.specifier,
    });

    return undefined;
  }

  const origin = candidates[0]!;
  const relation =
    origin.aliasSpecifier === request.specifier ? "generated-alias" : "package-request";
  const originPackageEdges = resolver.edges.filter(
    (candidate) =>
      normalize(candidate.from) === normalize(origin.issuerFilename) &&
      candidate.specifier === origin.requestSpecifier,
  );
  const originPackageEdge =
    originPackageEdges.length === 1 &&
    bindingAliasPackageEdgeMatches(origin, originPackageEdges[0]!, resolver)
      ? originPackageEdges[0]
      : undefined;
  const matchingAnchors = anchors.filter(
    (anchor) => anchor.origin === origin && anchor.state === "observed",
  );
  const sourceMatches =
    relation === "package-request" && origin.selectionKind === "framework-package"
      ? edge?.outcome === "failed" ||
        (edge?.outcome === "resolved" &&
          selectedSource !== undefined &&
          selectedSource.filename === edge.resolvedFilename &&
          selectedSource.digest === edge.resolvedDigest &&
          bindingDigest(selectedSource.source) === selectedSource.digest)
      : selectedSource !== undefined &&
        selectedSource.filename === origin.resolvedFilename &&
        selectedSource.digest === origin.resolvedDigest &&
        bindingDigest(selectedSource.source) === selectedSource.digest;
  const importerMatches =
    importerIdentity !== undefined &&
    (relation === "generated-alias"
      ? true
      : sameBindingCapturedPath(context, importerIdentity, origin.issuerFilename));
  const edgeMatches =
    edge !== undefined &&
    (relation === "generated-alias"
      ? originPackageEdge !== undefined && bindingAliasGeneratedEdgeMatches(origin, edge, resolver)
      : edge === originPackageEdge);

  if (
    matchingAnchors.length !== 1 ||
    !importerSourceDigest ||
    !sourceMatches ||
    !importerMatches ||
    !edgeMatches ||
    !originPackageEdge
  ) {
    pushBindingIssue(issues, {
      code: "GENERATED_ALIAS_ORIGIN_UNAVAILABLE",
      target: context.target,
      filename,
      message:
        "The actual importer source, observed issuer anchor, resolver edge, selected bytes, and package origin do not form one same-session relation.",
      specifier: request.specifier,
    });

    return undefined;
  }

  return { origin, relation };
}

function sameBindingGeneratedAliasIdentity(
  left: CapturedGeneratedAliasOrigin,
  right: CapturedGeneratedAliasOrigin,
): boolean {
  return (
    left.selectionKind === right.selectionKind &&
    left.aliasSpecifier === right.aliasSpecifier &&
    normalize(left.issuerFilename) === normalize(right.issuerFilename) &&
    left.issuerSourceDigest === right.issuerSourceDigest &&
    left.requestSpecifier === right.requestSpecifier &&
    (left.selectionKind === "framework-package" ||
      (normalize(left.resolvedFilename) === normalize(right.resolvedFilename) &&
        left.resolvedDigest === right.resolvedDigest)) &&
    left.packageName === right.packageName &&
    left.packageSubpath === right.packageSubpath &&
    normalize(left.packageManifest) === normalize(right.packageManifest) &&
    left.packageManifestDigest === right.packageManifestDigest
  );
}

function bindingPathKey(filename: string, root: string | undefined): string {
  if (isAbsolute(filename)) return normalize(resolve(filename));

  return root ? normalize(resolve(root, filename)) : normalize(filename);
}

function bindingProgramSource(
  context: BindingSessionContext,
  sourceFile: SourceFile,
  ownedRootSource?: string,
): BindingProgramSource {
  const sourceDigest = authenticatedProgramSourceDigest(context, sourceFile, ownedRootSource) ?? "";
  const identity = context.resolver?.capturedPathIdentity(sourceFile.fileName);

  return {
    sourceFile,
    sourceDigest,
    canonicalFilename: identity?.canonicalPath,
  };
}

function authenticatedProgramSourceDigest(
  context: BindingSessionContext,
  sourceFile: SourceFile,
  ownedRootSource?: string,
): string | undefined {
  const filename = sourceFile.fileName;
  const source = sourceFile.text;
  const environment = context.liveTyping?.environment;

  if (ownedRootSource !== undefined && source === ownedRootSource) return bindingDigest(source);

  const programSource = environment?.sourceFiles.find(
    (item) => bindingSameProgramPath(context, item.filename, filename) && item.source === source,
  );

  if (programSource) return programSource.digest;

  const checkingInput = context.result?.checkingInputs.find(
    (item) => bindingSameProgramPath(context, item.filename, filename) && item.source === source,
  );

  if (checkingInput) return checkingInput.digest;

  const root = environment?.projectInputs.root;
  const checkingRoot = environment?.projectInputs.checkingRoots.find(
    (item) =>
      bindingPathKey(item.filename, root) === bindingPathKey(filename, root) &&
      item.source === source,
  );

  if (checkingRoot) return checkingRoot.digest;

  const additional = environment?.projectInputs.additionalFiles.find(
    (item) =>
      bindingPathKey(item.filename, root) === bindingPathKey(filename, root) &&
      item.source === source,
  );

  if (additional) return additional.digest;

  const module = context.origin?.population.find((item) =>
    bindingSameProgramPath(context, item.nativeKey, filename),
  );

  if (module) {
    const view = context.session?.views.get(module.nativeKey);

    if (view?.source === source && module.source === source) return module.sourceDigest;
    if (view?.source === source) return bindingDigest(source);
  }

  return undefined;
}

function bindingSameProgramPath(
  context: BindingSessionContext,
  left: string,
  right: string,
): boolean {
  const leftIdentity = context.resolver?.capturedPathIdentity(left);
  const rightIdentity = context.resolver?.capturedPathIdentity(right);

  if (leftIdentity && rightIdentity)
    return normalize(leftIdentity.canonicalPath) === normalize(rightIdentity.canonicalPath);

  return (
    bindingPathKey(left, context.liveTyping?.environment.projectInputs.root) ===
    bindingPathKey(right, context.liveTyping?.environment.projectInputs.root)
  );
}

function recordBindingAnalysis(
  context: BindingSessionContext,
  root: CapturedCheckingModules["sourceFacts"][number],
  owner: BindingRootOwner,
  capture: MutableBindingTargetCapture,
  issues: BindingReadIssue[],
): void {
  if (
    owner.observation.owner === "checking-root" ||
    owner.observation.owner === "additional-file" ||
    owner.observation.owner === "compiler-generated"
  ) {
    capture.analyses.push(
      Object.freeze({
        kind: "checking-only",
        filename: root.filename,
        sourceDigest: root.sourceDigest,
        analysis: "absent",
      }),
    );

    return;
  }

  const module = context.origin?.population.find(
    (item) =>
      bindingPathKey(item.filename, context.liveTyping?.environment.projectInputs.root) ===
        bindingPathKey(root.filename, context.liveTyping?.environment.projectInputs.root) &&
      item.sourceDigest === root.sourceDigest,
  );
  const analysis = module ? context.session?.analyses.get(module.filename) : undefined;

  if (!module || !analysis) {
    pushBindingIssue(issues, {
      code: "LIVE_WITNESS_INCOMPLETE",
      target: context.target,
      filename: root.filename,
      message: "A checked source root has no unique authentic ModuleAnalysis projection.",
    });

    return;
  }

  const fingerprint = analysisFingerprint(analysis);

  if (!fingerprint) {
    pushBindingIssue(issues, {
      code: "QUERY_FAILED",
      target: context.target,
      filename: root.filename,
      message: "The authentic compiler analysis projection could not be retained.",
    });

    return;
  }

  capture.analyses.push(
    Object.freeze({
      kind: "analyzed",
      filename: module.filename,
      sourceDigest: module.sourceDigest,
      fingerprint,
    }),
  );
}

function recordReachableBindingAnalysis(
  context: BindingSessionContext,
  sourceFile: SourceFile,
  capture: MutableBindingTargetCapture,
  issues: BindingReadIssue[],
): void {
  const module = context.origin?.population.find((item) =>
    bindingSameProgramPath(context, item.nativeKey, sourceFile.fileName),
  );

  if (!module) return;

  const existing = capture.analyses.some(
    (item) =>
      item.kind === "analyzed" &&
      item.filename === module.filename &&
      item.sourceDigest === module.sourceDigest,
  );

  if (existing) return;

  const analysis = context.session?.analyses.get(module.filename);

  if (!analysis) {
    pushBindingIssue(issues, {
      code: "LIVE_WITNESS_INCOMPLETE",
      target: context.target,
      filename: module.filename,
      message: "A reachable checked source has no unique authentic ModuleAnalysis projection.",
    });

    return;
  }

  const fingerprint = analysisFingerprint(analysis);

  if (!fingerprint) {
    pushBindingIssue(issues, {
      code: "QUERY_FAILED",
      target: context.target,
      filename: module.filename,
      message: "The authentic compiler analysis projection could not be retained.",
    });

    return;
  }

  capture.analyses.push(
    Object.freeze({
      kind: "analyzed",
      filename: module.filename,
      sourceDigest: module.sourceDigest,
      fingerprint,
    }),
  );
}

interface ImportDeclarationLike extends Node {
  readonly importClause?: Node;
  readonly moduleSpecifier?: Node;
}

interface ExportDeclarationLike extends Node {
  readonly exportClause?: Node;
  readonly isTypeOnly?: boolean;
  readonly moduleSpecifier?: Node;
}

interface ImportSpecifierLike extends Node {
  readonly isTypeOnly?: boolean;
  readonly name?: Node;
  readonly propertyName?: Node;
}

interface NamedBindingsLike extends Node {
  readonly elements?: readonly ImportSpecifierLike[];
  readonly name?: Node;
}

interface ImportTypeLike extends Node {
  readonly argument?: Node;
}

interface CallExpressionLike extends Node {
  readonly arguments?: readonly Node[];
  readonly expression?: Node;
}

interface ImportEqualsLike extends Node {
  readonly isTypeOnly?: boolean;
  readonly moduleReference?: Node;
  readonly name?: Node;
}

interface ExternalModuleReferenceLike extends Node {
  readonly expression?: Node;
}

interface StringLiteralLike extends Node {
  readonly text?: string;
}

function collectBindingRequests(sourceFile: SourceFile): readonly ParsedBindingRequest[] {
  const requests: ParsedBindingRequest[] = [];

  const visit = (node: Node): void => {
    if (node.kind === SyntaxKind.ImportDeclaration) {
      const declaration = node as ImportDeclarationLike;
      const specifierNode = declaration.moduleSpecifier;

      if (specifierNode) {
        const literal = literalBindingSpecifier(specifierNode);
        const clause = declaration.importClause as ImportClause | undefined;

        requests.push(
          Object.freeze({
            kind: literal ? "import" : "unsupported",
            typeOnly: clause?.phaseModifier === SyntaxKind.TypeKeyword,
            specifier: literal?.text,
            specifierNode: literal ?? specifierNode,
            requestNode: literal ?? specifierNode,
            bindings: bindingClauseNames(clause, sourceFile),
          }),
        );
      }
    } else if (node.kind === SyntaxKind.ExportDeclaration) {
      const declaration = node as ExportDeclarationLike;
      const specifierNode = declaration.moduleSpecifier;

      if (specifierNode) {
        const literal = literalBindingSpecifier(specifierNode);

        requests.push(
          Object.freeze({
            kind: literal ? "export" : "unsupported",
            typeOnly: declaration.isTypeOnly === true,
            specifier: literal?.text,
            specifierNode: literal ?? specifierNode,
            requestNode: literal ?? specifierNode,
            bindings: exportClauseNames(
              declaration.exportClause,
              sourceFile,
              declaration.isTypeOnly === true,
            ),
          }),
        );
      }
    } else if (node.kind === SyntaxKind.ImportType) {
      const importType = node as ImportTypeLike;
      const literal = importType.argument
        ? findLiteralBindingSpecifier(importType.argument)
        : undefined;
      const requestNode = literal ?? importType.argument ?? node;

      requests.push(
        Object.freeze({
          kind: "import-type",
          typeOnly: true,
          specifier: literal?.text,
          specifierNode: requestNode,
          requestNode,
          bindings: Object.freeze([]),
        }),
      );
    } else if (node.kind === SyntaxKind.ImportEqualsDeclaration) {
      const declaration = node as ImportEqualsLike;
      const moduleReference = declaration.moduleReference as
        | ExternalModuleReferenceLike
        | undefined;
      const literal = moduleReference?.expression
        ? literalBindingSpecifier(moduleReference.expression)
        : undefined;
      const requestNode = literal ?? moduleReference?.expression ?? node;
      const name = declaration.name?.getText(sourceFile);

      requests.push(
        Object.freeze({
          kind: literal ? "require-literal" : "unsupported",
          typeOnly: declaration.isTypeOnly === true,
          specifier: literal?.text,
          specifierNode: requestNode,
          requestNode,
          bindings: Object.freeze(
            name
              ? [Object.freeze({ localName: name, typeOnly: declaration.isTypeOnly === true })]
              : [],
          ),
        }),
      );
    } else if (node.kind === SyntaxKind.CallExpression) {
      const expression = (node as CallExpressionLike).expression;
      const argument = (node as CallExpressionLike).arguments?.[0];
      const dynamicImport = expression?.kind === SyntaxKind.ImportKeyword;
      const requireCall =
        expression?.kind === SyntaxKind.Identifier && expression.getText(sourceFile) === "require";

      if (dynamicImport || requireCall) {
        const literal = argument ? literalBindingSpecifier(argument) : undefined;
        const requestNode = literal ?? argument ?? node;

        requests.push(
          Object.freeze({
            kind: dynamicImport
              ? literal
                ? "dynamic-import-literal"
                : "dynamic-import-nonliteral"
              : literal
                ? "require-literal"
                : "unsupported",
            typeOnly: false,
            specifier: literal?.text,
            specifierNode: requestNode,
            requestNode,
            bindings: Object.freeze([]),
          }),
        );
      }
    }

    node.forEachChild(
      (child) => {
        visit(child);
        return undefined;
      },
      (list) => {
        for (const child of list) visit(child);

        return undefined;
      },
    );
  };

  visit(sourceFile);

  return Object.freeze(requests);
}

function literalBindingSpecifier(node: Node): StringLiteralLike | undefined {
  if (
    node.kind !== SyntaxKind.StringLiteral &&
    node.kind !== SyntaxKind.NoSubstitutionTemplateLiteral
  )
    return undefined;

  const text = (node as StringLiteralLike).text;

  return typeof text === "string" ? (node as StringLiteralLike) : undefined;
}

function findLiteralBindingSpecifier(node: Node): StringLiteralLike | undefined {
  const literals: StringLiteralLike[] = [];

  const visit = (current: Node): void => {
    const literal = literalBindingSpecifier(current);

    if (literal) {
      literals.push(literal);

      return;
    }

    current.forEachChild(
      (child) => {
        visit(child);
        return undefined;
      },
      (list) => {
        for (const child of list) visit(child);

        return undefined;
      },
    );
  };

  visit(node);

  return literals.length === 1 ? literals[0] : undefined;
}

function bindingClauseNames(
  clause: ImportClause | undefined,
  sourceFile: SourceFile,
): readonly {
  readonly importedName?: string;
  readonly localName?: string;
  readonly typeOnly: boolean;
}[] {
  if (!clause) return Object.freeze([]);

  const bindings: {
    readonly importedName?: string;
    readonly localName?: string;
    readonly typeOnly: boolean;
  }[] = [];

  if (clause.name)
    bindings.push(
      Object.freeze({
        importedName: "default",
        localName: clause.name.getText(sourceFile),
        typeOnly: clause.phaseModifier === SyntaxKind.TypeKeyword,
      }),
    );

  const namedBindings = clause.namedBindings as NamedBindingsLike | undefined;

  if (namedBindings?.kind === SyntaxKind.NamespaceImport && namedBindings.name)
    bindings.push(
      Object.freeze({
        localName: namedBindings.name.getText(sourceFile),
        typeOnly: clause.phaseModifier === SyntaxKind.TypeKeyword,
      }),
    );
  else
    for (const item of namedBindings?.elements ?? []) {
      const name = item.name?.getText(sourceFile);
      const imported = item.propertyName?.getText(sourceFile) ?? name;

      bindings.push(
        Object.freeze({
          ...(imported ? { importedName: imported } : {}),
          ...(name ? { localName: name } : {}),
          typeOnly: clause.phaseModifier === SyntaxKind.TypeKeyword || item.isTypeOnly === true,
        }),
      );
    }

  return Object.freeze(bindings);
}

function exportClauseNames(
  clause: Node | undefined,
  sourceFile: SourceFile,
  declarationTypeOnly: boolean,
): readonly {
  readonly importedName?: string;
  readonly localName?: string;
  readonly typeOnly: boolean;
}[] {
  const named = clause as NamedBindingsLike | undefined;

  if (!named) return Object.freeze([]);

  if (named.kind === SyntaxKind.NamespaceExport && named.name)
    return Object.freeze([
      Object.freeze({
        localName: named.name.getText(sourceFile),
        typeOnly: declarationTypeOnly,
      }),
    ]);

  return Object.freeze(
    (named.elements ?? []).map((item) => {
      const name = item.name?.getText(sourceFile);
      const imported = item.propertyName?.getText(sourceFile) ?? name;

      return Object.freeze({
        ...(imported ? { importedName: imported } : {}),
        ...(name ? { localName: name } : {}),
        typeOnly: declarationTypeOnly || item.isTypeOnly === true,
      });
    }),
  );
}

interface ManagedRouteBinding {
  readonly filename: string;
  readonly assetAttemptId: string;
  readonly siteId: string;
  readonly programFilename: string;
  readonly programSourceDigest: string;
  readonly defaultExport: BindingMemberDeclarationObservation;
}

function singleRouteSource<T extends { readonly filename: string }>(
  rows: readonly T[],
  filename: string,
): T | undefined {
  const matches = rows.filter(
    (row) => normalize(resolve(row.filename)) === normalize(resolve(filename)),
  );

  return matches.length === 1 ? matches[0] : undefined;
}

function managedRouteOwner(
  context: BindingSessionContext,
  projection: object,
): ManagedRouteProjectionOwner | undefined {
  const owner = managedRouteProjectionOwner(projection);
  const environment = context.liveTyping?.environment;
  const inputs = environment?.projectInputs;
  const { origin, session, project } = context;

  if (
    !owner ||
    !session ||
    !origin ||
    !project ||
    !environment ||
    !inputs ||
    !context.browserBindingEvidenceScope ||
    owner.resolver !== context.resolver ||
    origin.session !== session ||
    !origin.isActive() ||
    origin.project !== project ||
    !context.resolver ||
    checkedSessionModuleResolver(session) !== context.resolver ||
    normalize(resolve(inputs.root)) !== normalize(owner.root)
  )
    return undefined;

  const checked = owner.checkingFilename;
  const source = singleRouteSource(environment.sourceFiles, checked);
  const root = singleRouteSource(inputs.checkingRoots, checked);
  const digest = bindingDigest(owner.source);

  if (
    root?.source !== owner.source ||
    root.digest !== digest ||
    source?.source !== owner.source ||
    source.digest !== digest ||
    project.rootFiles.filter((path) => normalize(resolve(path)) === normalize(checked)).length !==
      1 ||
    [inputs.additionalFiles, origin.population].some((rows) =>
      rows.some((row) => normalize(resolve(row.filename)) === normalize(checked)),
    ) ||
    environment.sourceFiles.some(
      (row) => normalize(resolve(row.filename)) === normalize(owner.filename),
    )
  )
    return undefined;

  return owner;
}

function managedRouteTarget(context: BindingSessionContext, filename: string) {
  const { origin, session } = context;
  const environment = context.liveTyping?.environment;

  if (!origin || !session || !environment) return undefined;

  const module = singleRouteSource(origin.population, filename);
  const view = module && session.views.get(module.nativeKey);
  const source = singleRouteSource(environment.sourceFiles, filename);

  if (
    !module ||
    !view ||
    !source ||
    source.source !== view.source ||
    bindingDigest(view.source) !== source.digest ||
    module.sourceDigest !== bindingDigest(module.source) ||
    origin.viewEntries.filter(([key, value]) => key === module.nativeKey && value === view)
      .length !== 1
  )
    return undefined;

  return { module, source };
}

function managedRouteBindingsIntact(
  context: BindingSessionContext,
  projection: object | undefined,
  requests: readonly ModuleBindingObservation[],
): boolean {
  const rows = requests.filter((row) => row.managedRoute);

  if (!projection) return rows.length === 0;

  const owner = managedRouteOwner(context, projection);

  if (!owner || owner.sites.length !== rows.length) return false;

  return rows.every((row, index) => {
    const site = owner.sites[index];
    const route = row.managedRoute;
    const target = site && managedRouteTarget(context, site.filename);

    return (
      !!target &&
      !!site &&
      !!route &&
      route.siteId === site.siteId &&
      owner.filename === route.filename &&
      owner.assetAttemptId === route.assetAttemptId &&
      normalize(resolve(row.importer.filename)) === normalize(owner.checkingFilename) &&
      row.importer.sourceDigest === bindingDigest(owner.source) &&
      row.request.specifier === site.specifier &&
      row.request.checkedSpan.start === site.start &&
      row.request.checkedSpan.end === site.end &&
      row.selectedSource?.digest === target.module.sourceDigest &&
      route.programFilename === target.source.filename &&
      route.programSourceDigest === target.source.digest
    );
  });
}

async function observeManagedRoute(
  context: BindingSessionContext,
  request: ParsedBindingRequest,
  importer: BindingProgramSource,
  contexts: readonly BindingSessionContext[],
  edge: ModuleResolutionEdge | undefined,
  selected: CapturedModuleSource | undefined,
  declarations: ModuleBindingObservation["declarations"],
  issues: BindingReadIssue[],
): Promise<ManagedRouteBinding | undefined> {
  const owner = context.managedRoute;
  const project = context.project;
  const filename = importer.sourceFile.fileName;
  const specifier = request.specifier;

  if (
    !owner ||
    !project ||
    !specifier ||
    !selected ||
    edge?.outcome !== "resolved" ||
    request.kind !== "dynamic-import-literal" ||
    request.typeOnly ||
    normalize(resolve(filename)) !== normalize(owner.checkingFilename) ||
    importer.sourceFile.text !== owner.source ||
    !edge.provenance ||
    edge.provenance.packageName !== undefined ||
    edge.provenance.packageManifest !== undefined ||
    edge.provenance.packageImport !== undefined ||
    edge.provenance.packageSubpath !== undefined ||
    !sameStrings(edge.conditionPath ?? [], ["generated-entry", specifier]) ||
    !sameOptionalStrings(edge.conditionPath, edge.provenance.conditionPath) ||
    !context.resolver ||
    !sameStrings(edge.provenance.conditions, context.resolver.activeConditions)
  )
    return undefined;

  const site = owner.sites.find((item) => item.specifier === specifier);
  const target = site && managedRouteTarget(context, site.filename);
  const declaration = declarations[0];

  if (
    !site ||
    !target ||
    site.start !== request.requestNode.getStart(importer.sourceFile) ||
    site.end !== request.requestNode.getEnd() ||
    request.requestNode.getText(importer.sourceFile) !== JSON.stringify(specifier) ||
    !bindingSameProgramPath(context, site.filename, selected.filename) ||
    target.module.source !== selected.source ||
    target.module.sourceDigest !== selected.digest ||
    declarations.length !== 1 ||
    !declaration ||
    declaration.sourceDigest !== target.source.digest ||
    !bindingSameProgramPath(context, declaration.filename, site.filename)
  )
    return undefined;

  const symbol = await queryBindingProject(context, contexts, issues, filename, specifier, () =>
    project.checker.getSymbolAtLocation(request.specifierNode),
  );

  if (!symbol.ok || !symbol.value) return undefined;

  const moduleSymbol: NativeSymbol = symbol.value;
  const member = await queryBindingProject(context, contexts, issues, filename, specifier, () =>
    project.checker.getMemberInModuleExports(moduleSymbol, "default"),
  );

  if (!member.ok || member.value?.declarations.length !== 1) return undefined;

  const actual = await observeBindingMemberDeclaration(
    context,
    contexts,
    issues,
    filename,
    specifier,
    member.value.declarations[0]!,
    "member",
  );
  const siteDeclaration = actual.observation;

  if (
    !actual.complete ||
    !siteDeclaration ||
    siteDeclaration.sourceDigest !== target.source.digest ||
    !bindingSameProgramPath(context, siteDeclaration.filename, site.filename)
  )
    return undefined;

  return Object.freeze({
    filename: owner.filename,
    assetAttemptId: owner.assetAttemptId,
    siteId: site.siteId,
    programFilename: target.source.filename,
    programSourceDigest: target.source.digest,
    defaultExport: siteDeclaration,
  });
}

async function observeBindingRequest(
  context: BindingSessionContext,
  request: ParsedBindingRequest,
  importer: BindingProgramSource,
  contexts: readonly BindingSessionContext[],
  capture: MutableBindingTargetCapture,
  issues: BindingReadIssue[],
): Promise<
  | {
      readonly observation: ModuleBindingObservation;
      readonly record: BindingRequestRecord;
      readonly selectedSource?: CapturedModuleSource;
      readonly skipTraversal: boolean;
    }
  | undefined
> {
  const filename = importer.sourceFile.fileName;
  const sourceDigest = importer.sourceDigest;
  const text = request.requestNode.getText(importer.sourceFile);
  const start = request.requestNode.getStart(importer.sourceFile);
  const end = request.requestNode.getEnd();
  const importerIdentity =
    importer.canonicalFilename ?? context.resolver?.capturedPathIdentity(filename)?.canonicalPath;

  if (!sourceDigest)
    pushBindingIssue(issues, {
      code: "PROGRAM_SOURCE_MISMATCH",
      target: context.target,
      filename,
      message: "The importer Program bytes do not join an authenticated source owner.",
      ...(request.specifier ? { specifier: request.specifier } : {}),
    });

  if (!importerIdentity)
    pushBindingIssue(issues, {
      code: "PATH_IDENTITY_NOT_CAPTURED",
      target: context.target,
      filename,
      message: "The resolver has no already-captured canonical identity for this importer.",
      ...(request.specifier ? { specifier: request.specifier } : {}),
    });

  const declarationOnly =
    context.browserBindingEvidenceScope && importer.sourceFile.isDeclarationFile === true;
  const runtimeRequest = !declarationOnly && isRuntimeBindingRequest(request);
  const edge =
    !runtimeRequest || !request.specifier
      ? undefined
      : findBindingResolutionEdge(
          context,
          capture.resolver,
          importerIdentity,
          request.specifier,
          filename,
          issues,
        );
  const matchingSources =
    edge?.outcome === "resolved" && capture.resolver !== undefined
      ? capture.resolver.sources.filter(
          (source) =>
            edge.resolvedFilename !== undefined &&
            normalize(source.filename) === normalize(edge.resolvedFilename),
        )
      : [];
  const selectedSource = matchingSources.length === 1 ? matchingSources[0] : undefined;
  const selectedManifestPath = edge?.provenance?.packageManifest;
  const matchingManifests =
    selectedManifestPath !== undefined && capture.resolver !== undefined
      ? capture.resolver.manifests.filter((manifest) => manifest.filename === selectedManifestPath)
      : [];
  const selectedManifest = matchingManifests.length === 1 ? matchingManifests[0] : undefined;
  const selectedSourceMatchesEdge =
    edge?.outcome === "resolved" &&
    selectedSource !== undefined &&
    selectedSource.filename === edge.resolvedFilename &&
    edge.resolvedDigest !== undefined &&
    selectedSource.digest === edge.resolvedDigest &&
    bindingDigest(selectedSource.source) === selectedSource.digest;

  const declarationRead = await readBindingDeclarations(
    context,
    request,
    contexts,
    filename,
    issues,
  );
  const declarations = declarationRead.declarations;
  const managedRoute =
    context.managedRoute && selectedSourceMatchesEdge
      ? await observeManagedRoute(
          context,
          request,
          importer,
          contexts,
          edge,
          selectedSource,
          declarations,
          issues,
        )
      : undefined;
  const generatedAlias =
    declarationOnly || managedRoute
      ? undefined
      : findBindingGeneratedAliasForRequest(
          context,
          capture.resolver,
          importerIdentity,
          request,
          edge,
          selectedSource,
          filename,
          sourceDigest,
          capture.generatedAliasAnchors,
          issues,
        );

  if (edge?.outcome === "resolved" && !selectedSourceMatchesEdge)
    pushBindingIssue(issues, {
      code: "RESOLUTION_EDGE_NOT_CAPTURED",
      target: context.target,
      filename,
      message:
        "The resolved edge path or digest does not match captured source bytes in this resolver snapshot.",
      specifier: request.specifier,
    });

  const edgeData = edge ? copyBindingResolutionEdge(edge) : undefined;
  const observation: ModuleBindingObservation = Object.freeze({
    importer: Object.freeze({ filename, sourceDigest }),
    request: Object.freeze({
      kind: request.kind,
      typeOnly: request.typeOnly,
      ...(request.specifier === undefined ? {} : { specifier: request.specifier }),
      checkedSpan: Object.freeze({ start, end }),
      textDigest: bindingDigest(text),
      bindings: request.bindings,
    }),
    ...(edgeData ? { edge: edgeData } : {}),
    ...(selectedSource
      ? {
          selectedSource: Object.freeze({
            filename: selectedSource.filename,
            digest: selectedSource.digest,
          }),
        }
      : {}),
    declarations,
    ...(managedRoute ? { managedRoute } : {}),
    exportedMembers: declarationRead.exportedMembers,
    ...(generatedAlias
      ? {
          generatedAliasOrigin: generatedAlias.origin,
          generatedAliasRelation: generatedAlias.relation,
        }
      : {}),
  });
  const key =
    normalize(importerIdentity ?? filename) +
    "\0" +
    (request.specifier ?? "<nonliteral>") +
    "\0" +
    request.kind +
    "\0" +
    start +
    ":" +
    end +
    "\0" +
    bindingDigest(text);

  if (!request.specifier)
    pushBindingIssue(issues, {
      code:
        request.kind === "dynamic-import-nonliteral"
          ? "NON_LITERAL_REQUEST"
          : "UNSUPPORTED_REQUEST",
      target: context.target,
      filename,
      message:
        request.kind === "dynamic-import-nonliteral"
          ? "The module request is nonliteral and has no exact resolver identity."
          : "The module request syntax is not supported by this source reader.",
    });

  if (request.kind === "unsupported")
    pushBindingIssue(issues, {
      code: "UNSUPPORTED_REQUEST",
      target: context.target,
      filename,
      message:
        "The module request form is unsupported and remains an explicit unproved observation.",
      ...(request.specifier ? { specifier: request.specifier } : {}),
    });

  if (edge?.outcome === "failed")
    pushBindingIssue(issues, {
      code: "RESOLUTION_FAILED",
      target: context.target,
      filename,
      message:
        "The actual resolver recorded a failed module request: " + (edge.failureCode ?? "unknown"),
      specifier: edge.specifier,
    });

  const hasPackageSelectionMetadata =
    edge?.provenance?.packageName !== undefined ||
    edge?.provenance?.packageSubpath !== undefined ||
    edge?.provenance?.packageImport !== undefined ||
    edge?.provenance?.packageManifest !== undefined;
  const hasSelectionMetadata =
    hasPackageSelectionMetadata ||
    edge?.packageImportScope?.kind === "walked" ||
    (edge?.packageImportScope?.kind !== "not-walked" &&
      ((edge?.conditionPath?.length ?? 0) > 0 ||
        (edge?.provenance?.conditionPath.length ?? 0) > 0));
  const hasCapturedPackageProvenance =
    edge?.outcome === "resolved" &&
    edge.provenance !== undefined &&
    selectedManifest !== undefined &&
    capture.resolver !== undefined &&
    sameStrings(edge.provenance.conditions, capture.resolver.effectiveConditions) &&
    sameOptionalStrings(edge.conditionPath, edge.provenance.conditionPath) &&
    selectedSourceMatchesEdge &&
    (edge.provenance.packageImport !== undefined
      ? capturedPackageImportMatchesEdge(selectedManifest, edge, selectedSource, capture.resolver)
      : edge.provenance.packageSubpath !== undefined &&
        edge.provenance.packageManifest !== undefined &&
        selectedManifest.packageName === edge.provenance.packageName &&
        selectedManifest.exportsPresent &&
        capturedManifestMatchesProvenance(selectedManifest, edge.provenance));

  if (
    edge?.outcome === "resolved" &&
    hasSelectionMetadata &&
    !hasCapturedPackageProvenance &&
    !generatedAlias &&
    !managedRoute
  )
    pushBindingIssue(issues, {
      code: "RESOLUTION_MANIFEST_ASSOCIATION_UNAVAILABLE",
      target: context.target,
      filename,
      message:
        "The resolved edge is not linked to matching captured package manifest and source bytes.",
      specifier: edge.specifier,
    });

  return {
    observation,
    record: Object.freeze({ key, observation }),
    ...(selectedSource ? { selectedSource } : {}),
    skipTraversal:
      request.specifier && context.resolver?.resumeCheckingTarget(request.specifier) !== undefined
        ? false
        : declarationRead.skipTraversal,
  };
}

function findBindingResolutionEdge(
  context: BindingSessionContext,
  resolver: CapturedResolverObservation | undefined,
  importerIdentity: string | undefined,
  specifier: string,
  filename: string,
  issues: BindingReadIssue[],
): ModuleResolutionEdge | undefined {
  if (!resolver) {
    pushBindingIssue(issues, {
      code: "RESOLVER_UNAVAILABLE",
      target: context.target,
      filename,
      message: "No session-owned resolver snapshot is available for this runtime request.",
      specifier,
    });

    return undefined;
  }

  if (!importerIdentity) return undefined;

  const matches = resolver.edges.filter(
    (edge) => normalize(edge.from) === normalize(importerIdentity) && edge.specifier === specifier,
  );

  if (matches.length !== 1) {
    pushBindingIssue(issues, {
      code: "RESOLUTION_EDGE_NOT_CAPTURED",
      target: context.target,
      filename,
      message:
        matches.length === 0
          ? "No previously captured resolver edge matches this actual Program request."
          : "More than one captured resolver edge matches this Program request.",
      specifier,
    });

    return undefined;
  }

  return matches[0];
}

async function readBindingDeclarations(
  context: BindingSessionContext,
  request: ParsedBindingRequest,
  contexts: readonly BindingSessionContext[],
  filename: string,
  issues: BindingReadIssue[],
): Promise<BindingModuleDeclarationRead> {
  const candidateBindings = request.bindings.filter(
    (binding): binding is NativePromiseBrandBinding =>
      binding.importedName === "nativePromiseBrand",
  );
  const noDeclarations = Object.freeze([]);
  const unavailableMembers = (reason: BindingExportedMemberObservation["reason"]) =>
    Object.freeze(
      candidateBindings.map((binding) => unavailableBindingExportedMember(binding, reason)),
    );

  if (
    !request.specifier ||
    request.kind === "unsupported" ||
    request.kind === "dynamic-import-nonliteral"
  )
    return {
      declarations: noDeclarations,
      exportedMembers: unavailableMembers("module-symbol-unavailable"),
      skipTraversal: false,
    };

  const project = context.project;

  if (!project)
    return {
      declarations: noDeclarations,
      exportedMembers: unavailableMembers("module-symbol-unavailable"),
      skipTraversal: false,
    };

  const symbolQuery = await queryBindingProject(
    context,
    contexts,
    issues,
    filename,
    request.specifier,
    () => project.checker.getSymbolAtLocation(request.specifierNode),
  );

  if (!symbolQuery.ok)
    return {
      declarations: noDeclarations,
      exportedMembers: unavailableMembers("module-symbol-query-failed"),
      skipTraversal: true,
    };

  const symbol = symbolQuery.value as NativeSymbol | undefined;

  if (!symbol) {
    pushBindingIssue(issues, {
      code: "SYMBOL_MISSING",
      target: context.target,
      filename,
      message: "The actual checker returned no module symbol for this specifier node.",
      specifier: request.specifier,
    });

    return {
      declarations: noDeclarations,
      exportedMembers: unavailableMembers("module-symbol-unavailable"),
      skipTraversal: false,
    };
  }

  const handles = symbol.declarations;

  if (handles.length === 0) {
    pushBindingIssue(issues, {
      code: "DECLARATION_MISSING",
      target: context.target,
      filename,
      message: "The actual module symbol has no declaration handles in this Project.",
      specifier: request.specifier,
    });
  }

  const declarations: ModuleBindingObservation["declarations"][number][] = [];

  for (const handle of handles) {
    const resolved: BindingQueryResult<Node | undefined> = await queryBindingProject(
      context,
      contexts,
      issues,
      filename,
      request.specifier,
      (): Promise<Node | undefined> => handle.resolve(project),
    );

    if (!resolved.ok)
      return {
        declarations: Object.freeze(declarations),
        exportedMembers: unavailableMembers("module-declaration-query-failed"),
        skipTraversal: true,
      };

    const node: Node | undefined = resolved.value;

    if (!node) {
      pushBindingIssue(issues, {
        code: "DECLARATION_SOURCE_UNAVAILABLE",
        target: context.target,
        filename,
        message: "A declaration handle did not resolve in its producing Project.",
        specifier: request.specifier,
      });

      return {
        declarations: Object.freeze(declarations),
        exportedMembers: unavailableMembers("module-declaration-unavailable"),
        skipTraversal: true,
      };
    }

    const sourceFile = node.getSourceFile();
    const handlePath = String((handle as NodeHandle).path);
    const sourceDigest = authenticatedProgramSourceDigest(context, sourceFile);

    if (
      (handle as NodeHandle).kind !== node.kind ||
      !bindingSameProgramPath(context, handlePath, sourceFile.fileName) ||
      sourceDigest === undefined
    ) {
      pushBindingIssue(issues, {
        code: "DECLARATION_SOURCE_UNAVAILABLE",
        target: context.target,
        filename: sourceFile.fileName,
        message:
          "A declaration handle path/kind or full Program-consumed source bytes could not be authenticated.",
        specifier: request.specifier,
      });

      return {
        declarations: Object.freeze(declarations),
        exportedMembers: unavailableMembers("module-declaration-unavailable"),
        skipTraversal: true,
      };
    }

    const nodeText = node.getText(sourceFile);

    declarations.push(
      Object.freeze({
        filename: sourceFile.fileName,
        sourceDigest,
        syntaxKind: node.kind,
        start: node.getStart(sourceFile),
        end: node.getEnd(),
        textDigest: bindingDigest(nodeText),
      }),
    );
  }

  if (declarations.length > 1)
    pushBindingIssue(issues, {
      code: "DECLARATION_AMBIGUOUS",
      target: context.target,
      filename,
      message:
        "The module symbol has multiple declaration nodes; their identities remain unproved.",
      specifier: request.specifier,
    });

  const exportedMembers: BindingExportedMemberObservation[] = [];

  for (const binding of candidateBindings)
    exportedMembers.push(
      await observeNativePromiseBrandBinding(
        context,
        request,
        binding,
        symbol,
        contexts,
        filename,
        issues,
      ),
    );

  return {
    declarations: Object.freeze(declarations),
    exportedMembers: Object.freeze(exportedMembers),
    skipTraversal: false,
  };
}

function unavailableBindingExportedMember(
  binding: NativePromiseBrandBinding,
  reason: BindingExportedMemberObservation["reason"],
  member?: Pick<BindingExportedMemberObservation, "declarationCount" | "isAlias">,
): BindingExportedMemberObservation {
  return Object.freeze({
    binding: Object.freeze({
      importedName: binding.importedName,
      ...(binding.localName === undefined ? {} : { localName: binding.localName }),
      typeOnly: binding.typeOnly,
    }),
    state: "unavailable",
    ...(reason === undefined ? {} : { reason }),
    ...member,
    declarations: Object.freeze([]),
  });
}

async function observeNativePromiseBrandBinding(
  context: BindingSessionContext,
  request: ParsedBindingRequest,
  binding: NativePromiseBrandBinding,
  moduleSymbol: NativeSymbol,
  contexts: readonly BindingSessionContext[],
  filename: string,
  issues: BindingReadIssue[],
): Promise<BindingExportedMemberObservation> {
  const project = context.project;

  if (!project) return unavailableBindingExportedMember(binding, "module-symbol-unavailable");

  const bindingObservation = Object.freeze({
    importedName: binding.importedName,
    ...(binding.localName === undefined ? {} : { localName: binding.localName }),
    typeOnly: binding.typeOnly,
  });
  const query = <Value>(operation: () => PromiseLike<Value>) =>
    queryBindingProject(context, contexts, issues, filename, request.specifier, operation);
  const memberQuery = await query(() =>
    project.checker.getMemberInModuleExports(moduleSymbol, binding.importedName),
  );

  if (!memberQuery.ok) return unavailableBindingExportedMember(binding, "member-query-failed");

  const member = memberQuery.value as NativeSymbol | undefined;

  if (!member) {
    pushBindingIssue(issues, {
      code: "EXPORTED_MEMBER_MISSING",
      target: context.target,
      filename,
      message: `The actual module symbol does not export ${binding.importedName}.`,
      ...(request.specifier ? { specifier: request.specifier } : {}),
    });

    return Object.freeze({
      binding: bindingObservation,
      state: "missing",
      reason: "member-missing",
      declarations: Object.freeze([]),
    });
  }

  const memberHandles = member.declarations;
  const declarationCount = memberHandles.length;
  const isAlias = (member.flags & SymbolFlags.Alias) !== 0;
  const memberIdentity = Object.freeze({ declarationCount, isAlias });

  if (declarationCount === 0) {
    pushBindingIssue(issues, {
      code: "EXPORTED_MEMBER_DECLARATION_UNAVAILABLE",
      target: context.target,
      filename,
      message: `The actual ${binding.importedName} member has no declaration handles in this Project.`,
      ...(request.specifier ? { specifier: request.specifier } : {}),
    });

    return unavailableBindingExportedMember(binding, "member-declarations-missing", memberIdentity);
  }

  if (isAlias || declarationCount > 1) {
    pushBindingIssue(issues, {
      code: "EXPORTED_MEMBER_DECLARATION_AMBIGUOUS",
      target: context.target,
      filename,
      message: isAlias
        ? `The actual ${binding.importedName} export is an alias whose first-party declaration owner is not established.`
        : `The actual ${binding.importedName} member has multiple declaration handles.`,
      ...(request.specifier ? { specifier: request.specifier } : {}),
    });

    return unavailableBindingExportedMember(
      binding,
      "member-declaration-ambiguous",
      memberIdentity,
    );
  }

  const declarationRead = await observeBindingMemberDeclaration(
    context,
    contexts,
    issues,
    filename,
    request.specifier,
    memberHandles[0]!,
    "member",
  );
  const declarations = declarationRead.observation
    ? Object.freeze([declarationRead.observation])
    : Object.freeze([]);

  if (declarationRead.resolution !== "resolved" || !declarationRead.observation)
    return Object.freeze({
      binding: bindingObservation,
      state: "unavailable",
      reason:
        declarationRead.resolution === "query-failed"
          ? "member-declaration-query-failed"
          : "member-declaration-unavailable",
      ...memberIdentity,
      declarations,
    });

  let complete = declarationRead.complete;
  let reason: BindingExportedMemberObservation["reason"] = complete
    ? undefined
    : "member-declaration-unavailable";

  const typeQuery = await query(() => project.checker.getTypeOfSymbol(member));

  if (!typeQuery.ok) {
    return Object.freeze({
      binding: bindingObservation,
      state: "unavailable",
      reason: "member-type-unavailable",
      ...memberIdentity,
      declarations,
    });
  }

  if (!typeQuery.value) {
    complete = false;

    pushBindingIssue(issues, {
      code: "EXPORTED_MEMBER_TYPE_UNAVAILABLE",
      target: context.target,
      filename,
      message: `The actual checker returned no type for ${binding.importedName}.`,
      ...(request.specifier ? { specifier: request.specifier } : {}),
    });

    return Object.freeze({
      binding: bindingObservation,
      state: "unavailable",
      reason: "member-type-unavailable",
      ...memberIdentity,
      declarations,
    });
  }

  const typeRead = await observeNativePromiseBrandType(
    context,
    request,
    typeQuery.value,
    contexts,
    filename,
    issues,
  );

  if (!typeRead.complete) complete = false;

  if (!typeRead.complete) reason ??= typeRead.reason ?? "member-shape-unavailable";

  if (typeRead.observation && typeRead.shapeComplete && !typeRead.matchesTargetShape)
    pushBindingIssue(issues, {
      code: "EXPORTED_MEMBER_SHAPE_UNSUPPORTED",
      target: context.target,
      filename,
      message: `The actual ${binding.importedName} type does not have the required callable-or-undefined shape.`,
      ...(request.specifier ? { specifier: request.specifier } : {}),
    });

  return Object.freeze({
    binding: bindingObservation,
    state: complete ? "observed" : "unavailable",
    ...(complete ? {} : { reason: reason ?? "member-declaration-unavailable" }),
    ...memberIdentity,
    ...(typeRead.observation ? { type: typeRead.observation } : {}),
    declarations,
  });
}

interface BindingMemberDeclarationRead {
  readonly observation?: BindingMemberDeclarationObservation;
  readonly node?: Node;
  readonly complete: boolean;
  readonly resolution: "resolved" | "missing" | "query-failed";
}

async function observeBindingMemberDeclaration(
  context: BindingSessionContext,
  contexts: readonly BindingSessionContext[],
  issues: BindingReadIssue[],
  filename: string,
  specifier: string | undefined,
  handle: NodeHandle,
  role: BindingMemberDeclarationObservation["role"],
): Promise<BindingMemberDeclarationRead> {
  const project = context.project;

  if (!project) return { complete: false, resolution: "missing" };

  const resolved = await queryBindingProject(context, contexts, issues, filename, specifier, () =>
    handle.resolve(project),
  );

  if (!resolved.ok) return { complete: false, resolution: "query-failed" };

  if (!resolved.value) {
    pushBindingIssue(issues, {
      code: "EXPORTED_MEMBER_DECLARATION_UNAVAILABLE",
      target: context.target,
      filename,
      message: "An exported-member declaration handle did not resolve in its producing Project.",
      ...(specifier ? { specifier } : {}),
    });

    return { complete: false, resolution: "missing" };
  }

  const node = resolved.value;
  const sourceFile = node.getSourceFile();
  const handlePath = String(handle.path);
  const handleIdentity = context.resolver?.capturedPathIdentity(handlePath);
  const sourceIdentity = context.resolver?.capturedPathIdentity(sourceFile.fileName);
  const handlePathMatches =
    normalize(handlePath) === normalize(sourceFile.fileName) ||
    (handleIdentity !== undefined &&
      sourceIdentity !== undefined &&
      normalize(handleIdentity.canonicalPath) === normalize(sourceIdentity.canonicalPath));
  const sourceDigest = authenticatedProgramSourceDigest(context, sourceFile);
  const complete =
    handle.kind === node.kind &&
    handlePathMatches &&
    sourceDigest !== undefined &&
    sourceIdentity !== undefined;

  if (handle.kind !== node.kind || !handlePathMatches || sourceDigest === undefined)
    pushBindingIssue(issues, {
      code: "EXPORTED_MEMBER_DECLARATION_UNAVAILABLE",
      target: context.target,
      filename: sourceFile.fileName,
      message:
        "An exported-member handle path/kind or full Program-consumed source bytes could not be authenticated.",
      ...(specifier ? { specifier } : {}),
    });

  if (!sourceIdentity)
    pushBindingIssue(issues, {
      code: "PATH_IDENTITY_NOT_CAPTURED",
      target: context.target,
      filename: sourceFile.fileName,
      message:
        "The final-session resolver has no already-captured canonical identity for this declaration source.",
      ...(specifier ? { specifier } : {}),
    });

  const observation = Object.freeze({
    role,
    filename: sourceFile.fileName,
    ...(sourceIdentity ? { canonicalFilename: sourceIdentity.canonicalPath } : {}),
    ...(sourceDigest === undefined ? {} : { sourceDigest }),
    syntaxKind: node.kind,
    start: node.getStart(sourceFile),
    end: node.getEnd(),
    textDigest: bindingDigest(node.getText(sourceFile)),
  });

  return { observation, node, complete, resolution: "resolved" };
}

interface MutableBindingMemberTypeConstituent {
  readonly type: NativeType;
  readonly typeFlags: number;
  readonly kind: BindingMemberTypeConstituentObservation["kind"];
  readonly primitiveKind?: BindingMemberPrimitiveKind;
  callSignatures?: readonly BindingMemberCallSignatureObservation[];
  callSignatureCount?: number;
  constructSignatureCount?: number;
  propertyCount?: number;
  indexCount?: number;
}

interface BindingTypeClassification {
  readonly kind: BindingMemberTypeConstituentObservation["kind"];
  readonly primitiveKind?: BindingMemberPrimitiveKind;
}

function classifyBindingMemberType(type: NativeType): BindingTypeClassification {
  if (type.isErrorType()) return { kind: "error", primitiveKind: "error" };

  if (type.isObjectType()) return { kind: "object" };

  const primitiveKind = bindingMemberPrimitiveKind(type);

  return primitiveKind === "other"
    ? { kind: "other", primitiveKind }
    : { kind: "primitive", primitiveKind };
}

function bindingMemberPrimitiveKind(type: NativeType): BindingMemberPrimitiveKind {
  const flags = type.flags;

  if (type.isErrorType()) return "error";

  if ((flags & TypeFlags.Any) !== 0) return "any";

  if ((flags & TypeFlags.Unknown) !== 0) return "unknown";

  if ((flags & TypeFlags.Undefined) !== 0) return "undefined";

  if ((flags & TypeFlags.Null) !== 0) return "null";

  if ((flags & TypeFlags.Void) !== 0) return "void";

  if ((flags & TypeFlags.Never) !== 0) return "never";

  if (type.isBooleanLiteralType()) return "boolean-literal";

  if (type.isNumberLiteralType()) return "number-literal";

  if (type.isStringLiteralType()) return "string-literal";

  if ((flags & TypeFlags.Boolean) !== 0) return "boolean";

  if ((flags & TypeFlags.Number) !== 0) return "number";

  if ((flags & TypeFlags.String) !== 0) return "string";

  return "other";
}

async function observeNativePromiseBrandType(
  context: BindingSessionContext,
  request: ParsedBindingRequest,
  type: NativeType,
  contexts: readonly BindingSessionContext[],
  filename: string,
  issues: BindingReadIssue[],
): Promise<BindingNativePromiseBrandShapeRead> {
  const query = <Value>(operation: () => PromiseLike<Value>) =>
    queryBindingProject(context, contexts, issues, filename, request.specifier, operation);
  const isUnion = type.isUnionType();
  let complete = true;
  let shapeComplete = true;
  let structuralDetailState: BindingMemberTypeObservation["structuralDetailState"] = "bounded";
  let reason: BindingExportedMemberObservation["reason"];
  let types: readonly NativeType[] = [type];

  if (isUnion) {
    const queryResult = await query(() => type.getTypes());

    if (!queryResult.ok || !queryResult.value) {
      complete = false;
      shapeComplete = false;
      structuralDetailState = "unavailable";
      reason = "member-shape-unavailable";
      types = [];

      if (queryResult.ok)
        pushBindingIssue(issues, {
          code: "EXPORTED_MEMBER_TYPE_UNAVAILABLE",
          target: context.target,
          filename,
          message: "The actual union type returned no constituent list.",
          ...(request.specifier ? { specifier: request.specifier } : {}),
        });
    } else {
      types = queryResult.value;
    }
  }

  const mutable: MutableBindingMemberTypeConstituent[] = types.map((constituent) => {
    const classification = classifyBindingMemberType(constituent);

    return {
      type: constituent,
      typeFlags: constituent.flags,
      ...classification,
    } satisfies MutableBindingMemberTypeConstituent;
  });
  const undefinedCount = mutable.filter(
    (constituent) => constituent.primitiveKind === "undefined",
  ).length;
  const objectIndexes = mutable.flatMap((constituent, index) =>
    constituent.kind === "object" ? [index] : [],
  );
  const expandObjectIndex =
    (!isUnion && mutable.length === 1 && objectIndexes.length === 1) ||
    (isUnion && mutable.length === 2 && undefinedCount === 1 && objectIndexes.length === 1)
      ? objectIndexes[0]
      : undefined;

  if (expandObjectIndex !== undefined) {
    structuralDetailState = "captured";
    const constituent = mutable[expandObjectIndex]!;
    const project = context.project;

    if (!project) {
      complete = false;
      shapeComplete = false;
      structuralDetailState = "unavailable";
      reason = "member-shape-unavailable";
    } else {
      const callQuery = await query(() =>
        project.checker.getSignaturesOfType(constituent.type, SignatureKind.Call),
      );
      const constructQuery = await query(() =>
        project.checker.getSignaturesOfType(constituent.type, SignatureKind.Construct),
      );
      const propertyQuery = await query(() =>
        project.checker.getPropertiesOfType(constituent.type),
      );
      const indexQuery = await query(() => project.checker.getIndexInfosOfType(constituent.type));

      if (callQuery.ok) constituent.callSignatureCount = callQuery.value.length;
      if (constructQuery.ok) constituent.constructSignatureCount = constructQuery.value.length;
      if (propertyQuery.ok) constituent.propertyCount = propertyQuery.value.length;
      if (indexQuery.ok) constituent.indexCount = indexQuery.value.length;

      if (!callQuery.ok || !constructQuery.ok || !propertyQuery.ok || !indexQuery.ok) {
        complete = false;
        shapeComplete = false;
        structuralDetailState = "unavailable";
        reason = "member-shape-unavailable";
      }

      if (callQuery.ok && callQuery.value.length === 1) {
        const signature = await observeNativePromiseBrandSignature(
          context,
          request,
          callQuery.value[0]!,
          contexts,
          filename,
          issues,
        );

        constituent.callSignatures = Object.freeze([signature.observation]);

        if (!signature.complete) {
          complete = false;
          reason ??= signature.reason ?? "member-declaration-unavailable";
        }

        if (!signature.shapeComplete) {
          complete = false;
          shapeComplete = false;
          structuralDetailState = "unavailable";
          reason = signature.reason ?? "member-shape-unavailable";
        } else if (signature.observation.parameterDetailState === "bounded") {
          structuralDetailState = "bounded";
        }
      } else if (callQuery.ok && callQuery.value.length === 0) {
        constituent.callSignatures = Object.freeze([]);
      } else if (callQuery.ok) {
        structuralDetailState = "bounded";
      }
    }
  }

  const constituents = Object.freeze(
    mutable.map((constituent) => {
      const { type: _type, ...data } = constituent;

      return Object.freeze(data);
    }),
  );
  const observation = Object.freeze({ isUnion, structuralDetailState, constituents });
  const object = expandObjectIndex === undefined ? undefined : mutable[expandObjectIndex];
  const signature = object?.callSignatures?.[0];
  const matchesTargetShape =
    isUnion &&
    shapeComplete &&
    mutable.length === 2 &&
    undefinedCount === 1 &&
    objectIndexes.length === 1 &&
    object?.callSignatureCount === 1 &&
    object.constructSignatureCount === 0 &&
    object.propertyCount === 0 &&
    object.indexCount === 0 &&
    signature?.typeParameterCount === 0 &&
    signature.hasThisParameter === false &&
    signature.hasPredicate === false &&
    signature.hasRestParameter === false &&
    signature.parameterCount === 1 &&
    signature.parameterDetailState === "captured" &&
    signature.parameters?.length === 1 &&
    signature.parameters[0]?.optional === false &&
    signature.parameters[0]?.rest === false &&
    signature.parameters[0]?.typeKind === "unknown" &&
    signature.returnTypeKind === "boolean";

  return {
    observation,
    complete,
    shapeComplete,
    matchesTargetShape,
    ...(reason ? { reason } : {}),
  };
}

interface BindingNativePromiseBrandSignatureRead {
  readonly observation: BindingMemberCallSignatureObservation;
  readonly complete: boolean;
  readonly shapeComplete: boolean;
  readonly reason?: BindingExportedMemberObservation["reason"];
}

async function observeNativePromiseBrandSignature(
  context: BindingSessionContext,
  request: ParsedBindingRequest,
  signature: NativeSignature,
  contexts: readonly BindingSessionContext[],
  filename: string,
  issues: BindingReadIssue[],
): Promise<BindingNativePromiseBrandSignatureRead> {
  const project = context.project;
  const query = <Value>(operation: () => PromiseLike<Value>) =>
    queryBindingProject(context, contexts, issues, filename, request.specifier, operation);

  if (!project)
    return {
      observation: Object.freeze({}),
      complete: false,
      shapeComplete: false,
      reason: "member-shape-unavailable",
    };

  let complete = true;
  let shapeComplete = true;
  let reason: BindingExportedMemberObservation["reason"];
  let parameterNodes: readonly BindingParameterNode[] | undefined;
  const typeParametersQuery = await query(() => signature.getTypeParameters());
  const thisParameterQuery = await query(() => signature.getThisParameter());
  const predicateQuery = await query(() => project.checker.getTypePredicateOfSignature(signature));
  const parametersQuery = await query(() => signature.getParameters());
  const returnTypeQuery = await query(() => project.checker.getReturnTypeOfSignature(signature));
  const hasRestParameter = signature.hasRestParameter;
  let declaration: BindingMemberDeclarationObservation | undefined;
  const declarationHandle = signature.declaration;

  if (declarationHandle) {
    const result = await observeBindingMemberDeclaration(
      context,
      contexts,
      issues,
      filename,
      request.specifier,
      declarationHandle,
      "call-signature",
    );

    declaration = result.observation;
    parameterNodes = result.node
      ? (result.node as BindingSignatureDeclarationNode).parameters
      : undefined;

    if (!result.complete) {
      complete = false;
      reason = "member-declaration-unavailable";
    }
  } else {
    complete = false;
    reason = "member-declaration-unavailable";

    pushBindingIssue(issues, {
      code: "EXPORTED_MEMBER_DECLARATION_UNAVAILABLE",
      target: context.target,
      filename,
      message: "The actual call signature has no declaration handle in its producing Project.",
      ...(request.specifier ? { specifier: request.specifier } : {}),
    });
  }

  if (
    !typeParametersQuery.ok ||
    !thisParameterQuery.ok ||
    !predicateQuery.ok ||
    !parametersQuery.ok ||
    !returnTypeQuery.ok ||
    !returnTypeQuery.value
  ) {
    complete = false;
    shapeComplete = false;
    reason = "member-shape-unavailable";

    if (returnTypeQuery.ok && !returnTypeQuery.value)
      pushBindingIssue(issues, {
        code: "EXPORTED_MEMBER_TYPE_UNAVAILABLE",
        target: context.target,
        filename,
        message: "The actual call signature returned no return type.",
        ...(request.specifier ? { specifier: request.specifier } : {}),
      });
  }

  let parameters: readonly BindingMemberParameterObservation[] | undefined;
  let parameterDetailState: BindingMemberCallSignatureObservation["parameterDetailState"] =
    "unavailable";
  const parameterCount = parametersQuery.ok ? parametersQuery.value.length : undefined;

  if (parametersQuery.ok && parameterCount !== 1) {
    parameterDetailState = "bounded";
  } else if (parametersQuery.ok) {
    const parameter = parametersQuery.value[0]!;
    const syntax = parameterNodes?.length === 1 ? parameterNodes[0] : undefined;
    const typeQuery = await query(() => project.checker.getParameterType(signature, 0));
    const facts: {
      optional?: boolean;
      rest?: boolean;
      typeFlags?: number;
      typeKind?: BindingMemberPrimitiveKind;
    } = {};

    if (syntax) {
      facts.optional =
        (parameter.flags & SymbolFlags.Optional) !== 0 ||
        syntax.questionToken !== undefined ||
        syntax.initializer !== undefined;
      facts.rest = syntax.dotDotDotToken !== undefined;
    } else {
      complete = false;
      shapeComplete = false;
      reason = "member-shape-unavailable";

      pushBindingIssue(issues, {
        code: "EXPORTED_MEMBER_DECLARATION_UNAVAILABLE",
        target: context.target,
        filename,
        message:
          "The actual signature parameter list does not align with one resolved declaration syntax node.",
        ...(request.specifier ? { specifier: request.specifier } : {}),
      });
    }

    if (typeQuery.ok && typeQuery.value) {
      facts.typeFlags = typeQuery.value.flags;
      facts.typeKind = bindingMemberPrimitiveKind(typeQuery.value);
    } else {
      complete = false;
      shapeComplete = false;
      reason = "member-shape-unavailable";

      if (typeQuery.ok)
        pushBindingIssue(issues, {
          code: "EXPORTED_MEMBER_TYPE_UNAVAILABLE",
          target: context.target,
          filename,
          message: "The actual call signature returned no type for its parameter.",
          ...(request.specifier ? { specifier: request.specifier } : {}),
        });
    }

    parameters = Object.freeze([Object.freeze(facts)]);
    parameterDetailState = syntax && typeQuery.ok && typeQuery.value ? "captured" : "unavailable";
  }

  const returnType = returnTypeQuery.ok ? returnTypeQuery.value : undefined;
  const observation = Object.freeze({
    ...(typeParametersQuery.ok ? { typeParameterCount: typeParametersQuery.value.length } : {}),
    ...(thisParameterQuery.ok ? { hasThisParameter: thisParameterQuery.value !== undefined } : {}),
    ...(predicateQuery.ok ? { hasPredicate: predicateQuery.value !== undefined } : {}),
    hasRestParameter,
    ...(parameterCount === undefined ? {} : { parameterCount }),
    parameterDetailState,
    ...(parameters ? { parameters } : {}),
    ...(returnType
      ? {
          returnTypeFlags: returnType.flags,
          returnTypeKind: bindingMemberPrimitiveKind(returnType),
        }
      : {}),
    ...(declaration ? { declaration } : {}),
  });

  return {
    observation,
    complete,
    shapeComplete,
    ...(reason ? { reason } : {}),
  };
}

interface BrowserExecutableModule {
  readonly filename: string;
  readonly digest: string;
  readonly requests: readonly {
    readonly start: number;
    readonly end: number;
    readonly textDigest: string;
    readonly kind: "static" | "re-export";
    readonly specifier: string;
    readonly target: string;
    readonly digest: string;
  }[];
}

interface BrowserExecutableGraph {
  readonly program: readonly BrowserModuleProgramSourceObservation[];
  readonly programPaths: ReadonlySet<string>;
  readonly modules: Map<string, BrowserExecutableModule>;
}

function createBrowserExecutableGraph(
  program: readonly BrowserModuleProgramSourceObservation[],
): BrowserExecutableGraph {
  return {
    program,
    programPaths: new Set(program.map((item) => normalize(item.filename))),
    modules: new Map(),
  };
}

function browserExecutableTarget(
  resolver: CapturedResolverObservation,
  edge: ModuleResolutionEdge,
  declaration?: BrowserModuleProgramSourceObservation,
): CapturedModuleSource | undefined {
  if (
    edge.outcome !== "resolved" ||
    !sameStrings(edge.provenance.conditions, resolver.effectiveConditions) ||
    !sameStrings(edge.provenance.conditionPath, edge.conditionPath) ||
    !/\.(?:js|mjs)$/u.test(edge.resolvedFilename) ||
    /\.d\.\w+$/iu.test(edge.resolvedFilename)
  )
    return undefined;

  const filename = edge.resolvedFilename;
  const identity = capturedPathIdentity(resolver, filename);
  const sources = resolver.sources.filter(
    (item) => normalize(item.filename) === normalize(filename),
  );
  const selected = sources[0];

  if (
    identity?.canonicalPath !== filename ||
    sources.length !== 1 ||
    selected?.filename !== filename ||
    selected.digest !== edge.resolvedDigest ||
    bindingDigest(selected.source) !== selected.digest
  )
    return undefined;

  const path = edge.provenance.packageManifest;

  if (!path)
    return !declaration &&
      edge.conditionPath.length === 0 &&
      (edge.specifier.startsWith("./") || edge.specifier.startsWith("../")) &&
      resolve(dirname(edge.from), edge.specifier) === filename
      ? selected
      : undefined;

  const manifests = resolver.manifests.filter(
    (item) => normalize(item.filename) === normalize(path),
  );
  const manifest = manifests[0];

  if (manifests.length !== 1 || manifest?.filename !== path) return undefined;

  if (edge.provenance.packageImport !== undefined)
    return !declaration && capturedPackageImportMatchesEdge(manifest, edge, selected, resolver)
      ? selected
      : undefined;

  if (!capturedManifestMatchesProvenance(manifest, edge.provenance)) return undefined;

  let owner = declaration?.filename;

  if (declaration && normalize(declaration.packageJsonDirectory) !== normalize(dirname(path))) {
    const alias = capturedPathIdentity(resolver, declaration.filename);
    const subpath = relative(declaration.packageJsonDirectory, declaration.filename);

    if (
      !alias ||
      !subpath ||
      isAbsolute(subpath) ||
      subpath.startsWith("..") ||
      normalize(resolve(dirname(path), subpath)) !== normalize(alias.canonicalPath)
    )
      return undefined;

    owner = alias.canonicalPath;
  }

  if (!matchesCapturedPackageExport(manifest, edge, owner)) return undefined;

  return selected;
}

function collectBrowserPackageModules(
  graph: BrowserExecutableGraph,
  request: ModuleBindingObservation,
  resolver: CapturedResolverObservation,
): boolean {
  const { edge, declarations, selectedSource } = request;
  const handle = declarations[0];

  if (
    edge?.outcome !== "resolved" ||
    !selectedSource ||
    request.generatedAliasOrigin ||
    !isRuntimeBindingRequest(request.request) ||
    request.request.specifier !== edge.specifier ||
    declarations.length !== 1 ||
    !handle ||
    handle.syntaxKind !== SyntaxKind.SourceFile
  )
    return false;

  const owners = graph.program.filter(
    (item) => normalize(item.filename) === normalize(handle.filename),
  );
  const owner = owners[0];
  const importer = capturedPathIdentity(resolver, request.importer.filename);
  const matches = resolver.edges.filter(
    (item) => item.from === importer?.canonicalPath && item.specifier === edge.specifier,
  );

  if (
    owners.length !== 1 ||
    !owner?.isDeclarationFile ||
    owner.sourceDigest !== handle.sourceDigest ||
    matches.length !== 1 ||
    !sameModuleResolutionEdgeV2(matches[0]!, edge)
  )
    return false;

  const entry = browserExecutableTarget(resolver, edge, owner);

  if (
    !entry ||
    selectedSource.filename !== entry.filename ||
    selectedSource.digest !== entry.digest
  )
    return false;

  const pending = [entry];

  while (pending.length) {
    const source = pending.pop()!;
    const key = normalize(source.filename);

    if (graph.modules.has(key)) continue;

    if (
      graph.programPaths.has(key) ||
      resolver.pathIdentities.some(
        (identity) =>
          identity.canonicalPath === source.filename &&
          graph.programPaths.has(normalize(identity.lexicalPath)),
      )
    )
      return false;

    const coverage = moduleImportCoverage(source.filename, source.source, "browser");

    if (!coverage.complete || coverage.dynamicImports.length) return false;

    const outgoing = resolver.edges.filter((item) => normalize(item.from) === key);
    const requests: BrowserExecutableModule["requests"][number][] = [];
    const used = new Set<string>();

    for (const site of coverage.imports) {
      if (
        site.typeOnly ||
        site.kind === "dynamic" ||
        site.start < 0 ||
        site.end <= site.start ||
        site.end > source.source.length
      )
        return false;

      const edges = outgoing.filter((item) => item.specifier === site.specifier);
      const observed = edges[0];

      if (edges.length !== 1 || observed?.from !== source.filename) return false;

      const target = browserExecutableTarget(resolver, observed);

      if (!target) return false;

      pending.push(target);
      used.add(site.specifier);
      requests.push(
        Object.freeze({
          start: site.start,
          end: site.end,
          textDigest: bindingDigest(source.source.slice(site.start, site.end)),
          kind: site.kind,
          specifier: site.specifier,
          target: target.filename,
          digest: target.digest,
        }),
      );
    }

    if (outgoing.length !== used.size) return false;

    graph.modules.set(
      key,
      Object.freeze({
        filename: source.filename,
        digest: source.digest,
        requests: Object.freeze(requests),
      }),
    );
  }

  return true;
}

export function browserExecutableModulesIntact(
  evidence: BrowserModuleBindingsEvidence,
  resolver: ModuleResolver,
): boolean {
  if (evidence.requests.some((row) => row.managedRoute) && !managedRouteOwners.get(evidence)?.())
    return false;

  const graph = createBrowserExecutableGraph(evidence.programPopulation);

  for (const request of evidence.requests) {
    if (
      !request.selectedSource ||
      graph.programPaths.has(normalize(request.selectedSource.filename))
    )
      continue;

    if (!collectBrowserPackageModules(graph, request, evidence.resolver)) return false;
  }

  return (
    graph.modules.size === evidence.executableModules.length &&
    isDeepStrictEqual([...graph.modules.values()], evidence.executableModules) &&
    capturedResolverPathIdentitiesIntact(resolver, evidence.resolver.pathIdentities)
  );
}

async function loadResolvedBindingSource(
  context: BindingSessionContext,
  observed: {
    readonly observation: ModuleBindingObservation;
    readonly record: BindingRequestRecord;
    readonly selectedSource?: CapturedModuleSource;
  },
  contexts: readonly BindingSessionContext[],
  issues: BindingReadIssue[],
  executables: BrowserExecutableGraph | undefined,
  resolver: CapturedResolverObservation | undefined,
): Promise<BindingProgramSource | undefined> {
  const edge = observed.observation.edge;
  const selected = observed.selectedSource;

  if (edge?.outcome !== "resolved" || !edge.resolvedFilename || !selected) return undefined;

  const query = await queryBindingProject(
    context,
    contexts,
    issues,
    edge.from,
    edge.specifier,
    () => context.project!.program.getSourceFile(edge.resolvedFilename!),
  );

  if (!query.ok) return undefined;

  const sourceFile = query.value;

  if (!sourceFile) {
    if (
      context.browserBindingEvidenceScope &&
      executables &&
      resolver &&
      collectBrowserPackageModules(executables, observed.observation, resolver)
    )
      return undefined;

    pushBindingIssue(issues, {
      code: "PROGRAM_SOURCE_MISSING",
      target: context.target,
      filename: edge.resolvedFilename,
      message: "The resolved runtime source is not present in the actual checking Program.",
      specifier: edge.specifier,
    });

    return undefined;
  }

  if (
    !bindingSameProgramPath(context, sourceFile.fileName, edge.resolvedFilename) ||
    bindingDigest(sourceFile.text) !==
      (observed.observation.managedRoute?.programSourceDigest ?? selected.digest)
  ) {
    pushBindingIssue(issues, {
      code: "PROGRAM_SOURCE_MISMATCH",
      target: context.target,
      filename: sourceFile.fileName,
      message: "The Program SourceFile path or bytes differ from the resolver-selected source.",
      specifier: edge.specifier,
    });

    return undefined;
  }

  const programSource = bindingProgramSource(context, sourceFile);

  if (!programSource.sourceDigest) {
    pushBindingIssue(issues, {
      code: "PROGRAM_SOURCE_MISMATCH",
      target: context.target,
      filename: sourceFile.fileName,
      message: "Resolver bytes do not independently prove that this Project consumed the source.",
      specifier: edge.specifier,
    });

    return undefined;
  }

  return programSource;
}

async function queryBindingProject<Value>(
  context: BindingSessionContext,
  contexts: readonly BindingSessionContext[],
  issues: BindingReadIssue[],
  filename: string,
  specifier: string | undefined,
  operation: () => PromiseLike<Value>,
): Promise<BindingQueryResult<Value>> {
  const progress = context.queryProgress;
  progress?.boundary("pre");
  if (!bindingSessionsIntact(contexts, issues)) {
    progress?.boundary("idle");
    return { ok: false };
  }

  try {
    progress?.boundary("await");
    const value = await operation();

    progress?.boundary("post");
    if (!bindingSessionsIntact(contexts, issues)) {
      progress?.boundary("idle");
      return { ok: false };
    }
    progress?.boundary("idle", true);

    return { ok: true, value };
  } catch (error) {
    progress?.boundary("idle");
    pushBindingIssue(issues, {
      code: "QUERY_FAILED",
      target: context.target,
      filename,
      message:
        "The public TypeScript Project query failed" +
        (error instanceof Error && error.message ? ": " + error.message : "."),
      ...(specifier ? { specifier } : {}),
    });

    bindingSessionsIntact(contexts, issues);

    return { ok: false };
  }
}

function bindingSessionsIntact(
  contexts: readonly BindingSessionContext[],
  issues: BindingReadIssue[],
): boolean {
  for (const context of contexts) {
    if (context.halted) return false;

    if (!context.ready || !context.session || !context.project || !context.origin) {
      context.halted = true;

      return false;
    }

    try {
      if (
        !isCheckingSessionActive(context.session) ||
        context.session.project !== context.project ||
        (context.pairedBindingEvidenceScope && context.project.program !== context.pairedProgram) ||
        !context.origin.isActive()
      ) {
        context.halted = true;
        pushBindingIssue(issues, {
          code: "SESSION_DISPOSED_DURING_QUERY",
          target: context.target,
          message: "A checker session stopped owning its original Project during the read.",
        });

        return false;
      }

      const currentResult = context.session.result;
      const currentOrigin = checkedSourceOrigin(context.session, currentResult);

      if (
        currentOrigin !== context.origin ||
        !context.origin.inputSnapshot.ownsCaptured(currentResult.checkingInputs)
      ) {
        context.halted = true;
        pushBindingIssue(issues, {
          code: "RESULT_ORIGIN_UNOWNED",
          target: context.target,
          message:
            "The current issued checking result no longer belongs to its original source owner.",
        });

        return false;
      }

      const inputsChanged = !sameCapturedCheckingInputPrefix(
        context.baselineInputs,
        currentResult.checkingInputs,
      );
      let environmentChanged = false;

      if (context.liveTyping) {
        const previousLive = context.liveTyping;
        const currentLive = readLiveTypingInputCapture(context.session);

        if (!currentLive) {
          context.liveTyping = undefined;
          context.halted = true;
          pushBindingIssue(issues, {
            code: "LIVE_WITNESS_UNAVAILABLE",
            target: context.target,
            message: "The live typing-input owner changed while a Project query was pending.",
          });

          return false;
        }

        environmentChanged = currentLive.environment !== previousLive.environment;
        context.liveTyping = currentLive;
      }

      if (inputsChanged)
        pushBindingIssue(issues, {
          code: "HOST_OBSERVATION_CHANGED",
          target: context.target,
          message:
            "An earlier checking-input row was replaced during the read; the original snapshot owner is required.",
        });

      if (environmentChanged)
        pushBindingIssue(issues, {
          code: "LIVE_WITNESS_UNAVAILABLE",
          target: context.target,
          message: "The retained typing-input environment changed during a Project query.",
        });

      if (inputsChanged || environmentChanged) {
        context.halted = true;

        return false;
      }
    } catch {
      context.halted = true;
      pushBindingIssue(issues, {
        code: "SESSION_DISPOSED_DURING_QUERY",
        target: context.target,
        message: "The checker session could not be revalidated after a Project query.",
      });

      return false;
    }
  }

  return true;
}

function sameCapturedCheckingInputPrefix(
  baseline: readonly CapturedCheckingInput[],
  current: readonly CapturedCheckingInput[],
): boolean {
  return baseline.every((input, index) => current[index] === input);
}

function pushBindingIssue(issues: BindingReadIssue[], issue: BindingReadIssue): void {
  issues.push(Object.freeze(issue));
}

function deduplicateBindingIssues(
  issues: readonly BindingReadIssue[],
): readonly BindingReadIssue[] {
  const seen = new Set<string>();

  return issues.filter((issue) => {
    const key = [
      issue.code,
      issue.target,
      issue.filename ?? "",
      issue.specifier ?? "",
      issue.message,
    ].join("\0");

    if (seen.has(key)) return false;

    seen.add(key);

    return true;
  });
}

function captureResolverMissing(context: BindingSessionContext, issues: BindingReadIssue[]): void {
  if (!context.resolver)
    pushBindingIssue(issues, {
      code: "RESOLVER_UNAVAILABLE",
      target: context.target,
      message: "No actual ModuleResolver is associated with this checking session.",
    });
}

function bindingResolverPathCandidates(
  context: BindingSessionContext,
  paths: readonly string[],
): readonly string[] {
  const candidates = new Set(paths);

  for (const item of context.liveTyping?.environment.sourceFiles ?? [])
    candidates.add(item.filename);

  for (const item of context.origin?.population ?? []) candidates.add(item.nativeKey);

  for (const item of context.resolver?.capturedSources ?? []) candidates.add(item.filename);

  for (const edge of context.resolver?.capturedEdges ?? []) {
    candidates.add(edge.from);
    if (edge.resolvedFilename) candidates.add(edge.resolvedFilename);
  }

  return Object.freeze([...candidates]);
}

function snapshotBindingResolver(
  context: BindingSessionContext,
  paths: readonly string[],
  issues: BindingReadIssue[],
  previous?: CapturedResolverObservation,
): CapturedResolverObservation | undefined {
  const resolver = context.resolver;

  if (!resolver) return undefined;

  const edges = resolver.capturedEdges.map(copyModuleResolutionEdgeV2);

  let generatedAliasOrigins: CapturedResolverObservation["generatedAliasOrigins"];

  try {
    generatedAliasOrigins = Object.freeze({
      state: "captured",
      records: Object.freeze(resolver.capturedGeneratedAliasOrigins.map(copyGeneratedAliasOrigin)),
      retainedPriorCapture: false,
    });
  } catch (error) {
    const previousInventory = previous?.generatedAliasOrigins;
    const retainedPriorCapture = previousInventory?.state === "captured";
    const priorRecords =
      previousInventory?.state === "captured" ? previousInventory.records : Object.freeze([]);

    generatedAliasOrigins = Object.freeze({
      state: "unavailable",
      records: priorRecords,
      retainedPriorCapture,
    });
    pushBindingIssue(issues, {
      code: "RESOLVER_SNAPSHOT_UNAVAILABLE",
      target: context.target,
      message:
        "The same-session resolver refused its generated-alias inventory snapshot" +
        (error instanceof Error && error.message ? ": " + error.message : "."),
    });
  }

  const edgePaths = edges.flatMap((edge) => {
    const scope = edge.packageImportScope;

    if (!scope) return [];

    return [
      scope.issuer.requested,
      ...(scope.kind === "walked"
        ? [
            ...scope.absent.map((path) => path.requested),
            scope.terminal.path.requested,
            dirname(scope.terminal.path.requested),
            ...(scope.selection.kind === "target" && scope.selection.targetPath !== null
              ? [scope.selection.targetPath.requested]
              : []),
          ]
        : []),
    ];
  });
  const pathIdentities = [...paths, ...edgePaths].flatMap((path) => {
    const identity = resolver.capturedPathIdentity(path);

    return identity ? [identity] : [];
  });
  const uniquePathIdentities = new Map<
    string,
    CapturedResolverObservation["pathIdentities"][number]
  >();

  for (const identity of pathIdentities)
    uniquePathIdentities.set(normalize(identity.lexicalPath), identity);

  const capturedPathIdentities = [...uniquePathIdentities.values()].sort((left, right) =>
    left.lexicalPath < right.lexicalPath ? -1 : left.lexicalPath > right.lexicalPath ? 1 : 0,
  );

  return Object.freeze({
    effectiveConditions: Object.freeze([...resolver.activeConditions]),
    sources: Object.freeze(resolver.capturedSources.map((source) => Object.freeze({ ...source }))),
    manifests: Object.freeze(
      resolver.capturedManifests.map((manifest) => Object.freeze({ ...manifest })),
    ),
    edges: Object.freeze(edges),
    pathIdentities: Object.freeze(capturedPathIdentities),
    generatedAliasOrigins,
  });
}

function copyGeneratedAliasOrigin(
  origin: CapturedGeneratedAliasOrigin,
): CapturedGeneratedAliasOrigin {
  if (origin.selectionKind === "framework-package")
    return Object.freeze({
      ...origin,
      normalRequestEdge: copyModuleResolutionEdgeV2(origin.normalRequestEdge),
      effectiveConditions: Object.freeze([...origin.effectiveConditions]),
      conditionPath: Object.freeze([...origin.conditionPath]),
    });

  return Object.freeze({
    ...origin,
    effectiveConditions: Object.freeze([...origin.effectiveConditions]),
    conditionPath: Object.freeze([...origin.conditionPath]),
  });
}

function capturedResolverPathIdentitiesIntact(
  resolver: ModuleResolver | undefined,
  identities: CapturedResolverObservation["pathIdentities"],
): boolean {
  if (!resolver) return identities.length === 0;

  return identities.every((identity) => {
    const current = resolver.capturedPathIdentity(identity.lexicalPath);

    return (
      current !== undefined &&
      current.lexicalPath === identity.lexicalPath &&
      current.canonicalPath === identity.canonicalPath
    );
  });
}

function sameResolverObservation(
  left: CapturedResolverObservation,
  right: CapturedResolverObservation,
): boolean {
  return (
    sameStrings(left.effectiveConditions, right.effectiveConditions) &&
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
    sameGeneratedAliasOriginInventory(left.generatedAliasOrigins, right.generatedAliasOrigins) &&
    left.edges.length === right.edges.length &&
    left.edges.every((edge, index) => {
      const other = right.edges[index];

      return other !== undefined && sameModuleResolutionEdgeV2(edge, other);
    })
  );
}

function sameGeneratedAliasOriginInventory(
  left: CapturedResolverObservation["generatedAliasOrigins"],
  right: CapturedResolverObservation["generatedAliasOrigins"],
): boolean {
  return (
    left.state === right.state &&
    left.retainedPriorCapture === right.retainedPriorCapture &&
    left.records.length === right.records.length &&
    left.records.every((origin, index) => {
      const other = right.records[index];

      return (
        other !== undefined &&
        origin.selectionKind === other.selectionKind &&
        (origin.selectionKind !== "framework-package" ||
          (other.selectionKind === "framework-package" &&
            sameModuleResolutionEdgeV2(origin.normalRequestEdge, other.normalRequestEdge))) &&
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
    })
  );
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((item, index) => item === right[index]);
}

function sameOptionalStrings(
  left: readonly string[] | undefined,
  right: readonly string[] | undefined,
): boolean {
  return left === undefined || right === undefined ? left === right : sameStrings(left, right);
}

function bindingDigest(value: string): string {
  return "sha256-" + createHash("sha256").update(value).digest("hex");
}

function capturedManifestMatchesProvenance(
  manifest: CapturedPackageManifest,
  provenance: ModuleResolutionProvenance,
): boolean {
  if (bindingDigest(manifest.source) !== manifest.digest) return false;

  let parsed: unknown;

  try {
    parsed = JSON.parse(manifest.source) as unknown;
  } catch {
    return false;
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;

  const fields = parsed as { readonly name?: unknown } & object;
  const packageName = typeof fields.name === "string" ? fields.name : undefined;
  const exportsPresent = Object.prototype.hasOwnProperty.call(fields, "exports");
  const importsPresent = Object.prototype.hasOwnProperty.call(fields, "imports");

  return (
    exportsPresent &&
    exportsPresent === manifest.exportsPresent &&
    importsPresent === manifest.importsPresent &&
    packageName === manifest.packageName &&
    packageName === provenance.packageName
  );
}

function capturedPackageImportMatchesEdge(
  manifest: CapturedPackageManifest,
  edge: ModuleResolutionEdge,
  selectedSource: CapturedModuleSource | undefined,
  resolver: CapturedResolverObservation,
): boolean {
  const provenance = edge.provenance;
  const scope = edge.packageImportScope;

  if (
    edge.outcome !== "resolved" ||
    !provenance?.packageImport ||
    provenance.packageSubpath !== undefined ||
    !scope ||
    scope.kind !== "walked" ||
    scope.terminal.kind !== "manifest" ||
    scope.selection.kind !== "target" ||
    scope.selection.targetPath === null ||
    scope.issuer.canonical !== edge.from ||
    edge.specifier !== provenance.packageImport ||
    scope.selection.key !== provenance.packageImport ||
    !sameStrings(scope.selection.conditionPath, provenance.conditionPath) ||
    !sameStrings(edge.conditionPath, provenance.conditionPath) ||
    !sameStrings(provenance.conditions, resolver.effectiveConditions) ||
    scope.terminal.path.canonical !== manifest.filename ||
    scope.terminal.digest !== manifest.digest ||
    provenance.packageManifest !== manifest.filename ||
    scope.selection.targetPath.canonical !== edge.resolvedFilename ||
    !selectedSource ||
    selectedSource.filename !== edge.resolvedFilename ||
    selectedSource.digest !== edge.resolvedDigest ||
    bindingDigest(selectedSource.source) !== selectedSource.digest
  )
    return false;

  if (!capturedResolutionPathMatches(resolver, scope.issuer)) return false;

  let directory = dirname(scope.issuer.canonical);

  for (const absent of scope.absent) {
    if (
      basename(directory) === "node_modules" ||
      normalize(absent.requested) !== normalize(resolve(join(directory, "package.json"))) ||
      !capturedResolutionPathMatches(resolver, absent)
    )
      return false;

    directory = dirname(directory);
  }

  if (
    normalize(scope.terminal.path.requested) !==
      normalize(resolve(join(directory, "package.json"))) ||
    !capturedResolutionPathMatches(resolver, scope.terminal.path)
  )
    return false;

  const scopeRoot = dirname(scope.terminal.path.requested);
  const rootIdentity = capturedPathIdentity(resolver, scopeRoot);
  const targetIdentity = capturedPathIdentity(resolver, scope.selection.targetPath.requested);

  if (
    !rootIdentity ||
    !targetIdentity ||
    normalize(targetIdentity.canonicalPath) !== normalize(scope.selection.targetPath.canonical) ||
    ![".js", ".mjs", ".cjs"].includes(extname(scope.selection.targetPath.requested).toLowerCase())
  )
    return false;

  const displacement = relative(rootIdentity.canonicalPath, targetIdentity.canonicalPath);

  if (
    !displacement ||
    isAbsolute(displacement) ||
    displacement.startsWith("..") ||
    ![".js", ".mjs", ".cjs"].includes(extname(targetIdentity.canonicalPath).toLowerCase())
  )
    return false;

  const manifestContent = capturedImportsContent(manifest, provenance.packageName);

  if (!manifestContent) return false;

  const imports = manifestContent.imports;
  const key = provenance.packageImport;

  if (!isCapturedPackageImportSpecifier(key) || !Object.prototype.hasOwnProperty.call(imports, key))
    return false;

  const runtimeConditions = provenance.conditions.filter(
    (condition) =>
      condition !== "types" && !condition.startsWith("types@") && !condition.startsWith("types:"),
  );
  const selection = selectCapturedPackageImportTarget(imports[key], runtimeConditions, [key]);

  if (
    selection.kind !== "target" ||
    !sameStrings(selection.conditionPath, scope.selection.conditionPath)
  )
    return false;

  const expectedTarget = capturedPackageImportTargetPath(scopeRoot, selection.target);

  return (
    expectedTarget !== undefined &&
    normalize(expectedTarget) === normalize(scope.selection.targetPath.requested)
  );
}

function capturedImportsContent(
  manifest: CapturedPackageManifest,
  expectedPackageName: string | undefined,
): { readonly imports: Record<string, unknown> } | undefined {
  if (bindingDigest(manifest.source) !== manifest.digest || !manifest.importsPresent)
    return undefined;

  let parsed: unknown;

  try {
    parsed = JSON.parse(manifest.source) as unknown;
  } catch {
    return undefined;
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;

  const fields = parsed as {
    readonly name?: unknown;
    readonly exports?: unknown;
    readonly imports?: unknown;
  } & object;
  const importsPresent = Object.prototype.hasOwnProperty.call(fields, "imports");
  const exportsPresent = Object.prototype.hasOwnProperty.call(fields, "exports");
  const packageName = typeof fields.name === "string" ? fields.name : undefined;
  const imports = fields.imports;

  return importsPresent &&
    importsPresent === manifest.importsPresent &&
    exportsPresent === manifest.exportsPresent &&
    packageName === manifest.packageName &&
    packageName === expectedPackageName &&
    imports !== null &&
    typeof imports === "object" &&
    !Array.isArray(imports)
    ? { imports: imports as Record<string, unknown> }
    : undefined;
}

function selectCapturedPackageImportTarget(
  value: unknown,
  conditions: readonly string[],
  conditionPath: readonly string[],
):
  | { readonly kind: "target"; readonly target: string; readonly conditionPath: readonly string[] }
  | { readonly kind: "other" }
  | { readonly kind: "no-match" } {
  if (typeof value === "string") return { kind: "target", target: value, conditionPath };

  if (!value || typeof value !== "object" || Array.isArray(value)) return { kind: "other" };

  if (Object.keys(value).some(isCapturedArrayIndexKey)) return { kind: "other" };

  for (const [condition, target] of Object.entries(value)) {
    if (condition !== "default" && !conditions.includes(condition)) continue;

    const selected = selectCapturedPackageImportTarget(target, conditions, [
      ...conditionPath,
      condition,
    ]);

    if (selected.kind !== "no-match") return selected;
  }

  return { kind: "no-match" };
}

function capturedPackageImportTargetPath(packageRoot: string, target: string): string | undefined {
  if (!target.startsWith("./") || /[*?#\\]/u.test(target) || /%2f|%5c/iu.test(target))
    return undefined;

  let decoded: string;

  try {
    decoded = decodeURIComponent(target);
  } catch {
    return undefined;
  }

  if (
    decoded.includes("\\") ||
    decoded
      .slice(2)
      .split("/")
      .some((segment) => segment === "." || segment === ".." || segment === "node_modules")
  )
    return undefined;

  let resolvedTarget: string;

  try {
    resolvedTarget = fileURLToPath(
      new URL(
        target,
        pathToFileURL(`${resolve(packageRoot)}${process.platform === "win32" ? "\\" : "/"}`),
      ),
    );
  } catch {
    return undefined;
  }

  const displacement = relative(resolve(packageRoot), resolvedTarget);

  return !displacement || isAbsolute(displacement) || displacement.startsWith("..")
    ? undefined
    : resolvedTarget;
}

function capturedResolutionPathMatches(
  resolver: CapturedResolverObservation,
  path: { readonly requested: string; readonly canonical: string },
): boolean {
  const identity = capturedPathIdentity(resolver, path.requested);

  return identity !== undefined && normalize(identity.canonicalPath) === normalize(path.canonical);
}

function capturedPathIdentity(
  resolver: CapturedResolverObservation,
  requested: string,
): CapturedResolverObservation["pathIdentities"][number] | undefined {
  const matches = resolver.pathIdentities.filter(
    (identity) => normalize(identity.lexicalPath) === normalize(requested),
  );

  return matches.length === 1 ? matches[0] : undefined;
}

function isCapturedArrayIndexKey(key: string): boolean {
  if (!/^\d+$/u.test(key)) return false;

  const value = Number(key);

  return value < 4_294_967_295 && String(value) === key;
}

function isCapturedPackageImportSpecifier(specifier: string): boolean {
  const key = specifier.slice(1);

  return (
    specifier.startsWith("#") &&
    key.length > 0 &&
    !key.startsWith("/") &&
    !key.endsWith("/") &&
    !/[*?\\#]/u.test(key) &&
    !key.includes("://")
  );
}

function compareBindingTargets(
  browserContext: BindingSessionContext,
  nativeContext: BindingSessionContext,
  browser: MutableBindingTargetCapture,
  native: MutableBindingTargetCapture,
  issues: BindingReadIssue[],
): void {
  compareBindingRootRecords(browser, native, issues);
  compareBindingGeneratedAliasAnchors(browser, native, issues);

  const nativeRequests = new Map<string, BindingRequestRecord[]>();

  for (const record of native.requestRecords) {
    const records = nativeRequests.get(record.key) ?? [];
    records.push(record);
    nativeRequests.set(record.key, records);
  }

  const browserKeys = new Set<string>();

  for (const record of browser.requestRecords) {
    browserKeys.add(record.key);
    const matches = nativeRequests.get(record.key) ?? [];

    if (matches.length !== 1) {
      pushBindingIssue(issues, {
        code: matches.length === 0 ? "RESOLUTION_EDGE_NOT_CAPTURED" : "DECLARATION_AMBIGUOUS",
        target: "native",
        filename: record.observation.importer.filename,
        message:
          matches.length === 0
            ? "The browser-reachable importer/request has no exact native Program counterpart."
            : "The native Program has multiple counterparts for one browser importer/request.",
        ...(record.observation.request.specifier
          ? { specifier: record.observation.request.specifier }
          : {}),
      });

      continue;
    }

    compareBindingRequestRecords(record, matches[0]!, issues);
  }

  for (const record of native.requestRecords)
    if (!browserKeys.has(record.key))
      pushBindingIssue(issues, {
        code: "BROWSER_GRAPH_INCOMPLETE",
        target: "browser",
        filename: record.observation.importer.filename,
        message:
          "A native request has no browser-reachable counterpart or proven server-only exclusion.",
        ...(record.observation.request.specifier
          ? { specifier: record.observation.request.specifier }
          : {}),
      });

  compareBindingAnalysisRecords(browserContext, nativeContext, browser, native, issues);
}

function compareBindingGeneratedAliasAnchors(
  browser: MutableBindingTargetCapture,
  native: MutableBindingTargetCapture,
  issues: BindingReadIssue[],
): void {
  const nativeByAlias = new Map<string, BindingGeneratedAliasAnchorObservation[]>();

  for (const anchor of native.generatedAliasAnchors) {
    const records = nativeByAlias.get(anchor.origin.aliasSpecifier) ?? [];
    records.push(anchor);
    nativeByAlias.set(anchor.origin.aliasSpecifier, records);
  }

  const browserAliases = new Set<string>();

  for (const anchor of browser.generatedAliasAnchors) {
    const alias = anchor.origin.aliasSpecifier;
    browserAliases.add(alias);
    const matches = nativeByAlias.get(alias) ?? [];

    if (matches.length !== 1) {
      pushBindingIssue(issues, {
        code: "GENERATED_ALIAS_ANCHOR_UNAVAILABLE",
        target: "native",
        filename: anchor.origin.issuerFilename,
        message:
          matches.length === 0
            ? "The browser alias anchor has no matching native-session resolver origin."
            : "The native session has multiple resolver origins for one alias anchor.",
        specifier: anchor.origin.requestSpecifier,
      });

      continue;
    }

    const other = matches[0]!;

    if (
      anchor.state !== other.state ||
      anchor.issuerOwner !== other.issuerOwner ||
      !sameBindingGeneratedAliasIdentity(anchor.origin, other.origin) ||
      anchor.programSource?.sourceDigest !== other.programSource?.sourceDigest ||
      !sameBindingAliasAnchorRequests(anchor.requests, other.requests)
    )
      pushBindingIssue(issues, {
        code: "GENERATED_ALIAS_ANCHOR_UNAVAILABLE",
        target: "both",
        filename: anchor.origin.issuerFilename,
        message:
          "Browser and native Projects have different issuer ownership or actual value-import observations for this alias.",
        specifier: anchor.origin.requestSpecifier,
      });
  }

  for (const anchor of native.generatedAliasAnchors)
    if (!browserAliases.has(anchor.origin.aliasSpecifier))
      pushBindingIssue(issues, {
        code: "GENERATED_ALIAS_ANCHOR_UNAVAILABLE",
        target: "browser",
        filename: anchor.origin.issuerFilename,
        message: "The native alias anchor has no matching browser-session resolver origin.",
        specifier: anchor.origin.requestSpecifier,
      });
}

function sameBindingAliasAnchorRequests(
  left: BindingGeneratedAliasAnchorObservation["requests"],
  right: BindingGeneratedAliasAnchorObservation["requests"],
): boolean {
  return (
    left.length === right.length &&
    left.every((request, index) => {
      const other = right[index];

      return (
        other !== undefined &&
        request.relation === other.relation &&
        request.kind === other.kind &&
        request.specifier === other.specifier &&
        request.typeOnly === other.typeOnly &&
        request.valueImport === other.valueImport &&
        sameBindingNames(request.bindings, other.bindings) &&
        request.checkedSpan.start === other.checkedSpan.start &&
        request.checkedSpan.end === other.checkedSpan.end &&
        request.textDigest === other.textDigest
      );
    })
  );
}

function compareBindingRootRecords(
  browser: MutableBindingTargetCapture,
  native: MutableBindingTargetCapture,
  issues: BindingReadIssue[],
): void {
  if (browser.roots.length !== native.roots.length) {
    pushBindingIssue(issues, {
      code: "ROOT_SELECTOR_UNOWNED",
      target: "both",
      message: "The browser and native Projects observed different numbers of root selectors.",
    });

    return;
  }

  for (const [index, root] of browser.roots.entries()) {
    const other = native.roots[index];

    if (
      !other ||
      root.filename !== other.filename ||
      root.sourceDigest !== other.sourceDigest ||
      root.owner !== other.owner ||
      root.programSourceDigest !== other.programSourceDigest
    )
      pushBindingIssue(issues, {
        code: "PROGRAM_SOURCE_MISMATCH",
        target: "both",
        filename: root.filename,
        message: "A browser and native root selector has different authentic source ownership.",
      });
  }
}

function isBindingFrameworkAliasRequest(observation: ModuleBindingObservation): boolean {
  const origin = observation.generatedAliasOrigin;
  const edge = observation.edge;

  if (!origin || origin.selectionKind !== "framework-package" || !edge) return false;

  if (observation.generatedAliasRelation === "package-request")
    return (
      normalize(observation.importer.filename) === normalize(origin.issuerFilename) &&
      observation.request.specifier === origin.requestSpecifier &&
      sameModuleResolutionEdgeV2(edge, origin.normalRequestEdge)
    );

  const path = edge.provenance?.conditionPath;

  return (
    observation.generatedAliasRelation === "generated-alias" &&
    observation.request.specifier === origin.aliasSpecifier &&
    edge.outcome === "resolved" &&
    edge.resolvedFilename === origin.resolvedFilename &&
    edge.resolvedDigest === origin.resolvedDigest &&
    observation.selectedSource?.filename === origin.resolvedFilename &&
    observation.selectedSource.digest === origin.resolvedDigest &&
    (path?.[0] === "generated-entry" || path?.[0] === "compiler-entry") &&
    path[1] === origin.aliasSpecifier &&
    sameStrings(edge.provenance.conditions, origin.effectiveConditions)
  );
}

function compareBindingRequestRecords(
  browser: BindingRequestRecord,
  native: BindingRequestRecord,
  issues: BindingReadIssue[],
): void {
  const left = browser.observation;
  const right = native.observation;
  const filename = left.importer.filename;
  const specifier = left.request.specifier ?? right.request.specifier;

  if (
    left.request.kind !== right.request.kind ||
    left.request.typeOnly !== right.request.typeOnly ||
    !sameBindingNames(left.request.bindings, right.request.bindings)
  )
    pushBindingIssue(issues, {
      code: "PROGRAM_SOURCE_MISMATCH",
      target: "both",
      filename,
      message: "The same importer/request has different actual import/export or type-only syntax.",
      ...(specifier ? { specifier } : {}),
    });

  if (left.importer.sourceDigest !== right.importer.sourceDigest)
    pushBindingIssue(issues, {
      code: "PROGRAM_SOURCE_MISMATCH",
      target: "both",
      filename,
      message: "The browser and native Projects consumed different importer source bytes.",
      ...(specifier ? { specifier } : {}),
    });

  const leftAliasOrigin = left.generatedAliasOrigin;
  const rightAliasOrigin = right.generatedAliasOrigin;

  if (
    Boolean(leftAliasOrigin) !== Boolean(rightAliasOrigin) ||
    (leftAliasOrigin !== undefined &&
      rightAliasOrigin !== undefined &&
      (left.generatedAliasRelation !== right.generatedAliasRelation ||
        !sameBindingGeneratedAliasIdentity(leftAliasOrigin, rightAliasOrigin)))
  )
    pushBindingIssue(issues, {
      code: "GENERATED_ALIAS_ORIGIN_UNAVAILABLE",
      target: "both",
      filename,
      message:
        "The browser and native Program requests do not join the same stable resolver-owned alias origin.",
      ...(specifier ? { specifier } : {}),
    });

  // Framework aliases retain each role's package selection and authored override independently.
  if (
    leftAliasOrigin &&
    rightAliasOrigin &&
    left.generatedAliasRelation === right.generatedAliasRelation &&
    sameBindingGeneratedAliasIdentity(leftAliasOrigin, rightAliasOrigin) &&
    isBindingFrameworkAliasRequest(left) &&
    isBindingFrameworkAliasRequest(right)
  )
    return;

  const leftEdge = left.edge;
  const rightEdge = right.edge;

  if (Boolean(leftEdge) !== Boolean(rightEdge)) {
    if (!left.request.typeOnly && !right.request.typeOnly)
      pushBindingIssue(issues, {
        code: "RESOLUTION_EDGE_NOT_CAPTURED",
        target: "both",
        filename,
        message: "Only one target has a captured runtime edge for the corresponding request.",
        ...(specifier ? { specifier } : {}),
      });
  }

  if (leftEdge && rightEdge) {
    const sourceMismatch =
      leftEdge.outcome !== rightEdge.outcome ||
      leftEdge.resolvedFilename !== rightEdge.resolvedFilename ||
      left.selectedSource?.digest !== right.selectedSource?.digest;

    if (sourceMismatch)
      pushBindingIssue(issues, {
        code: "PROGRAM_SOURCE_MISMATCH",
        target: "both",
        filename,
        message:
          "Browser and native resolution selected different outcomes, canonical source paths, or source bytes.",
        ...(specifier ? { specifier } : {}),
      });
  }

  if (!sameBindingDeclarations(left.declarations, right.declarations))
    pushBindingIssue(issues, {
      code: "PROGRAM_SOURCE_MISMATCH",
      target: "both",
      filename,
      message:
        "Browser and native module symbols have different authenticated declaration identities.",
      ...(specifier ? { specifier } : {}),
    });

  if (!sameBindingExportedMembers(left.exportedMembers, right.exportedMembers))
    pushBindingIssue(issues, {
      code: "EXPORTED_MEMBER_MISMATCH",
      target: "both",
      filename,
      message:
        "Browser and native Projects have different exported-member, callable-shape, or declaration-source observations.",
      ...(specifier ? { specifier } : {}),
    });
}

function sameBindingNames(
  left: ModuleBindingObservation["request"]["bindings"],
  right: ModuleBindingObservation["request"]["bindings"],
): boolean {
  return (
    left.length === right.length &&
    left.every(
      (binding, index) =>
        binding.importedName === right[index]?.importedName &&
        binding.localName === right[index]?.localName &&
        binding.typeOnly === right[index]?.typeOnly,
    )
  );
}

function sameBindingDeclarations(
  left: ModuleBindingObservation["declarations"],
  right: ModuleBindingObservation["declarations"],
): boolean {
  if (left.length !== right.length) return false;

  const identity = (item: ModuleBindingObservation["declarations"][number]) =>
    [
      normalize(item.filename),
      item.sourceDigest,
      item.syntaxKind,
      item.start,
      item.end,
      item.textDigest,
    ].join("\0");

  const leftKeys = left.map(identity).sort();
  const rightKeys = right.map(identity).sort();

  return leftKeys.every((key, index) => key === rightKeys[index]);
}

function sameBindingExportedMembers(
  left: ModuleBindingObservation["exportedMembers"],
  right: ModuleBindingObservation["exportedMembers"],
): boolean {
  if (left.length !== right.length) return false;

  return left.every((member, index) => {
    const other = right[index];

    return (
      other !== undefined &&
      member.binding.importedName === other.binding.importedName &&
      member.binding.localName === other.binding.localName &&
      member.binding.typeOnly === other.binding.typeOnly &&
      member.state === other.state &&
      member.reason === other.reason &&
      member.declarationCount === other.declarationCount &&
      member.isAlias === other.isAlias &&
      sameBindingMemberDeclarations(member.declarations, other.declarations) &&
      sameBindingMemberType(member.type) === sameBindingMemberType(other.type)
    );
  });
}

function sameBindingMemberDeclarations(
  left: readonly BindingMemberDeclarationObservation[],
  right: readonly BindingMemberDeclarationObservation[],
): boolean {
  if (left.length !== right.length) return false;

  const identity = (item: BindingMemberDeclarationObservation) =>
    [
      item.role,
      normalize(item.filename),
      item.canonicalFilename === undefined ? "" : normalize(item.canonicalFilename),
      item.sourceDigest,
      item.syntaxKind,
      item.start,
      item.end,
      item.textDigest,
    ].join("\0");
  const leftKeys = left.map(identity).sort();
  const rightKeys = right.map(identity).sort();

  return leftKeys.every((key, index) => key === rightKeys[index]);
}

function sameBindingMemberType(type: BindingMemberTypeObservation | undefined): string | undefined {
  if (!type) return undefined;

  const constituents = type.constituents.map((constituent) => JSON.stringify(constituent)).sort();

  return JSON.stringify({
    isUnion: type.isUnion,
    structuralDetailState: type.structuralDetailState,
    constituents,
  });
}

function compareBindingAnalysisRecords(
  browserContext: BindingSessionContext,
  nativeContext: BindingSessionContext,
  browser: MutableBindingTargetCapture,
  native: MutableBindingTargetCapture,
  issues: BindingReadIssue[],
): void {
  const nativeByPath = new Map<string, BindingAnalysisObservation[]>();

  for (const analysis of native.analyses) {
    const key = bindingPathKey(
      analysis.filename,
      nativeContext.liveTyping?.environment.projectInputs.root,
    );
    const entries = nativeByPath.get(key) ?? [];
    entries.push(analysis);
    nativeByPath.set(key, entries);
  }

  for (const analysis of browser.analyses) {
    const key = bindingPathKey(
      analysis.filename,
      browserContext.liveTyping?.environment.projectInputs.root,
    );
    const matches = nativeByPath.get(key) ?? [];

    if (matches.length !== 1) {
      pushBindingIssue(issues, {
        code: "LIVE_WITNESS_INCOMPLETE",
        target: "native",
        filename: analysis.filename,
        message:
          "The native session has no unique compiler-analysis owner for this relevant source.",
      });

      continue;
    }

    const other = matches[0]!;

    if (
      analysis.sourceDigest !== other.sourceDigest ||
      analysis.kind !== other.kind ||
      (analysis.kind === "analyzed" &&
        other.kind === "analyzed" &&
        analysis.fingerprint !== other.fingerprint)
    )
      pushBindingIssue(issues, {
        code: "PROGRAM_SOURCE_MISMATCH",
        target: "both",
        filename: analysis.filename,
        message: "The exact compiler-owned analysis projection differs between Projects.",
      });
  }
}

function finishBindingSessionContext(
  context: BindingSessionContext,
  issues: BindingReadIssue[],
): void {
  if (!context.ready || !context.session || !context.origin) return;

  if (
    !isCheckingSessionActive(context.session) ||
    context.session.project !== context.origin.project ||
    !context.origin.isActive() ||
    checkedSourceOrigin(context.session, context.session.result) !== context.origin
  ) {
    context.liveTyping = undefined;
    pushBindingIssue(issues, {
      code: "SESSION_INACTIVE",
      target: context.target,
      message: "The checker session was no longer active at the end of binding observation.",
    });

    return;
  }

  const current = readLiveTypingInputCapture(context.session);

  if (context.liveTyping && !current) {
    context.liveTyping = undefined;
    pushBindingIssue(issues, {
      code: "LIVE_WITNESS_UNAVAILABLE",
      target: context.target,
      message: "The session no longer exposes its authentic live typing-input owner.",
    });

    return;
  }

  if (current) {
    context.liveTyping = current;

    if (context.browserBindingEvidenceScope || context.pairedBindingEvidenceScope) {
      validateBrowserBindingTypingInputs(context, issues, true);
    } else {
      const unresolvedEnvironmentGaps = bindingTypingEnvironmentGaps(context, current.environment);

      if (unresolvedEnvironmentGaps.length > 0)
        pushBindingIssue(issues, {
          code: "LIVE_WITNESS_INCOMPLETE",
          target: context.target,
          message:
            "The final typing-input capture remains incomplete: " +
            unresolvedEnvironmentGaps.join(", "),
        });
    }

    if (current.currentHost.delegated || current.currentHost.lateObservation)
      pushBindingIssue(issues, {
        code: "LIVE_WITNESS_INCOMPLETE",
        target: context.target,
        message: "The closed host recorder observed delegated or late filesystem access.",
      });
  }
}

function bindingTypingEnvironmentGaps(
  context: BindingSessionContext,
  environment: TypingInputEnvironment,
  allowPendingExternalResolver = false,
): readonly string[] {
  const association = context.externalResolverAssociation;
  const gaps = environment.gaps;
  const externalResolverClosed =
    association !== undefined &&
    (association.state === "closed" ||
      (allowPendingExternalResolver && association.state === "pending")) &&
    context.session !== undefined &&
    context.resolver === association.resolver &&
    checkedSessionModuleResolver(context.session) === association.resolver &&
    environment.projectInputs.externalResolverProvided &&
    gaps.length === 1 &&
    gaps[0] === "external-resolution-object-unowned";

  if (!externalResolverClosed) return gaps;

  return Object.freeze([]);
}

function isBrowserModuleOutOfScopeTypingGap(gap: string): gap is BrowserModuleOutOfScopeTypingGap {
  return gap === "native-child-image-unobserved" || gap === "query-capsules-not-sealed";
}

function validateBrowserBindingTypingInputs(
  context: BindingSessionContext,
  issues: BindingReadIssue[],
  recheckExecutableInputs = false,
): void {
  const session = context.session;
  const project = context.project;
  const origin = context.origin;
  const liveTyping = context.liveTyping;
  const environment = liveTyping?.environment;

  if (!session || !project || !origin || !liveTyping || !environment) {
    pushBindingIssue(issues, {
      code: "LIVE_WITNESS_UNAVAILABLE",
      target: context.target,
      message:
        "Binding-scope input checks require the exact active session and typing-input owner.",
    });

    return;
  }

  const currentResult = session.result;

  if (
    !isCheckingSessionActive(session) ||
    session.project !== project ||
    checkedSourceOrigin(session, currentResult) !== origin ||
    !origin.isActive() ||
    !origin.inputSnapshot.ownsCaptured(currentResult.checkingInputs)
  )
    pushBindingIssue(issues, {
      code: "RESULT_ORIGIN_UNOWNED",
      target: context.target,
      message: "The same-session Project and checking-input owner are no longer current.",
    });

  if (
    origin.inputSnapshot.hasConflicts ||
    origin.inputSnapshot.hasIncompleteObservations ||
    !sameBrowserCheckingInputValues(
      environment.checkingInputs,
      currentResult.checkingInputs,
      environment.projectInputs.root,
    )
  )
    pushBindingIssue(issues, {
      code: "LIVE_WITNESS_INCOMPLETE",
      target: context.target,
      message:
        "The browser binding capture lacks a conflict-free current filesystem-input population.",
    });

  const executable = environment.nativeExecutableIdentity;

  if (
    !executable.initial ||
    !executable.final ||
    executable.gaps.length > 0 ||
    JSON.stringify(executable.initial) !== JSON.stringify(executable.final) ||
    environment.typeScriptVersion !== executable.final.typeScriptVersion
  )
    pushBindingIssue(issues, {
      code: "LIVE_WITNESS_INCOMPLETE",
      target: context.target,
      message:
        "The selected TypeScript SDK and native executable inputs lack matching initial and final identities.",
    });

  if (recheckExecutableInputs) {
    const currentSelection = captureNativeExecutableSelection();

    if (
      !currentSelection.identity ||
      currentSelection.gaps.length > 0 ||
      !executable.final ||
      JSON.stringify(currentSelection.identity) !== JSON.stringify(executable.final)
    )
      pushBindingIssue(issues, {
        code: "LIVE_WITNESS_INCOMPLETE",
        target: context.target,
        message:
          "The selected SDK and executable bytes changed or became unavailable during browser binding queries.",
      });
  }

  if (
    String(project.id) !== environment.projectId ||
    project.configFileName !== environment.configFileName ||
    !sameBrowserStructuredValue(project.compilerOptions, environment.projectCompilerOptions) ||
    !sameBrowserStructuredValue(
      project.program.getCompilerOptions(),
      environment.programCompilerOptions,
    ) ||
    !sameBindingPathInventory(
      [...project.rootFiles],
      environment.rootFiles,
      environment.projectInputs.root,
    )
  )
    pushBindingIssue(issues, {
      code: "BROWSER_GRAPH_INCOMPLETE",
      target: context.target,
      message:
        "The live Project options or root inventory differ from the finalized binding inputs.",
    });

  const resolver = context.resolver;

  if (
    !resolver ||
    resolver !== checkedSessionModuleResolver(session) ||
    !resolver.activeConditions.includes("browser") ||
    !environment.resolutionConditions ||
    !sameStrings(
      [...resolver.activeConditions].sort(),
      [...environment.resolutionConditions].sort(),
    )
  )
    pushBindingIssue(issues, {
      code: "RESOLVER_SNAPSHOT_UNAVAILABLE",
      target: context.target,
      message:
        "The exact session resolver or its browser conditions changed during module binding capture.",
    });

  if (
    environment.host.delegated ||
    environment.host.lateObservation ||
    liveTyping.currentHost.delegated ||
    liveTyping.currentHost.lateObservation
  )
    pushBindingIssue(issues, {
      code: "LIVE_WITNESS_INCOMPLETE",
      target: context.target,
      message: "The same-session host observed delegated filesystem access or a late operation.",
    });
}

function sameBrowserCheckingInputValues(
  expected: TypingInputEnvironment["checkingInputs"],
  actual: readonly CapturedCheckingInput[],
  root: string,
): boolean {
  if (expected.length !== actual.length) return false;

  const actualByPath = new Map<string, CapturedCheckingInput>();

  for (const input of actual) {
    const key = bindingPathKey(input.filename, root);

    if (actualByPath.has(key)) return false;

    actualByPath.set(key, input);
  }

  const expectedPaths = new Set<string>();

  return expected.every((input) => {
    const key = bindingPathKey(input.filename, root);
    const captured = actualByPath.get(key);

    if (
      expectedPaths.has(key) ||
      !captured ||
      !input.digestMatchesSource ||
      bindingDigest(input.source) !== input.digest ||
      captured.source !== input.source ||
      captured.digest !== input.digest
    )
      return false;

    expectedPaths.add(key);

    return true;
  });
}

function sameBrowserStructuredValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== "object" || left === null) return false;
  if (typeof right !== "object" || right === null) return false;

  if (Array.isArray(left) || Array.isArray(right))
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => sameBrowserStructuredValue(value, right[index]))
    );

  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftRecord)
    .filter((key) => leftRecord[key] !== undefined)
    .sort();
  const rightKeys = Object.keys(rightRecord)
    .filter((key) => rightRecord[key] !== undefined)
    .sort();

  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every(
      (key, index) =>
        key === rightKeys[index] && sameBrowserStructuredValue(leftRecord[key], rightRecord[key]),
    )
  );
}

function refreshBindingSessionContext(
  context: BindingSessionContext,
  issues: BindingReadIssue[],
): void {
  if (!context.ready || !context.session) return;

  const current = readLiveTypingInputCapture(context.session);

  if (!current) {
    context.liveTyping = undefined;
    pushBindingIssue(issues, {
      code: "LIVE_WITNESS_UNAVAILABLE",
      target: context.target,
      message:
        "The paired final capture could not retain this session's original typing-input owner.",
    });

    return;
  }

  context.liveTyping = current;
}

function freezeBindingTarget(capture: MutableBindingTargetCapture): TargetBindingCapture {
  return Object.freeze({
    target: capture.target,
    session: capture.session,
    liveTyping: capture.liveTyping,
    roots: Object.freeze([...capture.roots]),
    requests: Object.freeze([...capture.requests]),
    analyses: Object.freeze([...capture.analyses]),
    generatedAliasAnchors: Object.freeze([...capture.generatedAliasAnchors]),
    ...(capture.nativeOwnerAssociation
      ? { nativeOwnerAssociation: capture.nativeOwnerAssociation }
      : {}),
    ...(capture.resolver ? { resolver: capture.resolver } : {}),
  });
}
