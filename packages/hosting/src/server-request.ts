import type {
  HostingRouteLoadProgramV1,
  HostingRouteDataEntryV1,
  HostingServerPagePlan,
  HostingStaticServingPagePlanV1,
  RouteDataRequestV1,
  ServerRequestEntry,
} from "./index.ts";
import { assertCanonicalAssetPath } from "./captured-build.ts";
import { resolveGeneratedAssets } from "./generated-assets.ts";
import {
  matchNotFound,
  matchRoute,
  type Route,
  type RouteManifest,
  type RouteNode,
} from "hesperia/routing";
import type {
  bootstrapFilesystemResume,
  CompiledProjectPolicy,
  ClosedClosureBindingsV1,
  ClosedClosureReferenceV2,
  NativeHttpRequestUseV1,
  NativeModuleRuntimeV1,
  PayloadContentMap,
  ResolvedInvalidationBudgets,
  ResolvedProgressivePolicyV1,
  StrongAuthorityReadPage,
  StaticRouteResumeBindingV1,
  ServerRenderSession,
  ServerRenderSessionLifetime,
} from "hesperia/runtime";
import {
  beginNativeApplicationImport,
  configuredStaticScopeFor,
  drainNativeApplication,
  matchesClosedClosureReference,
  readClosedClosureBindingsV1,
  readClosedClosureReferenceV2,
  staticAuthorityPayloadCodec,
  validateServerRouteLoadValue,
  projectServerError,
  staticAuthorityPolicy,
} from "hesperia/runtime";
import { withScope } from "hesperia/server";
import { sealNativeHostValueV1, type NativeHostSealV1 } from "./fetch-host.ts";
import { snapshotProgressivePolicy } from "./progressive-policy.ts";
import {
  captureStaticRouteSettings,
  type StaticProjectPolicyCapture,
  type StaticRouteSettings,
} from "./static-route-settings.ts";
import { resolveRouteHeaders, type RouteHeaderProgramV1 } from "./route-headers.ts";
import {
  executeMatchedRouteLoadProgram,
  executeMatchedStaticLoadProgram,
  type MatchedRouteLoadOutcomeV1,
  type MatchedRouteLoadProgramV1,
  type MatchedStaticLoadProgramV1,
  type MatchedRouteLoadValueV1,
} from "./route-load-program.ts";
import {
  snapshotStaticSelectionPlansV1,
  snapshotStaticSelectionPlanRosterV1,
  manifestRouteTreeIdentity,
  restoreStaticGenerationRowV1,
  isStaticSelectedRowMismatch,
  type StaticSelectionPagePlanV1,
  type StaticSelectionPlanRosterV1,
  type StaticSelectionRenderTargetV1,
  type StaticSelectionScopeV3,
  type StaticRequestSelectionResultV1,
  type StaticRequestSelectionWithVaryV1,
  selectStaticRequestV1,
  selectStaticRequestWithVaryV1,
} from "./static-selection.ts";
import {
  startBufferedRequestDocument,
  startBufferedRouteDocument,
  startBufferedStaticDocument,
  retainStaticGenerationTerminalResponse,
  startProgressiveRequestDocument,
  startRouteLoadDataRequest,
  startStaticServingRequest,
  type RouteLoadDataRequestOperation,
  type BufferedRouteDocumentOperation,
  type BufferedStaticDocumentOperation,
  type DataBindingForGenerationV1,
  type DataBindingForRequestValueV1,
  type RequestPreflight,
  type StaticServingRequestOperation,
  type StaticServingResponseOperationV1,
} from "./server-render.ts";

type BootstrapPlan = Parameters<typeof bootstrapFilesystemResume>[1]["plan"];
type FilesystemRouteView = "page" | "not-found";
const routeDataMediaType = "application/vnd.hesperia.route-data+json;version=1";

type RequestInputs = NonNullable<
  Parameters<typeof import("hesperia/runtime").renderFilesystemComposition>[1]["request"]
>;
type FilesystemHostingRenderContext = Parameters<ServerRequestEntry["renderRequest"]>[1];
type StaticRouteProducer = (
  routeRequest: RequestInputs,
  context: FilesystemHostingRenderContext,
) => BufferedRouteDocumentOperation;
type RouteLoadProduction = ReturnType<NativeHttpRequestUseV1["beginRouteLoadProduction"]>;
type RenderCallbackResult = Awaited<
  ReturnType<Parameters<typeof startBufferedRequestDocument>[0]["render"]>
>;
interface FilesystemCompositionFailure {
  readonly kind: "failure";
  readonly error: unknown;
}

interface RouteResponseResult {
  readonly kind: "route-response";
  readonly response: Response;
  readonly loadProduction: RouteLoadProduction;
}
type CompositionResult = Exclude<RenderCallbackResult, RouteResponseResult>;
type ActualExecutionContext = ReturnType<NativeModuleRuntimeV1["actualExecutionContextFor"]>;
type StaticGenerationAdmissionRequest = Parameters<
  NativeModuleRuntimeV1["admitStaticGeneration"]
>[2];
type StaticServingOperation = ReturnType<NativeModuleRuntimeV1["serveStaticRequest"]>;
interface NativeRequestImportSessionV1 {
  loadComposition(
    routeId: string,
    view: FilesystemRouteView,
    contextMountPath: string,
  ): { readonly original: Promise<unknown>; assertReady(): void };
}

type RunRequestSessionLifetime = <Result extends { readonly retired: Promise<void> }>(
  moduleCustody: object,
  entry: object,
  originalRequest: Request,
  claimedUse: NativeHttpRequestUseV1,
  operation: (
    lifetime: ServerRenderSessionLifetime,
    requestExecutionContext: object,
    actualExecutionContext: ActualExecutionContext,
    requestImportSession?: NativeRequestImportSessionV1,
  ) => Result,
) => Result;

/** The checked composition loaded only after the current request's binding has been installed. */
export interface FilesystemRequestComposition {
  /**
   * Render one checked route composition inside the selected request session.
   * @param session The request-owned server render session.
   * @param plan The selected immutable filesystem route plan.
   * @param request The exact selected route request.
   * @param signal The original request cancellation signal.
   * @param closureBindings The exact admitted server/resume closure pair.
   * @param routeLoadValues Completed route values with their original references and producer IDs.
   * @param routeFailure Original producer identity and cause when the existing loader program failed.
   * @returns The actual rendered route and its private composition authority.
   */
  renderComposition(
    session: ServerRenderSession,
    plan: BootstrapPlan,
    request: RequestInputs,
    signal: AbortSignal,
    closureBindings: ClosedClosureBindingsV1,
    routeLoadValues: readonly MatchedRouteLoadValueV1[],
    routeFailure?: { readonly producingRouteId: string; readonly cause: unknown },
  ): CompositionResult | PromiseLike<CompositionResult>;
}

/** Static path values use a canonical relative href, never a synthetic Request URL. */
export type FilesystemStaticRouteRequestV1 = RequestInputs & {
  readonly inputs: Readonly<Record<string, unknown>>;
};

export interface FilesystemStaticRoutePlanV1 {
  readonly version: 1;
  readonly routeId: string;
  readonly variantId: string;
  readonly logicalPathname: string;
  readonly path: string;
  readonly resumeAsset: string | null;
}

export interface FilesystemStaticClosureReferencesV1 {
  readonly version: 1;
  readonly buildIdentity: string;
  readonly serverClosure: Omit<ClosedClosureReferenceV2, "resolverGraphDigest">;
  readonly resumeClosure: Omit<ClosedClosureReferenceV2, "resolverGraphDigest">;
}

type FilesystemStaticCompositionRolesV1 = Parameters<
  typeof bootstrapFilesystemResume
>[1]["plan"]["composition"];

export interface FilesystemStaticCompositionPlanV1 {
  readonly version: 1;
  readonly buildIdentity: string;
  readonly renderIdentity: string;
  readonly routeId: string;
  readonly logicalPathname: string;
  readonly composition: FilesystemStaticCompositionRolesV1;
  readonly projection:
    | {
        readonly producer: "ssg";
        readonly activation: "none";
        readonly delivery: "complete";
        readonly hydrationMismatch: "client-remount";
      }
    | {
        readonly producer: "ssg";
        readonly activation: "hydrate";
        readonly delivery: "complete";
        readonly hydrationMismatch: "fatal";
      };
}

type FilesystemStaticPolicyContextV1 = NonNullable<
  Parameters<typeof import("hesperia/runtime").renderFilesystemComposition>[1]["staticFrame"]
>["executionContext"];

export interface FilesystemStaticExecutionPlanV1 extends FilesystemStaticCompositionPlanV1 {
  /** Runtime-minted policy context for this exact static execution. */
  readonly executionContext: FilesystemStaticPolicyContextV1;
  /** Checked route identity used by the static compositor and any resume capture. */
  readonly staticResumeBinding: StaticRouteResumeBindingV1;
}

export interface FilesystemStaticRequestComposition {
  /** Exact checked requestless actions imported with this composition, when captured. */
  readonly staticLoadProgram?: MatchedStaticLoadProgramV1;
  renderComposition(
    session: ServerRenderSession,
    plan: FilesystemStaticExecutionPlanV1,
    inputs: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
    closureBindings: ClosedClosureBindingsV1,
    routeLoadValues: readonly MatchedRouteLoadValueV1[],
  ): CompositionResult | PromiseLike<CompositionResult>;
}

export interface FilesystemStaticBootstrapPlanV1 {
  readonly version: 1;
  readonly buildIdentity: string;
  readonly renderIdentity: string;
  readonly target: { readonly version: 1; readonly runtime: "bun"; readonly profile: "hono" };
  readonly projection:
    | {
        readonly producer: "ssg";
        readonly activation: "none";
        readonly delivery: "complete";
        readonly hydrationMismatch: "client-remount";
      }
    | {
        readonly producer: "ssg";
        readonly activation: "hydrate";
        readonly delivery: "complete";
        readonly hydrationMismatch: "fatal";
      };
  readonly routePlan: FilesystemStaticRoutePlanV1;
  readonly routeRequest: FilesystemStaticRouteRequestV1;
  /** Request-time load program; standalone generation never invokes request actions. */
  readonly routeLoadProgram: MatchedRouteLoadProgramV1;
  /** Checked requestless loader identities in root-to-leaf order; absent only in older captures. */
  readonly staticLoadRouteIds?: readonly string[];
  /** JSON-safe plan consumed by the separately imported live renderer. */
  readonly compositionPlan: Omit<FilesystemStaticCompositionPlanV1, "executionContext">;
  /** JSON-safe references; Hosting supplies and verifies the actual closed pair separately. */
  readonly closureReferences: FilesystemStaticClosureReferencesV1;
}

/** Route coverage for one complete canonical static build population. @internal */
export interface FilesystemStaticBuildRouteV1 {
  readonly routeId: string;
  /** Number of canonical instances, including zero for completed empty enumeration. */
  readonly rowCount: number;
}

/** Complete final population; counts do not replace original callback/source authority. @internal */
export interface FilesystemStaticBuildPopulationV1 {
  readonly version: 1;
  readonly buildIdentity: string;
  readonly renderIdentity: string;
  readonly routes: readonly FilesystemStaticBuildRouteV1[];
  readonly plans: readonly FilesystemStaticBootstrapPlanV1[];
}

/** Exact loaded route namespace or scanner-proved route-file absence. @internal */
export type FilesystemStaticRouteModuleV1 =
  | { readonly routeId: string; readonly kind: "scanner-absent" }
  | { readonly routeId: string; readonly kind: "route"; readonly routeNamespace: object };

/** Actual route-default values retained by this static entry. @internal */
export type FilesystemStaticRouteSettingsSourceV1 =
  | { readonly routeId: string; readonly kind: "scanner-absent" }
  | {
      readonly routeId: string;
      readonly kind: "route";
      readonly routeNamespace: object;
      readonly routeConfiguration: object;
      readonly settings: StaticRouteSettings;
    };

/** One static page's checked literal response headers and their actual manifest layers. */
export interface FilesystemStaticRouteHeaderProgramV1 {
  /** Selected static page route identity. */
  readonly routeId: string;
  /** Root-to-leaf route module IDs represented by the program's literal header layers. */
  readonly layerRouteIds: readonly string[];
  /** Compiler-projected literal response headers, in root-to-leaf order. */
  readonly program: RouteHeaderProgramV1;
}

export interface FilesystemStaticServerEntryInputV1 {
  readonly manifest: RouteManifest;
  readonly bootstrap: FilesystemStaticBootstrapPlanV1;
  /** Actual pair returned by the captured Hosting verifier, kept off the serialized bootstrap. */
  readonly closureBindings: ClosedClosureBindingsV1;
  readonly nativeRuntime: NativeModuleRuntimeV1;
  readonly moduleCustody: object;
  readonly projectPolicy: CompiledProjectPolicy;
  readonly maxBoundaryCount: number;
  readonly loadComposition: (routeId: string) => Promise<FilesystemStaticRequestComposition>;
  readonly routeModules: readonly FilesystemStaticRouteModuleV1[];
  /**
   * Optional exact route-header population. Missing is reserved for older captures produced
   * before static route headers had an output contract.
   */
  readonly routeHeaderPrograms?: readonly FilesystemStaticRouteHeaderProgramV1[];
}

/** Captured route module values owned by the dedicated configured STATIC role. */
export interface FilesystemStaticProviderCompositionV1 {
  /** Row-independent compiled composition metadata; the selected pathname is added after validation. */
  readonly compositionPlan: Omit<FilesystemStaticCompositionPlanV1, "logicalPathname">;
  /** Exact requestless StaticLoad callbacks captured from the matched route ancestry. */
  readonly staticLoadProgram: MatchedStaticLoadProgramV1;
  /** Original compiled renderer imported from the STATIC role's checked closure. */
  readonly renderComposition: FilesystemStaticRequestComposition["renderComposition"];
}

/**
 * Row-independent configured static entry input. Runtime, custody and the closed STATIC-role
 * pair are injected only by the entry's fresh Native bridge after its one-use admission.
 */
export interface FilesystemStaticProviderServerEntryInputV1 {
  readonly buildIdentity: string;
  readonly renderIdentity: string;
  readonly manifest: RouteManifest;
  readonly canonicalMount: string;
  readonly staticSelectionPlans: readonly StaticSelectionPagePlanV1[];
  readonly routeModules: readonly FilesystemStaticRouteModuleV1[];
  readonly closureBindings: ClosedClosureBindingsV1;
  readonly nativeRuntime: NativeModuleRuntimeV1;
  readonly moduleCustody: object;
  readonly projectPolicy: CompiledProjectPolicy;
  readonly maxBoundaryCount: number;
  /** Existing request-independent supplier, present only for its checked STATIC-role export. */
  readonly dataBindingForGeneration?: DataBindingForGenerationV1;
  /** Resolve only a checked route's original STATIC-role imports; never accepts row values. */
  readonly loadComposition: (routeId: string) => Promise<FilesystemStaticProviderCompositionV1>;
}

/** Captured Hosting input without values supplied by the exact Native entry bridge. */
export type FilesystemStaticProviderServerEntryFactoryInputV1 = Omit<
  FilesystemStaticProviderServerEntryInputV1,
  "nativeRuntime" | "moduleCustody" | "closureBindings"
>;

export type FilesystemStaticServerEntryInputFactoryV1 = (
  bootstrap: FilesystemStaticBootstrapPlanV1,
) =>
  | Omit<FilesystemStaticServerEntryInputV1, "nativeRuntime" | "moduleCustody" | "closureBindings">
  | PromiseLike<
      Omit<
        FilesystemStaticServerEntryInputV1,
        "nativeRuntime" | "moduleCustody" | "closureBindings"
      >
    >;

/** Finite static input admitted by the same Native bridge as the legacy singleton. @internal */
export interface FilesystemStaticBuildServerEntryInputV1 extends Omit<
  FilesystemStaticServerEntryInputV1,
  "bootstrap"
> {
  readonly population: FilesystemStaticBuildPopulationV1;
}

/** Fixed generated factory for a complete zero-to-many plan population. @internal */
export type FilesystemStaticBuildServerEntryInputFactoryV1 = (
  population: FilesystemStaticBuildPopulationV1,
) =>
  | Omit<
      FilesystemStaticBuildServerEntryInputV1,
      "nativeRuntime" | "moduleCustody" | "closureBindings"
    >
  | PromiseLike<
      Omit<
        FilesystemStaticBuildServerEntryInputV1,
        "nativeRuntime" | "moduleCustody" | "closureBindings"
      >
    >;

export interface FilesystemStaticServerEntryV1 {
  readonly buildIdentity: string;
}

/** Row-independent configured entry created under its own actual STATIC-role Native bridge. */
export interface FilesystemStaticProviderServerEntryV1 {
  readonly buildIdentity: string;
  readonly renderIdentity: string;
}

export type FilesystemStaticEntryV1 =
  | FilesystemStaticServerEntryV1
  | FilesystemStaticProviderServerEntryV1;

/** The static entry companion keeps the existing five-field native owner contract. */
export interface FilesystemStaticServerEntryOwnerV1 {
  readonly version: 1;
  readonly entry: FilesystemStaticServerEntryV1;
  readonly buildIdentity: string;
  beginClose(): void;
  drain(): Promise<void>;
}

interface FilesystemStaticAnyEntryOwnerV1 {
  readonly version: 1;
  readonly entry: FilesystemStaticEntryV1;
  readonly buildIdentity: string;
  beginClose(): void;
  drain(): Promise<void>;
}

/** The same retirement contract narrowed to a configured STATIC-role entry. */
export interface FilesystemStaticProviderServerEntryOwnerV1 extends Omit<
  FilesystemStaticAnyEntryOwnerV1,
  "entry"
> {
  readonly entry: FilesystemStaticProviderServerEntryV1;
}

/**
 * Complete captured inputs used to create one filesystem server entry.
 * @internal The fixed Tooling constructor supplies custody and the session runner only after
 * consuming the native entry capability.
 */
export interface FilesystemServerEntryInput {
  /** Identity shared by the captured plan and generated entry. */
  readonly buildIdentity: string;
  /** Captured route manifest selected for this entry. */
  readonly manifest: RouteManifest;
  /** Complete checked bootstrap plans, one for each captured page or not-found view. */
  readonly plans: readonly BootstrapPlan[];
  /** Actual route-data dispatcher metadata for requests without a selected SSR page plan. */
  readonly routeData?: HostingRouteDataEntryV1;
  /** Exact authenticated server/resume closure pair injected by the fixed native entry bridge. */
  readonly closureBindings: ClosedClosureBindingsV1;
  /** Exact finite boundary limit resolved from the selected native target policy. */
  readonly maxBoundaryCount: number;
  /** Same native module parent that consumed this entry's construction capability. */
  readonly nativeRuntime: NativeModuleRuntimeV1;
  /** Opaque physical custody bound to this entry by its fixed native module constructor. */
  readonly moduleCustody: object;
  /** Run under exact custody/use; its callback also receives the opaque request context for Host binding. */
  readonly runRequestSessionLifetime: RunRequestSessionLifetime;
  /**
   * Complete root-to-leaf literal response-header programs, one for each captured route view.
   * An empty program is valid only when the checked route chain proves that no module declares headers.
   */
  readonly routeHeaderPrograms: readonly {
    readonly routeId: string;
    readonly view?: FilesystemRouteView;
    readonly program: RouteHeaderProgramV1;
  }[];
  /**
   * Optional private route-load programs. Omit unknown or unqualified programs. Tooling may supply an
   * empty program only after final native analysis proves that the manifest chain has no route files
   * or every declaring file is absent. Program presence does not prove source-closure eligibility.
   */
  readonly routeLoadPrograms?: readonly {
    readonly routeId: string;
    readonly view?: FilesystemRouteView;
    readonly program: MatchedRouteLoadProgramV1;
  }[];
  /** Checked page inputs required by the actual request-time static selector. */
  readonly staticSelectionPlans?: readonly StaticSelectionPagePlanV1[];
  /** Render identity paired with the STATIC-role roster used by request-time selection. */
  readonly staticSelectionRenderIdentity?: string;
  /** Request-entry startup imports for the checked static policy route roster. @internal */
  readonly staticPolicyRouteModules?: readonly FilesystemStaticRouteModuleV1[];
  /** Compiled project policy installed before authored rendering. */
  readonly projectPolicy: CompiledProjectPolicy;
  /** Load the selected route view and preserve its original import Promise for close tracking. */
  readonly loadComposition?: (
    routeId: string,
    view?: FilesystemRouteView,
  ) => Promise<FilesystemRequestComposition>;

  /** @internal Fixed generated producer; returns its actual child operation unchanged. */
  readonly configuredRequestPreflight?: (
    entry: ServerRequestEntry,
    context: ActualExecutionContext,
  ) => ReturnType<RequestPreflight>;
  /** Resolve request-bound data before the route composition starts. */
  readonly dataBindingForRequest?: (
    request: Request,
  ) => DataBindingForRequestValueV1 | PromiseLike<DataBindingForRequestValueV1>;
}

/** Exact entry retirement hooks registered alongside a filesystem server entry. */
export interface FilesystemServerEntryOwnerV1 {
  /** Owner contract version. */
  readonly version: 1;
  /** The exact entry created and tracked by this owner. */
  readonly entry: ServerRequestEntry;
  /** Build identity shared by the entry and its captured plans. */
  readonly buildIdentity: string;
  /** Stop admitting new requests and begin entry cleanup. */
  beginClose(): void;
  /** Join admitted request retirement and the parent-owned application-import drain. */
  drain(): Promise<void>;
}

type RequestWorkOutcome =
  | { readonly kind: "fulfilled" }
  | { readonly kind: "rejected"; readonly reason: unknown };

const staticRouteProducers = new WeakMap<ServerRequestEntry, StaticRouteProducer>();
const staticServerEntryRecords = new WeakMap<
  FilesystemStaticEntryV1,
  FilesystemStaticServerEntryRecord
>();
const staticServerEntryOwners = new WeakMap<
  FilesystemStaticEntryV1,
  FilesystemStaticAnyEntryOwnerV1
>();

interface FilesystemStaticServerEntryRecordBase {
  readonly entry: FilesystemStaticEntryV1;
  readonly owner: FilesystemStaticAnyEntryOwnerV1;
  readonly activeOperations: Set<Promise<void>>;
  readonly drainPromise: Promise<void>;
  readonly resolveDrain: () => void;
  closed: boolean;
  drainSettled: boolean;
}

interface FilesystemStaticBuildServerEntryRecord extends FilesystemStaticServerEntryRecordBase {
  readonly kind: "build";
  readonly entry: FilesystemStaticServerEntryV1;
  readonly owner: FilesystemStaticServerEntryOwnerV1;
  readonly input: FilesystemStaticBuildServerEntryInputV1;
  readonly routeSettings: readonly FilesystemStaticRouteSettingsSourceV1[];
  readonly routeHeaders: ReadonlyMap<string, Headers>;
  readonly plansByVariant: ReadonlyMap<string, FilesystemStaticBootstrapPlanV1>;
  readonly startedVariants: Set<string>;
}

interface FilesystemStaticProviderServerEntryRecord extends FilesystemStaticServerEntryRecordBase {
  readonly kind: "provider";
  readonly entry: FilesystemStaticProviderServerEntryV1;
  readonly owner: FilesystemStaticProviderServerEntryOwnerV1;
  readonly input: Omit<
    FilesystemStaticProviderServerEntryInputV1,
    "staticSelectionPlans" | "routeModules"
  > & {
    readonly staticSelectionRoster: StaticSelectionPlanRosterV1;
  };
  readonly routeSettings: readonly FilesystemStaticRouteSettingsSourceV1[];
}

type FilesystemStaticServerEntryRecord =
  | FilesystemStaticBuildServerEntryRecord
  | FilesystemStaticProviderServerEntryRecord;

interface FilesystemEntryRequestRecord {
  readonly acquisition: number;
  routeLoadOutcome?: MatchedRouteLoadOutcomeV1;
  routeLoadProduction?: RouteLoadProduction;
  operation?: {
    readonly result: Promise<unknown>;
    readonly retired: Promise<void>;
  };
  result?: RequestWorkOutcome;
  retirement?: RequestWorkOutcome;
  unacknowledgedCause?: { readonly phase: "construction" | "tracking"; readonly reason: unknown };
  state: "admitted" | "constructing" | "tracking" | "tracked" | "unacknowledged" | "completed";
}

const filesystemServerEntryOwners = new WeakMap<ServerRequestEntry, FilesystemServerEntryOwnerV1>();
const filesystemRequestPolicyCaptures = new WeakMap<
  ServerRequestEntry,
  {
    readonly owner: FilesystemServerEntryOwnerV1;
    readonly nativeRuntime: NativeModuleRuntimeV1;
    readonly moduleCustody: object;
    readonly manifest: RouteManifest;
    readonly plans: readonly StaticSelectionPagePlanV1[];
    readonly renderIdentity: string;
    readonly routeSettings: readonly FilesystemStaticRouteSettingsSourceV1[];
  }
>();
const filesystemCheckedVisitorRows = new WeakMap<
  StaticGenerationAdmissionRequest,
  {
    readonly entry: ServerRequestEntry;
    readonly runtime: NativeModuleRuntimeV1;
    readonly context: ActualExecutionContext;
    readonly owner: Parameters<NativeModuleRuntimeV1["serveStaticRequest"]>[1];
    readonly request: Request;
    readonly policyCapture: NonNullable<
      ReturnType<(typeof filesystemRequestPolicyCaptures)["get"]>
    >;
    readonly bytes: Uint8Array;
    readonly assertCurrent: () => void;
  }
>();

/** @internal Check the row produced by this entry's actual visitor selection. */
export function isCurrentFilesystemCheckedVisitorRow(
  entry: object,
  runtime: NativeModuleRuntimeV1,
  context: ActualExecutionContext,
  owner: Parameters<NativeModuleRuntimeV1["serveStaticRequest"]>[1],
  row: StaticGenerationAdmissionRequest,
): boolean {
  const checked = filesystemCheckedVisitorRows.get(row);

  if (
    !checked ||
    checked.entry !== entry ||
    checked.runtime !== runtime ||
    checked.context !== context ||
    checked.owner !== owner ||
    checked.request.signal.aborted ||
    filesystemRequestPolicyCaptures.get(checked.entry) !== checked.policyCapture ||
    runtime.ownerForEntry(checked.entry) !== checked.policyCapture.owner
  )
    return false;

  checked.assertCurrent();
  runtime.assertCurrentRequestStaticCacheAssociation(context, owner);
  if (runtime.actualExecutionContextFor(context.execution) !== context) return false;
  const snapshot = staticAuthorityPayloadCodec.readStaticGenerationAdmissionRequestV1(row);

  if (!snapshot) return false;
  const bytes = staticAuthorityPayloadCodec.canonicalBytes(snapshot);

  return (
    bytes.length === checked.bytes.length &&
    bytes.every((value, index) => value === checked.bytes[index])
  );
}

/** @internal Return the owner paired with an entry created by this module. */
export function filesystemServerEntryOwner(
  entry: ServerRequestEntry,
): FilesystemServerEntryOwnerV1 {
  const owner = filesystemServerEntryOwners.get(entry);

  if (!owner) throw new TypeError("The server entry has no producer-owned retirement record");

  return owner;
}

function observeRequestWork(work: Promise<unknown>): Promise<RequestWorkOutcome> {
  return work.then(
    (): RequestWorkOutcome => Object.freeze({ kind: "fulfilled" }),
    (reason: unknown): RequestWorkOutcome => Object.freeze({ kind: "rejected", reason }),
  );
}

type StaticResponseResultOutcome =
  | { readonly kind: "fulfilled"; readonly value: Response }
  | { readonly kind: "rejected"; readonly reason: unknown };

function observeStaticResponseResult(
  work: Promise<Response>,
): Promise<StaticResponseResultOutcome> {
  return work.then(
    (value) => Object.freeze({ kind: "fulfilled" as const, value }),
    (reason: unknown) => Object.freeze({ kind: "rejected" as const, reason }),
  );
}

function throwStaticServingOperationFailures(failures: readonly unknown[]): void {
  if (failures.length === 1) throw failures[0];

  if (failures.length > 1)
    throw new AggregateError(failures, "Static response and provider retirement failed");
}

function joinRouteLoadProductionRetirement<Operation extends { readonly retired: Promise<void> }>(
  operation: Operation,
  record: FilesystemEntryRequestRecord,
): Operation {
  const originalRetirement = observeRequestWork(operation.retired);
  const retired = originalRetirement.then(async (operationOutcome) => {
    const producer = record.routeLoadProduction;
    const producerRetirement = producer ? await observeRequestWork(producer.retired) : undefined;
    const failures: unknown[] = [];

    if (operationOutcome.kind === "rejected") failures.push(operationOutcome.reason);

    if (producerRetirement?.kind === "rejected") failures.push(producerRetirement.reason);

    if (failures.length === 1) throw failures[0];

    if (failures.length > 1)
      throw new AggregateError(failures, "Request and route-load producer retirement failed");
  });

  return Object.freeze({ ...operation, retired }) as Operation;
}

/**
 * @internal Bind the generated guard-free SSR dispatcher to its checked compositions.
 * @param input One captured manifest, complete hydrated plans and deferred actual compiled modules.
 * @returns The existing host entry; each claimed request creates one fresh response session.
 * Request declarations and boundaries unsupported by this first compositor must be refused by
 * normal build admission. Supplier/render settlement is not a native module-lifetime receipt.
 */
export function createFilesystemServerEntry(
  input: FilesystemServerEntryInput,
  hostSeal?: NativeHostSealV1,
): ServerRequestEntry {
  const closureBindingsDescriptor = Object.getOwnPropertyDescriptor(input, "closureBindings");
  const closureBindings =
    closureBindingsDescriptor && "value" in closureBindingsDescriptor
      ? readClosedClosureBindingsV1(closureBindingsDescriptor.value)
      : undefined;

  if (!closureBindings || closureBindings.buildIdentity !== input.buildIdentity)
    throw new TypeError("The generated server entry requires its admitted native closure pair");

  if (!Number.isSafeInteger(input.maxBoundaryCount) || input.maxBoundaryCount <= 0)
    throw new TypeError(
      "The generated server entry requires a positive safe-integer boundary limit",
    );

  if (
    input.routeData &&
    (!input.routeData.renderIdentity ||
      !input.routeData.serverEntry.path ||
      input.routeData.serverEntry.exportName !== "default")
  )
    throw new TypeError("The generated route-data entry descriptor is invalid");

  const nativeRuntime = input.nativeRuntime;

  if (nativeRuntime.buildIdentity !== input.buildIdentity)
    throw new TypeError("The generated server entry has a different native module parent");

  const moduleCustody = input.moduleCustody;
  const runRequestSessionLifetime = input.runRequestSessionLifetime;
  const configuredRequestPreflight = input.configuredRequestPreflight;
  const staticSelectionPlansDescriptor = Object.getOwnPropertyDescriptor(
    input,
    "staticSelectionPlans",
  );
  let staticSelectionPlans: readonly StaticSelectionPagePlanV1[] | undefined;
  const staticSelectionRenderIdentityDescriptor = Object.getOwnPropertyDescriptor(
    input,
    "staticSelectionRenderIdentity",
  );
  let staticSelectionRenderIdentity: string | undefined;

  if (staticSelectionPlansDescriptor) {
    if (
      !("value" in staticSelectionPlansDescriptor) ||
      staticSelectionPlansDescriptor.value === undefined
    )
      throw new TypeError("The generated static selection roster must be present as own data");

    if (
      !staticSelectionRenderIdentityDescriptor ||
      !("value" in staticSelectionRenderIdentityDescriptor) ||
      typeof staticSelectionRenderIdentityDescriptor.value !== "string" ||
      staticSelectionRenderIdentityDescriptor.value.length === 0
    )
      throw new TypeError(
        "The generated static selection roster requires its paired render identity",
      );

    staticSelectionPlans = snapshotStaticSelectionPlansV1(
      input.manifest,
      staticSelectionPlansDescriptor.value as readonly StaticSelectionPagePlanV1[],
    );

    if (staticSelectionPlans.some((plan) => plan.buildIdentity !== input.buildIdentity))
      throw new TypeError("The generated static selection roster belongs to a different build");

    staticSelectionRenderIdentity = staticSelectionRenderIdentityDescriptor.value;
  } else if (staticSelectionRenderIdentityDescriptor) {
    throw new TypeError("A static selection render identity has no corresponding page roster");
  }

  const staticPolicyRouteModulesDescriptor = Object.getOwnPropertyDescriptor(
    input,
    "staticPolicyRouteModules",
  );
  let staticPolicyRouteSettings: readonly FilesystemStaticRouteSettingsSourceV1[] | undefined;

  if (staticPolicyRouteModulesDescriptor) {
    if (
      !("value" in staticPolicyRouteModulesDescriptor) ||
      !staticSelectionPlans ||
      !staticSelectionRenderIdentity
    )
      throw new TypeError("Request static policy requires its checked selection roster");

    staticPolicyRouteSettings = captureFilesystemStaticRouteSettings(
      input.manifest,
      staticSelectionPlans,
      staticPolicyRouteModulesDescriptor.value as readonly FilesystemStaticRouteModuleV1[],
    );
  }

  const routeViews = expectedFilesystemRouteViews(input.manifest);
  const staticPageViews = new Set<string>();

  for (const selection of staticSelectionPlans ?? []) {
    const identity = filesystemRouteIdentity("page", selection.routeId);

    if (!routeViews.has(identity) || staticPageViews.has(identity))
      throw new TypeError("The static selection roster repeats or invents a route view");

    staticPageViews.add(identity);
  }

  const requestViews = new Set(
    [...routeViews].filter((identity) => !staticPageViews.has(identity)),
  );
  const plans = new Map<string, BootstrapPlan>();

  for (const plan of input.plans) {
    if (
      !plan ||
      typeof plan !== "object" ||
      !plan.routePlan ||
      typeof plan.routePlan.routeId !== "string" ||
      plan.routePlan.routeId.length === 0
    )
      throw new TypeError("The generated server entry has an invalid route plan");

    const identity = filesystemRouteIdentity(
      readFilesystemRouteView(plan, "generated route plan"),
      plan.routePlan.routeId,
    );

    if (plans.has(identity))
      throw new TypeError("The generated server entry has duplicate route-view plans");

    plans.set(identity, plan);
  }

  const headerPrograms = new Map<string, RouteHeaderProgramV1>();

  for (const route of input.routeHeaderPrograms) {
    if (!route || typeof route.routeId !== "string" || route.routeId.length === 0)
      throw new TypeError("The generated server entry has an invalid route-header identity");

    const identity = filesystemRouteIdentity(
      readFilesystemRouteView(route, "route-header program"),
      route.routeId,
    );

    if (headerPrograms.has(identity))
      throw new TypeError("The generated server entry has duplicate route-header programs");

    headerPrograms.set(identity, route.program);
  }

  const routeLoadProgramsComplete = input.routeLoadPrograms !== undefined;
  const routeLoadPrograms = new Map<string, MatchedRouteLoadProgramV1>();

  for (const route of input.routeLoadPrograms ?? []) {
    if (!route || typeof route.routeId !== "string" || route.routeId.length === 0)
      throw new TypeError("The generated server entry has an invalid route-load identity");

    const identity = filesystemRouteIdentity(
      readFilesystemRouteView(route, "route-load program"),
      route.routeId,
    );

    if (routeLoadPrograms.has(identity))
      throw new TypeError("The generated server entry has duplicate route-load programs");

    routeLoadPrograms.set(identity, route.program);
  }

  const routeHeaders = new Map<string, Headers>();

  if (
    !input.buildIdentity ||
    plans.size !== input.plans.length ||
    (!input.routeData && plans.size !== requestViews.size) ||
    [...plans.keys()].some((identity) => !requestViews.has(identity))
  )
    throw new TypeError("The generated server entry has incomplete or duplicate route-view plans");

  if (plans.size > 0 && typeof input.loadComposition !== "function")
    throw new TypeError("The generated server entry has no captured page composition loader");

  if (
    input.routeData &&
    (input.routeData.renderIdentity.length === 0 ||
      !routeLoadProgramsComplete ||
      routeLoadPrograms.size !== requestViews.size ||
      [...requestViews].some((identity) => !routeLoadPrograms.has(identity)))
  )
    throw new TypeError("A route-data entry requires its complete checked loader population");

  if (routeLoadPrograms.size !== (input.routeLoadPrograms?.length ?? 0))
    throw new TypeError("The generated server entry has duplicate route-load programs");

  for (const [identity, program] of routeLoadPrograms) {
    if (!requestViews.has(identity))
      throw new TypeError(
        "The generated server entry has a route-load program for an unknown route view",
      );

    assertRouteLoadProgram(program);
  }

  if (
    headerPrograms.size !== input.routeHeaderPrograms.length ||
    headerPrograms.size !== requestViews.size ||
    [...requestViews].some((identity) => !headerPrograms.has(identity))
  )
    throw new TypeError(
      "The generated server entry has incomplete or duplicate route-header programs",
    );

  for (const identity of requestViews) {
    const plan = plans.get(identity);
    const program = headerPrograms.get(identity);

    if (!program)
      throw new TypeError("The generated server entry has a missing route-header program");

    if (plan) {
      if (
        plan.version !== 3 ||
        plan.buildIdentity !== input.buildIdentity ||
        plan.routePlan.buildIdentity !== input.buildIdentity ||
        (input.routeData && plan.renderIdentity !== input.routeData.renderIdentity)
      )
        throw new TypeError("The generated server entry has a mismatched build or route identity");

      const serverReferenceDescriptor = Object.getOwnPropertyDescriptor(plan, "serverClosure");
      const resumeReferenceDescriptor = Object.getOwnPropertyDescriptor(plan, "resumeClosure");
      const serverReference =
        serverReferenceDescriptor && "value" in serverReferenceDescriptor
          ? readClosedClosureReferenceV2(serverReferenceDescriptor.value)
          : undefined;
      const resumeReference =
        resumeReferenceDescriptor && "value" in resumeReferenceDescriptor
          ? readClosedClosureReferenceV2(resumeReferenceDescriptor.value)
          : undefined;

      if (
        !serverReference ||
        !resumeReference ||
        !matchesClosedClosureReference(closureBindings.serverClosure, serverReference) ||
        !matchesClosedClosureReference(closureBindings.resumeClosure, resumeReference)
      )
        throw new TypeError(
          "The generated server entry has a different route-plan closure reference",
        );
    } else if (!input.routeData)
      throw new TypeError("The generated server entry has no route plan for this view");

    routeHeaders.set(identity, resolveRouteHeaders(program));
  }

  const activeRequests = new Set<FilesystemEntryRequestRecord>();
  const failedRequests: FilesystemEntryRequestRecord[] = [];
  let nextAcquisition = 0;
  let closed = false;
  let drainSettled = false;
  let resolveDrain!: () => void;
  let rejectDrain!: (reason: unknown) => void;
  const drainPromise = new Promise<void>((resolve, reject) => {
    resolveDrain = resolve;
    rejectDrain = reject;
  });

  void drainPromise.catch(() => undefined);

  const finishRequest = (record: FilesystemEntryRequestRecord): void => {
    if (record.state !== "tracked" || !record.result || !record.retirement) return;

    activeRequests.delete(record);

    if (record.retirement.kind === "rejected") failedRequests.push(record);

    record.state = "completed";

    finishDrain();
  };

  const finishWithoutOperation = (
    record: FilesystemEntryRequestRecord,
    result: RequestWorkOutcome,
  ): void => {
    if (record.state !== "admitted") return;

    record.result = result;
    record.retirement = Object.freeze({ kind: "fulfilled" });
    record.state = "tracked";

    finishRequest(record);
  };

  const finishDrain = (): void => {
    if (!closed || activeRequests.size !== 0 || drainSettled) return;

    drainSettled = true;
    const failures = [...failedRequests]
      .sort((left, right) => left.acquisition - right.acquisition)
      .map(
        (record) =>
          (record.retirement as Extract<RequestWorkOutcome, { readonly kind: "rejected" }>).reason,
      );

    if (failures.length === 1) {
      rejectDrain(failures[0]);

      return;
    }

    if (failures.length > 1) {
      rejectDrain(
        new AggregateError(failures, "Filesystem server entry request retirement failed"),
      );

      return;
    }

    resolveDrain();
  };

  const trackRequestOperation = (
    operation: { readonly result: Promise<unknown>; readonly retired: Promise<void> },
    record: FilesystemEntryRequestRecord,
  ): void => {
    record.operation = operation;
    record.state = "tracking";

    try {
      const result = observeRequestWork(operation.result);
      const retired = observeRequestWork(operation.retired);

      void result.then((outcome) => {
        record.result = outcome;

        finishRequest(record);
      });
      void retired.then((outcome) => {
        record.retirement = outcome;

        finishRequest(record);
      });
      record.state = "tracked";
    } catch (error) {
      record.state = "unacknowledged";
      record.unacknowledgedCause = { phase: "tracking", reason: error };

      throw error;
    }
  };

  const beginClose = (): void => {
    if (closed) return;

    closed = true;
    filesystemRequestPolicyCaptures.delete(entry);
    finishDrain();
  };

  const entry = sealNativeHostValueV1<ServerRequestEntry>(
    {
      buildIdentity: input.buildIdentity,
      async renderRequest(
        request: Request,
        context: Parameters<ServerRequestEntry["renderRequest"]>[1],
      ): ReturnType<ServerRequestEntry["renderRequest"]> {
        if (closed) throw new TypeError("The generated server entry is closing");

        const record: FilesystemEntryRequestRecord = {
          acquisition: nextAcquisition++,
          state: "admitted",
        };

        activeRequests.add(record);

        try {
          request.signal.throwIfAborted();

          if (context.serverPages.length !== plans.size)
            throw new TypeError("The host selected a different server route population");

          assertRouteDataCapabilityMatchesEntry(
            context.routeDataCapability,
            input.routeData,
            context.buildIdentity,
            input.buildIdentity,
          );

          const seen = new Set<string>();
          const selectedPages = new Map<string, HostingServerPagePlan>();
          const selectedPolicies = new Map<string, ResolvedProgressivePolicyV1>();

          for (const page of context.serverPages) {
            const identity = filesystemRouteIdentity(
              readFilesystemRouteView(page, "captured server page plan"),
              page.routeId,
            );
            const plan = plans.get(identity);

            if (
              !plan ||
              seen.has(identity) ||
              page.buildIdentity !== input.buildIdentity ||
              page.version !== plan.routePlan.version ||
              page.format !== plan.routePlan.format ||
              page.projection.producer !== plan.projection.producer ||
              page.projection.activation !== plan.projection.activation ||
              page.projection.delivery !== plan.projection.delivery ||
              page.projection.hydrationMismatch !== plan.mismatchAction ||
              page.resumeAsset !== plan.routePlan.resumeAsset
            )
              throw new TypeError("The host selected a different captured server plan");

            if (page.projection.delivery === "progressive") {
              if (
                page.version !== 2 ||
                plan.routePlan.version !== 2 ||
                plan.routePlan.projection.delivery !== "progressive"
              )
                throw new TypeError(
                  "The selected progressive page has no versioned progressive route plan",
                );

              const pagePolicy = snapshotProgressivePolicy(page.progressivePolicy);
              const routePolicy = snapshotProgressivePolicy(plan.routePlan.progressivePolicy);

              if (
                !sameProgressivePolicy(pagePolicy, routePolicy) ||
                pagePolicy.maxBoundaryCount !== input.maxBoundaryCount
              )
                throw new TypeError(
                  "The selected progressive page differs from its captured route policy",
                );

              selectedPolicies.set(identity, pagePolicy);
            } else if (
              page.version !== 1 ||
              plan.routePlan.version !== 1 ||
              plan.routePlan.projection.delivery !== "complete"
            )
              throw new TypeError("The selected complete page has a different route-plan version");

            selectedPages.set(identity, page);
            seen.add(identity);
          }

          if (seen.size !== plans.size || [...plans.keys()].some((identity) => !seen.has(identity)))
            throw new TypeError("The host selected a different server page-plan population");

          if (context.routeLoadPrograms !== undefined)
            assertRouteLoadProgramsMatchHostCapability(
              context.routeLoadPrograms,
              requestViews,
              routeLoadPrograms,
            );

          if (context.routeDataRequest !== undefined)
            assertRouteDataRequestContext(
              context.routeDataRequest,
              request,
              context.routeDataCapability,
              context.routeLoadPrograms,
            );

          const url = new URL(request.url);
          const prefix = context.mountPath === "/" ? "" : context.mountPath;

          if (prefix && url.pathname !== prefix && !url.pathname.startsWith(`${prefix}/`)) {
            finishWithoutOperation(record, Object.freeze({ kind: "fulfilled" }));

            return undefined;
          }

          const routeURL = new URL(url);

          routeURL.pathname = url.pathname.slice(prefix.length) || "/";

          const pageMatch = matchRoute(input.manifest, routeURL);
          const match = pageMatch ?? matchNotFound(input.manifest, routeURL);

          if (!match) {
            finishWithoutOperation(record, Object.freeze({ kind: "fulfilled" }));

            return undefined;
          }

          const view: FilesystemRouteView = pageMatch ? "page" : "not-found";
          const staticServingPlan =
            view === "page"
              ? context.staticServingPages?.find((candidate) => candidate.routeId === match.leaf.id)
              : undefined;

          if (
            context.routeDataRequest === undefined &&
            view === "page" &&
            !staticServingPlan &&
            staticSelectionPlans?.some((candidate) => candidate.routeId === match.leaf.id)
          )
            throw new TypeError("The selected static page has no captured Host serving plan");

          if (staticServingPlan && context.routeDataRequest === undefined) {
            if (!staticSelectionPlans || !staticSelectionRenderIdentity)
              throw new TypeError(
                "The selected static page has no checked STATIC-role selection roster",
              );

            const staticSelectionPlan = staticSelectionPlans.find(
              (candidate) => candidate.routeId === match.leaf.id,
            );

            if (!staticSelectionPlan)
              throw new TypeError(
                "The selected static page is absent from its checked STATIC-role roster",
              );

            if (staticPolicyRouteSettings) {
              const policyCapture = filesystemRequestPolicyCaptures.get(entry);

              if (
                !policyCapture ||
                policyCapture.owner !== owner ||
                policyCapture.nativeRuntime !== nativeRuntime ||
                policyCapture.moduleCustody !== moduleCustody ||
                nativeRuntime.ownerForEntry(entry) !== owner ||
                policyCapture.plans !== staticSelectionPlans ||
                policyCapture.renderIdentity !== staticSelectionRenderIdentity ||
                !policyCapture.routeSettings.some(
                  (route) => route.routeId === staticSelectionPlan.routeId,
                )
              )
                throw new TypeError("The selected static page lost its request policy capture");
            }

            assertStaticSelectionPageMatchesHostPlan(
              staticSelectionPlan,
              staticServingPlan,
              staticSelectionRenderIdentity,
              input.buildIdentity,
            );

            const staticRequestMethod = request.method;

            if (staticRequestMethod !== "GET" && staticRequestMethod !== "HEAD")
              throw new TypeError("Static serving accepts only the actual GET or HEAD request");

            record.state = "constructing";
            let staticOperation: StaticServingRequestOperation;

            try {
              const nativeRequestUse = nativeRuntime.claimHttpRequestUse(entry, request);

              staticOperation = runRequestSessionLifetime(
                moduleCustody,
                entry,
                request,
                nativeRequestUse,
                (lifetime, requestExecutionContext, actualExecutionContext) => {
                  const createOperation = () => {
                    try {
                      const arrival = nativeRuntime.issueVisitorSelectedArrival(
                        actualExecutionContext,
                        request,
                      );

                      return startStaticServingRequest({
                        lifetime,
                        identity: crypto.randomUUID(),
                        request,
                        requestExecutionContext,
                        actualExecutionContext,
                        nativeRuntime,
                        nativeRequestUse,
                        projectPolicy: input.projectPolicy,
                        maxBoundaryCount: input.maxBoundaryCount,
                        dataBindingForRequest: input.dataBindingForRequest,
                        serve: (session, assertCurrent) =>
                          createStaticServingResponseOperation(async () => {
                            const scope = configuredStaticSelectionScope(actualExecutionContext);
                            const selection = await selectStaticRequestV1({
                              request,
                              manifest: input.manifest,
                              canonicalMount: context.mountPath,
                              plans: staticSelectionPlans,
                              scope,
                            });

                            assertCurrent();
                            assertStaticSelectionPageMatchesHostPlan(
                              staticSelectionPlan,
                              staticServingPlan,
                              staticSelectionRenderIdentity,
                              input.buildIdentity,
                            );

                            const selectedRow = staticGenerationAdmissionRequest(
                              selection,
                              staticServingPlan,
                              staticSelectionRenderIdentity,
                              routeURL.pathname,
                            );
                            const policyCapture = filesystemRequestPolicyCaptures.get(entry);

                            if (policyCapture)
                              filesystemCheckedVisitorRows.set(selectedRow, {
                                entry,
                                runtime: nativeRuntime,
                                context: actualExecutionContext,
                                owner: session.owner,
                                request,
                                policyCapture,
                                bytes: staticAuthorityPayloadCodec.canonicalBytes(selectedRow),
                                assertCurrent,
                              });

                            const serving = nativeRuntime.serveStaticRequest(
                              actualExecutionContext,
                              session.owner,
                              staticRequestMethod,
                              selectedRow,
                              arrival,
                            );

                            void serving.retired.then(
                              () => filesystemCheckedVisitorRows.delete(selectedRow),
                              () => filesystemCheckedVisitorRows.delete(selectedRow),
                            );
                            return serving;
                          }, assertCurrent),
                      });
                    } catch (error) {
                      nativeRequestUse.failDispatch(error);

                      throw error;
                    }
                  };

                  return actualExecutionContext.binding === undefined
                    ? createOperation()
                    : withScope(actualExecutionContext.execution, createOperation);
                },
              );
            } catch (error) {
              record.state = "unacknowledged";
              record.unacknowledgedCause = { phase: "construction", reason: error };

              throw error;
            }

            trackRequestOperation(staticOperation, record);
            const staticResult = await staticOperation.result;

            return Object.freeze({
              kind: "static-response" as const,
              routeId: match.leaf.id,
              view: "page" as const,
              response: staticResult.response,
            });
          }

          const identity = filesystemRouteIdentity(view, match.leaf.id);
          const routeLoadProgram = routeLoadPrograms.get(identity);

          assertRouteLoadProgram(routeLoadProgram);

          const routeHeaderTemplate = routeHeaders.get(identity);

          if (!routeHeaderTemplate)
            throw new TypeError("The selected server route has no captured route-header program");

          const headers = new Headers(routeHeaderTemplate);
          const plan = plans.get(identity);
          const page = selectedPages.get(identity);
          const routeLoadCapability = context.routeLoadPrograms?.find(
            (item) => item.view === view && item.routeId === match.leaf.id,
          );

          if (routeLoadCapability?.actionRouteIds.length) addAcceptToVary(headers);

          if (context.routeDataRequest !== undefined) {
            if (!routeLoadCapability || routeLoadCapability.actionRouteIds.length === 0) {
              finishWithoutOperation(record, Object.freeze({ kind: "fulfilled" }));

              return undefined;
            }

            if (!routeLoadProgram || routeLoadProgram.actions.length === 0)
              throw new TypeError(
                "The selected route-data capability has no actual loader program",
              );

            if (!input.routeData || !context.routeDataCapability)
              throw new TypeError("The route-data request has no actual Host entry capability");

            const renderIdentity = plan?.renderIdentity ?? input.routeData.renderIdentity;

            if (!renderIdentity)
              throw new TypeError("The route-data request has no captured render identity");

            const routeDataParams = Object.freeze({ ...match.params });
            const routeDataRequest = Object.freeze({
              href: url.href,
              mountPath: context.mountPath,
              routeId: match.leaf.id,
              params: routeDataParams,
              querySearch: url.search,
            });
            const loadContext: Route.LoadContext = Object.freeze({
              request,
              canonicalMount: context.mountPath,
              routeId: match.leaf.id,
              params: routeDataParams,
              querySearch: url.search,
            });

            record.state = "constructing";

            let dataOperation: RouteLoadDataRequestOperation;

            try {
              const nativeRequestUse = nativeRuntime.claimHttpRequestUse(entry, request);

              dataOperation = runRequestSessionLifetime(
                moduleCustody,
                entry,
                request,
                nativeRequestUse,
                (lifetime, requestExecutionContext, actualExecutionContext) => {
                  const createOperation = () => {
                    try {
                      return startRouteLoadDataRequest({
                        lifetime,
                        requestExecutionContext,
                        request,
                        identity: crypto.randomUUID(),
                        projectPolicy: input.projectPolicy,
                        maxBoundaryCount: input.maxBoundaryCount,
                        nativeRequestUse,
                        routeRequest: routeDataRequest,
                        loadContext,
                        routeLoadProgram,
                        status: view === "not-found" ? 404 : 200,
                        preflight: configuredRequestPreflight
                          ? () => configuredRequestPreflight(entry, actualExecutionContext)
                          : undefined,
                        dataBindingForRequest: input.dataBindingForRequest,
                        onRouteLoadProduction(production) {
                          record.routeLoadProduction = production;
                        },
                        onRouteLoadOutcome(outcome) {
                          record.routeLoadOutcome = outcome;
                        },
                      });
                    } catch (error) {
                      nativeRequestUse.failDispatch(error);

                      throw error;
                    }
                  };

                  return actualExecutionContext.binding === undefined
                    ? createOperation()
                    : withScope(actualExecutionContext.execution, createOperation);
                },
              );
            } catch (error) {
              record.state = "unacknowledged";
              record.unacknowledgedCause = { phase: "construction", reason: error };

              throw error;
            }

            trackRequestOperation(dataOperation, record);

            const dataResult = await dataOperation.result;

            if (isRouteResponseResult(dataResult))
              return {
                kind: "raw-response",
                routeId: match.leaf.id,
                view,
                response: dataResult.response,
              };

            if (dataResult.kind !== "data")
              throw new TypeError("The route-data producer returned an unsupported outcome");

            const failure = dataResult.failure
              ? Object.freeze({
                  producingRouteId: dataResult.failure.producingRouteId,
                  error: projectServerError(dataResult.failure.cause),
                })
              : undefined;

            return Object.freeze({
              kind: "route-data" as const,
              buildIdentity: input.buildIdentity,
              renderIdentity,
              view,
              routeId: match.leaf.id,
              params: routeDataParams,
              querySearch: url.search,
              status: dataResult.status,
              transfer: dataResult.transfer,
              ...(failure ? { failure } : {}),
              headers,
            });
          }

          if (!plan || !page) {
            finishWithoutOperation(record, Object.freeze({ kind: "fulfilled" }));

            return undefined;
          }

          const resumeAsset = plan.routePlan.resumeAsset;

          if (typeof resumeAsset !== "string")
            throw new TypeError("The selected server route has no generated resume module");

          assertCanonicalAssetPath(resumeAsset, "selected server resume asset");

          if (!page) throw new TypeError("The selected server route has no captured page plan");

          const routeRequest = {
            href: url.href,
            mountPath: context.mountPath,
            routeId: match.leaf.id,
            params: match.params,
            querySearch: url.search,
          };
          const operationOptions = {
            request,
            identity: crypto.randomUUID(),
            buildIdentity: plan.buildIdentity,
            renderIdentity: plan.renderIdentity,
            routeRequest,
            projectPolicy: input.projectPolicy,
            maxBoundaryCount: input.maxBoundaryCount,
            closureBindings,
            dataBindingForRequest: input.dataBindingForRequest,
            resumeAsset,
            mountPath: context.mountPath,
            generatedAssets: context.generatedAssets,
          };

          const progressivePolicy =
            page.projection.delivery === "progressive" ? selectedPolicies.get(identity) : undefined;

          if (page.projection.delivery === "progressive" && !progressivePolicy)
            throw new TypeError("The selected progressive route has no captured finite policy");

          record.state = "constructing";

          let operation:
            | ReturnType<typeof startBufferedRequestDocument>
            | ReturnType<typeof startProgressiveRequestDocument>
            | RouteLoadDataRequestOperation;

          try {
            const nativeRequestUse = nativeRuntime.claimHttpRequestUse(entry, request);

            operation = runRequestSessionLifetime(
              moduleCustody,
              entry,
              request,
              nativeRequestUse,
              (lifetime, requestExecutionContext, actualExecutionContext, requestImportSession) => {
                const createOperation = () => {
                  const render = async (
                    session: ServerRenderSession,
                  ): Promise<RenderCallbackResult> => {
                    let routeLoadValues: readonly MatchedRouteLoadValueV1[] = [];
                    let routeFailure:
                      | { readonly producingRouteId: string; readonly cause: unknown }
                      | undefined;

                    if (routeLoadProgram) {
                      assertRouteLoadProgram(routeLoadProgram);

                      const loadContext: Route.LoadContext = Object.freeze({
                        request,
                        canonicalMount: context.mountPath,
                        routeId: match.leaf.id,
                        params: Object.freeze({ ...match.params }),
                        querySearch: url.search,
                      });
                      const loadProduction = nativeRequestUse.beginRouteLoadProduction();

                      record.routeLoadProduction = loadProduction;

                      let originalLoad: Promise<MatchedRouteLoadOutcomeV1>;

                      try {
                        originalLoad = executeMatchedRouteLoadProgram(
                          routeLoadProgram,
                          loadContext,
                          (value) => validateServerRouteLoadValue(session.owner, value),
                        );
                      } catch (reason) {
                        loadProduction.failInvocation(reason);

                        throw reason;
                      }

                      loadProduction.observe(originalLoad);

                      const loadOutcome = await originalLoad;

                      record.routeLoadOutcome = loadOutcome;

                      switch (loadOutcome.kind) {
                        case "values":
                          routeLoadValues = loadOutcome.values;
                          request.signal.throwIfAborted();

                          break;
                        case "response":
                          return Object.freeze({
                            kind: "route-response",
                            response: loadOutcome.response,
                            loadProduction,
                          });
                        case "failure":
                          if (request.signal.aborted) request.signal.throwIfAborted();

                          routeLoadValues = loadOutcome.values;
                          routeFailure = Object.freeze({
                            producingRouteId: loadOutcome.producingRouteId,
                            cause: loadOutcome.cause,
                          });

                          break;
                        case "aborted":
                          request.signal.throwIfAborted();

                          throw loadOutcome.reason;
                      }
                    }

                    let composition: FilesystemRequestComposition;

                    if (requestImportSession) {
                      const importUse = requestImportSession.loadComposition(
                        match.leaf.id,
                        view,
                        context.mountPath,
                      );

                      composition = (await importUse.original) as FilesystemRequestComposition;
                      importUse.assertReady();
                    } else {
                      if (!input.loadComposition)
                        throw new TypeError("The selected page has no captured composition loader");

                      const applicationImport = beginNativeApplicationImport(
                        moduleCustody,
                        entry,
                        match.leaf.id,
                      );

                      let compositionPromise: Promise<FilesystemRequestComposition>;

                      try {
                        compositionPromise = input.loadComposition(match.leaf.id, view);
                      } catch (reason) {
                        applicationImport.fail(reason);

                        throw reason;
                      }

                      applicationImport.observe(compositionPromise);

                      composition = await compositionPromise;
                    }

                    request.signal.throwIfAborted();

                    session.owner.assertActive();

                    return composition.renderComposition(
                      session,
                      plan,
                      routeRequest,
                      request.signal,
                      closureBindings,
                      routeLoadValues,
                      routeFailure,
                    );
                  };

                  const requestOptions = {
                    ...operationOptions,
                    lifetime,
                    requestExecutionContext,
                    preflight: configuredRequestPreflight
                      ? () => configuredRequestPreflight(entry, actualExecutionContext)
                      : undefined,
                    render,
                  };

                  if (page.projection.delivery === "progressive") {
                    if (!progressivePolicy)
                      throw new TypeError(
                        "The selected progressive route has no captured finite policy",
                      );

                    try {
                      const documentOperation = startProgressiveRequestDocument({
                        ...requestOptions,
                        progressivePolicy,
                        nativeRequestUse,
                        headers,
                      });

                      return joinRouteLoadProductionRetirement(documentOperation, record);
                    } catch (error) {
                      nativeRequestUse.failDispatch(error);

                      throw error;
                    }
                  }

                  const documentOperation = startBufferedRequestDocument(requestOptions);

                  return joinRouteLoadProductionRetirement(documentOperation, record);
                };

                return actualExecutionContext.binding === undefined
                  ? createOperation()
                  : withScope(actualExecutionContext.execution, createOperation);
              },
            );
          } catch (error) {
            record.state = "unacknowledged";
            record.unacknowledgedCause = { phase: "construction", reason: error };

            throw error;
          }

          trackRequestOperation(operation, record);

          const document = await operation.result;

          if (isRouteResponseResult(document))
            return {
              kind: "raw-response",
              routeId: match.leaf.id,
              view,
              response: document.response,
            };

          if (isFilesystemCompositionFailure(document))
            return {
              kind: "failure",
              routeId: match.leaf.id,
              view,
              error: document.error,
              headers,
            };

          if (page.projection.delivery === "progressive") {
            if (!(document instanceof Response))
              throw new TypeError("The progressive producer returned no native Response");

            return {
              kind: "progressive-document",
              routeId: match.leaf.id,
              view,
              response: document,
            };
          }

          if (
            typeof document !== "object" ||
            document === null ||
            !("html" in document) ||
            typeof document.html !== "string"
          )
            throw new TypeError("The complete producer returned no captured document");

          return {
            kind: "document",
            routeId: match.leaf.id,
            view,
            html: document.html,
            ...(document.status === undefined ? {} : { status: document.status }),
            headers,
          };
        } catch (error) {
          if (record.state === "admitted")
            finishWithoutOperation(record, Object.freeze({ kind: "rejected", reason: error }));

          throw error;
        }
      },
    },
    hostSeal,
  );
  let joinedDrain: Promise<void> | undefined;

  const drain = (): Promise<void> => {
    if (joinedDrain) return joinedDrain;

    try {
      const applicationDrain = drainNativeApplication(moduleCustody, entry);
      const requestOutcome = observeRequestWork(drainPromise);
      const applicationOutcome = observeRequestWork(applicationDrain);

      joinedDrain = Promise.all([requestOutcome, applicationOutcome]).then((outcomes) => {
        const failures: unknown[] = [];

        for (const outcome of outcomes)
          if (outcome.kind === "rejected") failures.push(outcome.reason);

        if (failures.length === 1) throw failures[0];

        if (failures.length > 1)
          throw new AggregateError(
            failures,
            "Filesystem server entry application and request retirement failed",
          );
      });
    } catch (reason) {
      joinedDrain = new Promise<void>((_resolve, reject) => reject(reason));
    }

    return joinedDrain;
  };

  const owner = sealNativeHostValueV1<FilesystemServerEntryOwnerV1>(
    {
      version: 1,
      entry,
      buildIdentity: input.buildIdentity,
      beginClose,
      drain,
    },
    hostSeal,
  );

  staticRouteProducers.set(entry, (routeRequest, hostingContext) => {
    if (closed) throw new TypeError("The generated server entry is closing");

    assertStaticRouteInput(input.manifest, routeRequest, hostingContext);

    if (!routeLoadProgramsComplete)
      throw new TypeError("The captured route-load program population is unknown");

    const routeLoadProgram = routeLoadPrograms.get(
      filesystemRouteIdentity("page", routeRequest.routeId),
    );

    if (!routeLoadProgram)
      throw new TypeError("The selected route has no captured route-load program");

    assertRouteLoadProgram(routeLoadProgram);

    if (routeLoadProgram.actions.length !== 0)
      throw new TypeError("The selected route requires its actual route-load producer");

    const plan = plans.get(filesystemRouteIdentity("page", routeRequest.routeId));
    const resumeAsset = plan?.routePlan.resumeAsset;

    if (!plan || plan.buildIdentity !== input.buildIdentity || typeof resumeAsset !== "string")
      throw new TypeError("The selected route has no matching captured server plan");

    if (
      !hostingContext.serverPages.some(
        (page) =>
          page.routeId === routeRequest.routeId &&
          readFilesystemRouteView(page, "captured static page plan") === "page",
      )
    )
      throw new TypeError("The selected route is absent from the actual Hosting page context");

    const routeLoadValues: readonly MatchedRouteLoadValueV1[] = Object.freeze([]);
    const execution = nativeRuntime.beginStaticBuildExecution(entry);
    const lifetime = nativeRuntime.acquireExecutionServerRenderSessionLifetime(execution);

    return nativeRuntime.runServerExecution(execution, (executionContext) => {
      const render = async (session: ServerRenderSession): Promise<CompositionResult> => {
        const applicationImport = beginNativeApplicationImport(
          moduleCustody,
          entry,
          routeRequest.routeId,
        );
        let compositionPromise: Promise<FilesystemRequestComposition>;

        try {
          if (typeof input.loadComposition !== "function")
            throw new TypeError("The selected page has no captured composition loader");

          compositionPromise = input.loadComposition(routeRequest.routeId);
        } catch (reason) {
          applicationImport.fail(reason);

          throw reason;
        }

        applicationImport.observe(compositionPromise);

        const composition = await compositionPromise;

        session.owner.assertActive();

        const rendered = await composition.renderComposition(
          session,
          plan,
          routeRequest,
          session.owner.signal,
          closureBindings,
          routeLoadValues,
        );

        if (isFilesystemCompositionFailure(rendered)) throw rendered.error;

        return rendered;
      };

      return startBufferedRouteDocument({
        lifetime,
        identity: crypto.randomUUID(),
        buildIdentity: plan.buildIdentity,
        renderIdentity: plan.renderIdentity,
        closureBindings,
        routeRequest,
        projectPolicy: input.projectPolicy,
        maxBoundaryCount: input.maxBoundaryCount,
        executionContext: executionContext.policyContext,
        resumeAsset,
        mountPath: hostingContext.mountPath,
        generatedAssets: hostingContext.generatedAssets,
        render,
      });
    });
  });

  filesystemServerEntryOwners.set(entry, owner);

  if (staticPolicyRouteSettings && staticSelectionPlans && staticSelectionRenderIdentity)
    filesystemRequestPolicyCaptures.set(
      entry,
      Object.freeze({
        owner,
        nativeRuntime,
        moduleCustody,
        manifest: input.manifest,
        plans: staticSelectionPlans,
        renderIdentity: staticSelectionRenderIdentity,
        routeSettings: staticPolicyRouteSettings,
      }),
    );

  return entry;
}

function staticDataRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;

  const prototype = Object.getPrototypeOf(value);

  if (prototype !== null && prototype !== Object.prototype) return false;

  return Reflect.ownKeys(value).every((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    return typeof key === "string" && descriptor !== undefined && "value" in descriptor;
  });
}

function assertCanonicalStaticPagePath(value: string): void {
  const segments = value.split("/");
  const filename = segments[1];

  if (
    value.startsWith("/") ||
    value.includes("\\") ||
    value.includes("?") ||
    value.includes("#") ||
    value.includes("%") ||
    value.includes(":") ||
    value.includes("\0") ||
    segments.length !== 2 ||
    segments[0] !== "pages" ||
    !filename ||
    !filename.endsWith(".html") ||
    filename === ".html" ||
    filename === "..html"
  )
    throw new TypeError(
      "The static page path must be a canonical relative pages/<variantId>.html path",
    );
}

function assertCanonicalStaticPathname(value: string, label: string): void {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//"))
    throw new TypeError(label + " must be an absolute canonical pathname");

  if (value === "/") return;

  if (value.endsWith("/") || value.includes("\\"))
    throw new TypeError(label + " must not contain a trailing or backslash segment");

  for (const rawSegment of value.slice(1).split("/")) {
    if (!rawSegment) throw new TypeError(label + " contains an empty pathname segment");

    let decoded: string;

    try {
      decoded = decodeURIComponent(rawSegment);
    } catch {
      throw new TypeError(label + " contains invalid pathname escaping");
    }

    if (
      decoded.length === 0 ||
      decoded === "." ||
      decoded === ".." ||
      decoded.includes("/") ||
      decoded.includes("\\") ||
      Array.from(decoded).some((part) => {
        const code = part.codePointAt(0)!;

        return code === 0 || (code >= 1 && code <= 31) || code === 127;
      })
    )
      throw new TypeError(label + " contains a forbidden pathname segment");

    let encoded: string;

    try {
      encoded = encodeURIComponent(decoded);
    } catch {
      throw new TypeError(label + " contains invalid Unicode");
    }

    if (encoded !== rawSegment)
      throw new TypeError(label + " contains a noncanonical encoded pathname segment");
  }
}

function normalizeStaticMountPath(value: string): string {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//"))
    throw new TypeError("The static mount must be an absolute pathname");

  if (
    value.includes("?") ||
    value.includes("#") ||
    value.includes("\\") ||
    /%(?:2f|5c)/iu.test(value)
  )
    throw new TypeError("The static mount must be a canonical pathname");

  for (const rawSegment of value.split("/")) {
    let decoded: string;

    try {
      decoded = decodeURIComponent(rawSegment);
    } catch {
      throw new TypeError("The static mount contains invalid escaping");
    }

    if (decoded === "." || decoded === ".." || decoded.includes("/") || decoded.includes("\\"))
      throw new TypeError("The static mount contains a dot or separator segment");
  }

  let parsed: URL;

  try {
    parsed = new URL(value, "https://hesperia.invalid");
  } catch {
    throw new TypeError("The static mount must be a valid pathname");
  }

  if (parsed.origin !== "https://hesperia.invalid" || parsed.search || parsed.hash)
    throw new TypeError("The static mount must contain only a pathname");

  const pathname = parsed.pathname.replace(/\/+$/u, "") || "/";

  if (pathname !== value)
    throw new TypeError("The static mount must match its normalized captured pathname");

  return pathname;
}

function assertStaticSelectionPageMatchesHostPlan(
  selectionPlan: StaticSelectionPagePlanV1,
  servingPlan: HostingStaticServingPagePlanV1,
  renderIdentity: string,
  buildIdentity: string,
): void {
  const target: StaticSelectionRenderTargetV1 = selectionPlan.renderTarget;
  const projection = servingPlan.projection;

  if (
    selectionPlan.routeId !== servingPlan.routeId ||
    selectionPlan.buildIdentity !== buildIdentity ||
    servingPlan.buildIdentity !== buildIdentity ||
    selectionPlan.routeTreeIdentity !== servingPlan.routeTreeIdentity ||
    servingPlan.renderIdentity !== renderIdentity ||
    target.producer !== projection.producer ||
    target.activation !== projection.activation ||
    target.delivery !== projection.delivery ||
    target.hydrationMismatch !== projection.hydrationMismatch
  )
    throw new TypeError(
      "The actual static request plan differs from the checked STATIC-role roster",
    );
}

function staticGenerationAdmissionRequest(
  selection: StaticRequestSelectionResultV1,
  servingPlan: HostingStaticServingPagePlanV1,
  renderIdentity: string,
  canonicalPathname: string,
): StaticGenerationAdmissionRequest {
  if (selection.kind !== "selected")
    throw new TypeError("The actual request did not select a declared static page row");

  const carrier = selection.carrier;

  if (carrier.version !== 2 || carrier.scope.kind !== "configured")
    throw new TypeError(
      "Static generation admission requires the configured v3 selection identity",
    );

  if (
    carrier.routeId !== servingPlan.routeId ||
    carrier.routeTreeIdentity !== servingPlan.routeTreeIdentity
  )
    throw new TypeError("The selected visitor row differs from its checked static page");

  if (typeof canonicalPathname !== "string")
    throw new TypeError("Static generation admission requires a canonical app-relative pathname");

  assertCanonicalStaticPathname(canonicalPathname, "Static generation application path");

  return Object.freeze({
    version: 1,
    buildIdentity: servingPlan.buildIdentity,
    renderIdentity,
    routeTreeIdentity: carrier.routeTreeIdentity,
    routeId: carrier.routeId,
    routeNodeId: carrier.routeNodeId,
    routeAncestorIds: Object.freeze([...carrier.routeAncestorIds]),
    canonicalPathname,
    variantId: carrier.variantId,
    rowGraph: carrier.rowGraph as StaticGenerationAdmissionRequest["rowGraph"],
  });
}

function configuredStaticSelectionScope(
  context: ActualExecutionContext,
): Extract<StaticSelectionScopeV3, { readonly kind: "configured" }> {
  const selected = configuredStaticScopeFor(context);

  if (!selected) throw new TypeError("The request has no authenticated configured static scope");

  const configuration = selected.configuration;

  return Object.freeze({
    kind: "configured",
    scopeKey: staticAuthorityPolicy.deriveConfiguredScopeKey(configuration),
    configuration: Object.freeze({
      applicationId: configuration.applicationId,
      publicationId: configuration.publicationId,
      partitionId: configuration.partitionId,
      publicationRevision: configuration.publicationRevision,
    }),
    partition: Object.freeze({ partitionId: configuration.partitionId }),
  });
}

function createStaticServingResponseOperation(
  create: () => StaticServingOperation | PromiseLike<StaticServingOperation>,
  assertCurrent: () => void,
): StaticServingResponseOperationV1 {
  let providerOperation: StaticServingOperation | undefined;
  let providerResultRejected = false;
  const result = Promise.resolve().then(async () => {
    providerOperation = await create();
    let servingResult: Awaited<StaticServingOperation["result"]>;

    try {
      servingResult = await providerOperation.result;
    } catch (reason) {
      providerResultRejected = true;

      throw reason;
    }

    assertCurrent();

    if (servingResult.kind !== "served")
      throw new TypeError("Static serving is " + servingResult.kind);

    if (!(servingResult.response instanceof Response))
      throw new TypeError("Static serving returned no native Response");

    return servingResult.response;
  });
  const resultOutcome = observeStaticResponseResult(result);
  const settled = resultOutcome.then(async (outcome) => {
    const providerOutcome = providerOperation
      ? await observeRequestWork(providerOperation.settled)
      : undefined;
    const failures: unknown[] = [];

    if (providerOutcome?.kind === "rejected") failures.push(providerOutcome.reason);

    // The Runtime settled channel owns failures from its original result and cleanup. Keep
    // the result promise as its separate channel, and copy its failure here only when the
    // provider settlement completed successfully or no provider operation was created.
    if (
      outcome.kind === "rejected" &&
      (providerOperation === undefined ||
        !providerResultRejected ||
        providerOutcome?.kind === "fulfilled")
    )
      failures.push(outcome.reason);

    throwStaticServingOperationFailures(failures);
  });
  const retired = resultOutcome.then(async () => {
    const settlementOutcome = await observeRequestWork(settled);
    const providerRetirement = providerOperation
      ? providerOperation.retired === providerOperation.settled
        ? undefined
        : await observeRequestWork(providerOperation.retired)
      : undefined;
    const failures: unknown[] = [];

    if (settlementOutcome.kind === "rejected") failures.push(settlementOutcome.reason);
    if (providerRetirement?.kind === "rejected") failures.push(providerRetirement.reason);

    throwStaticServingOperationFailures(failures);
  });

  void retired.catch(() => undefined);

  return Object.freeze({ result, settled, retired });
}

function staticClosureReferenceRecord(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;

  const prototype = Object.getPrototypeOf(value);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Reflect.ownKeys(descriptors);
  const expected = ["version", "buildIdentity", "target", "evidenceRef"];

  if (
    (prototype !== Object.prototype && prototype !== null) ||
    keys.length !== expected.length ||
    keys.some((key) => typeof key !== "string" || !expected.includes(key))
  )
    return undefined;

  const result: Record<string, unknown> = Object.create(null);

  for (const key of expected) {
    const descriptor = descriptors[key];

    if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) return undefined;

    result[key] = descriptor.value;
  }

  return result;
}

function readFilesystemStaticClosureReference(
  value: unknown,
  buildIdentity: string,
  target: "server" | "resume",
): Omit<ClosedClosureReferenceV2, "resolverGraphDigest"> | undefined {
  const reference = staticClosureReferenceRecord(value);

  if (
    !reference ||
    reference.version !== 2 ||
    reference.buildIdentity !== buildIdentity ||
    reference.target !== target ||
    reference.evidenceRef !== "closure-evidence.json"
  )
    return undefined;

  return Object.freeze({
    version: 2,
    buildIdentity,
    target,
    evidenceRef: "closure-evidence.json",
  });
}

function matchesFilesystemStaticClosureReference(
  actual: ClosedClosureReferenceV2,
  plan: Omit<ClosedClosureReferenceV2, "resolverGraphDigest">,
): boolean {
  return (
    actual.version === plan.version &&
    actual.buildIdentity === plan.buildIdentity &&
    actual.target === plan.target &&
    actual.evidenceRef === plan.evidenceRef
  );
}

function validateFilesystemStaticBootstrapPlan(
  value: FilesystemStaticBootstrapPlanV1,
  manifest: RouteManifest,
  actualClosureBindings: ClosedClosureBindingsV1,
): FilesystemStaticBootstrapPlanV1 {
  const { target, projection, routePlan, routeRequest, compositionPlan, closureReferences } = value;

  if (
    value.version !== 1 ||
    !value.buildIdentity ||
    !value.renderIdentity ||
    target.version !== 1 ||
    target.runtime !== "bun" ||
    target.profile !== "hono" ||
    projection.producer !== "ssg" ||
    projection.delivery !== "complete" ||
    !(
      (projection.activation === "none" && projection.hydrationMismatch === "client-remount") ||
      (projection.activation === "hydrate" && projection.hydrationMismatch === "fatal")
    )
  )
    throw new TypeError(
      "The static bootstrap requires the captured Bun/Hono complete SSG projection",
    );

  if (
    routePlan.version !== 1 ||
    !routePlan.routeId ||
    !routePlan.variantId ||
    !routePlan.logicalPathname ||
    (projection.activation === "none"
      ? routePlan.resumeAsset !== null
      : typeof routePlan.resumeAsset !== "string" ||
        !/^\/assets\/resume-[a-f0-9]{32}\.mjs$/u.test(routePlan.resumeAsset))
  )
    throw new TypeError(
      "The static route plan requires its exact route identity and selected resume asset",
    );

  const expectedPath = "pages/" + routePlan.variantId + ".html";

  assertCanonicalStaticPagePath(expectedPath);

  if (routePlan.path !== expectedPath)
    throw new TypeError("The static page path must match its canonical variant layout");

  if (
    routeRequest.routeId !== routePlan.routeId ||
    typeof routeRequest.href !== "string" ||
    !routeRequest.href.startsWith("/") ||
    routeRequest.href.startsWith("//") ||
    routeRequest.href.includes("#") ||
    routeRequest.href.includes("\\") ||
    typeof routeRequest.mountPath !== "string" ||
    typeof routeRequest.querySearch !== "string" ||
    (routeRequest.querySearch !== "" && !routeRequest.querySearch.startsWith("?")) ||
    !staticDataRecord(routeRequest.params) ||
    !staticDataRecord(routeRequest.inputs)
  )
    throw new TypeError(
      "The static route requires its admitted canonical parameters, search and inputs",
    );

  assertCanonicalStaticPathname(routePlan.logicalPathname, "Static logical pathname");
  const canonicalMount = normalizeStaticMountPath(routeRequest.mountPath);
  const mountPrefix = canonicalMount === "/" ? "" : canonicalMount;
  const expectedPathname =
    routePlan.logicalPathname === "/" ? canonicalMount : mountPrefix + routePlan.logicalPathname;
  const expectedHref = expectedPathname + routeRequest.querySearch;
  const actualURL = new URL(routeRequest.href, "https://hesperia.invalid");

  if (
    routeRequest.mountPath !== canonicalMount ||
    routeRequest.href !== expectedHref ||
    actualURL.origin !== "https://hesperia.invalid" ||
    actualURL.pathname !== expectedPathname ||
    actualURL.search !== routeRequest.querySearch ||
    actualURL.hash !== ""
  )
    throw new TypeError("The static href differs from its canonical mount, pathname or query");

  const routeURL = new URL(actualURL.href);

  routeURL.pathname = routePlan.logicalPathname;
  const matched = matchRoute(manifest, routeURL);

  if (
    !matched ||
    matched.leaf.id !== routePlan.routeId ||
    !sameRouteParams(matched.params, routeRequest.params)
  )
    throw new TypeError("The static parameters and URL do not match their selected manifest route");

  if (
    !value.routeLoadProgram ||
    value.routeLoadProgram.version !== 1 ||
    !Array.isArray(value.routeLoadProgram.actions)
  )
    throw new TypeError("The static bootstrap requires its present native route-load program");

  assertRouteLoadProgram(value.routeLoadProgram);

  if (value.routeLoadProgram.actions.length !== 0)
    throw new TypeError("The static bootstrap cannot run a request-time route-load program");

  if (value.staticLoadRouteIds !== undefined) {
    if (!Array.isArray(value.staticLoadRouteIds))
      throw new TypeError("Static loader identities must be an ordered route array");

    const routeFileIds = filesystemStaticRouteAncestry(manifest.root, routePlan.routeId)
      .filter((route) => route.files.route)
      .map((route) => route.id);
    let previousIndex = -1;

    for (const routeId of value.staticLoadRouteIds) {
      const index = routeFileIds.indexOf(routeId);

      if (typeof routeId !== "string" || index <= previousIndex)
        throw new TypeError("Static loader identities differ from the root-to-page route chain");

      previousIndex = index;
    }
  }

  if (
    compositionPlan.version !== 1 ||
    compositionPlan.buildIdentity !== value.buildIdentity ||
    compositionPlan.renderIdentity !== value.renderIdentity ||
    compositionPlan.routeId !== routePlan.routeId ||
    compositionPlan.logicalPathname !== routePlan.logicalPathname ||
    !compositionPlan.composition ||
    !compositionPlan.composition.application?.moduleId ||
    !compositionPlan.composition.application?.componentId ||
    !Array.isArray(compositionPlan.composition.layouts) ||
    compositionPlan.composition.layouts.some(
      (layout) => !layout.moduleId || !layout.componentId || !layout.routeNodeId,
    ) ||
    !compositionPlan.composition.page?.moduleId ||
    !compositionPlan.composition.page?.componentId ||
    compositionPlan.composition.page?.routeNodeId !== routePlan.routeId ||
    (compositionPlan.composition.loading !== undefined &&
      (!compositionPlan.composition.loading.moduleId ||
        !compositionPlan.composition.loading.componentId ||
        !compositionPlan.composition.loading.routeNodeId)) ||
    compositionPlan.projection.producer !== projection.producer ||
    compositionPlan.projection.activation !== projection.activation ||
    compositionPlan.projection.delivery !== projection.delivery ||
    compositionPlan.projection.hydrationMismatch !== projection.hydrationMismatch ||
    !manifest.routes.some((route) => route.id === routePlan.routeId)
  )
    throw new TypeError(
      "The static bootstrap does not match its actual manifest and checked renderer plan",
    );

  const serverClosureReference = readFilesystemStaticClosureReference(
    closureReferences.serverClosure,
    value.buildIdentity,
    "server",
  );
  const resumeClosureReference = readFilesystemStaticClosureReference(
    closureReferences.resumeClosure,
    value.buildIdentity,
    "resume",
  );
  const admittedClosureBindings = readClosedClosureBindingsV1(actualClosureBindings);

  if (
    closureReferences.version !== 1 ||
    closureReferences.buildIdentity !== value.buildIdentity ||
    !serverClosureReference ||
    !resumeClosureReference ||
    !admittedClosureBindings ||
    admittedClosureBindings.buildIdentity !== value.buildIdentity ||
    !matchesFilesystemStaticClosureReference(
      admittedClosureBindings.serverClosure,
      serverClosureReference,
    ) ||
    !matchesFilesystemStaticClosureReference(
      admittedClosureBindings.resumeClosure,
      resumeClosureReference,
    )
  )
    throw new TypeError(
      "The static bootstrap references a different verified server/resume closure pair",
    );

  for (const value of Object.values(routeRequest.params))
    if (Array.isArray(value)) Object.freeze(value);

  Object.freeze(routeRequest.params);

  const admittedClosureReferences: FilesystemStaticClosureReferencesV1 = Object.freeze({
    version: 1,
    buildIdentity: value.buildIdentity,
    serverClosure: serverClosureReference,
    resumeClosure: resumeClosureReference,
  });

  return Object.freeze({
    ...value,
    routePlan: Object.freeze({ ...routePlan }),
    routeRequest: Object.freeze({ ...routeRequest }),
    routeLoadProgram: value.routeLoadProgram,
    ...(value.staticLoadRouteIds === undefined
      ? {}
      : { staticLoadRouteIds: Object.freeze([...value.staticLoadRouteIds]) }),
    compositionPlan: Object.freeze({
      ...compositionPlan,
      projection: Object.freeze({ ...compositionPlan.projection }),
    }),
    closureReferences: admittedClosureReferences,
  });
}

function validateFilesystemStaticBuildPopulation(
  value: FilesystemStaticBuildPopulationV1,
  manifest: RouteManifest,
  closureBindings: ClosedClosureBindingsV1,
  complete: boolean,
): FilesystemStaticBuildPopulationV1 {
  if (
    !staticDataRecord(value) ||
    Reflect.ownKeys(value).length !== 5 ||
    value.version !== 1 ||
    typeof value.buildIdentity !== "string" ||
    value.buildIdentity.length === 0 ||
    typeof value.renderIdentity !== "string" ||
    value.renderIdentity.length === 0 ||
    !Array.isArray(value.routes) ||
    value.routes.length === 0 ||
    !Array.isArray(value.plans) ||
    closureBindings.buildIdentity !== value.buildIdentity
  )
    throw new TypeError(
      "The static build requires its complete admitted population and closure pair",
    );

  const manifestIds = new Set(manifest.routes.map((route) => route.id));

  if (manifestIds.size !== manifest.routes.length)
    throw new TypeError("The static build manifest repeats a route identity");

  const counts = new Map<string, number>();
  const routes: FilesystemStaticBuildRouteV1[] = [];
  let total = 0;

  for (let index = 0; index < value.routes.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value.routes, String(index));
    const route: unknown = descriptor && "value" in descriptor ? descriptor.value : undefined;

    if (
      !staticDataRecord(route) ||
      Reflect.ownKeys(route).length !== 2 ||
      typeof route.routeId !== "string" ||
      !manifestIds.has(route.routeId) ||
      counts.has(route.routeId) ||
      typeof route.rowCount !== "number" ||
      !Number.isSafeInteger(route.rowCount) ||
      route.rowCount < 0
    )
      throw new TypeError("The static build route roster is incomplete, repeated or malformed");

    total += route.rowCount;

    if (!Number.isSafeInteger(total))
      throw new TypeError("The static build instance count is not a safe integer");

    counts.set(route.routeId, route.rowCount);
    routes.push(Object.freeze({ routeId: route.routeId, rowCount: route.rowCount }));
  }

  if ((complete && counts.size !== manifestIds.size) || total !== value.plans.length)
    throw new TypeError("The static build roster does not cover its complete plan population");

  const actualCounts = new Map<string, number>(routes.map((route) => [route.routeId, 0]));
  const variants = new Set<string>();
  const destinations = new Set<string>();
  const plans: FilesystemStaticBootstrapPlanV1[] = [];

  for (let index = 0; index < value.plans.length; index++) {
    if (!Object.hasOwn(value.plans, String(index)))
      throw new TypeError("The static build plan population must be dense");

    const plan = value.plans[index];

    if (!plan) throw new TypeError("The static build plan population contains no plan");
    const admitted = validateFilesystemStaticBootstrapPlan(plan, manifest, closureBindings);
    const routeId = admitted.routePlan.routeId;
    const count = actualCounts.get(routeId);

    if (
      admitted.buildIdentity !== value.buildIdentity ||
      admitted.renderIdentity !== value.renderIdentity ||
      count === undefined ||
      variants.has(admitted.routePlan.variantId) ||
      destinations.has(admitted.routePlan.logicalPathname)
    )
      throw new TypeError(
        "The static build plans differ from their admitted identities or unique destinations",
      );

    variants.add(admitted.routePlan.variantId);
    destinations.add(admitted.routePlan.logicalPathname);
    actualCounts.set(routeId, count + 1);
    plans.push(admitted);
  }

  for (const route of routes)
    if (actualCounts.get(route.routeId) !== route.rowCount)
      throw new TypeError("The static build route count differs from its actual plans");

  return Object.freeze({
    version: 1,
    buildIdentity: value.buildIdentity,
    renderIdentity: value.renderIdentity,
    routes: Object.freeze(routes),
    plans: Object.freeze(plans),
  });
}

function finishFilesystemStaticEntryDrain(record: FilesystemStaticServerEntryRecordBase): void {
  if (record.drainSettled || !record.closed || record.activeOperations.size) return;

  record.drainSettled = true;
  record.resolveDrain();
}

function captureFilesystemStaticRouteSettings(
  manifest: RouteManifest,
  selectedRoutes: readonly { readonly routeId: string }[],
  routeModules: readonly FilesystemStaticRouteModuleV1[],
): readonly FilesystemStaticRouteSettingsSourceV1[] {
  if (!Array.isArray(routeModules) || routeModules.length !== selectedRoutes.length)
    throw new TypeError("The static entry requires one route module selection per selected page");

  const captured: FilesystemStaticRouteSettingsSourceV1[] = [];

  for (let index = 0; index < selectedRoutes.length; index++) {
    const selected = selectedRoutes[index]!;
    const module = routeModules[index];
    const routes = manifest.routes.filter((route) => route.id === selected.routeId);

    if (!module || typeof module !== "object" || Array.isArray(module) || routes.length !== 1)
      throw new TypeError("The static route module selection differs from its selected page");

    const routeIdDescriptor = Object.getOwnPropertyDescriptor(module, "routeId");
    const kindDescriptor = Object.getOwnPropertyDescriptor(module, "kind");
    const namespaceDescriptor = Object.getOwnPropertyDescriptor(module, "routeNamespace");

    if (
      !routeIdDescriptor ||
      !("value" in routeIdDescriptor) ||
      routeIdDescriptor.value !== selected.routeId ||
      !kindDescriptor ||
      !("value" in kindDescriptor)
    )
      throw new TypeError("The static route module selection differs from its selected page");

    const route = routes[0]!;

    if (route.files.route === undefined) {
      if (kindDescriptor.value !== "scanner-absent" || Reflect.ownKeys(module).length !== 2)
        throw new TypeError("A scanner-absent route cannot supply a route module");

      captured.push(Object.freeze({ routeId: selected.routeId, kind: "scanner-absent" }));
      continue;
    }

    if (
      kindDescriptor.value !== "route" ||
      !namespaceDescriptor ||
      !("value" in namespaceDescriptor) ||
      namespaceDescriptor.value === null ||
      typeof namespaceDescriptor.value !== "object" ||
      Reflect.ownKeys(module).length !== 3
    )
      throw new TypeError("A selected route file requires its loaded module namespace");

    const routeNamespace: object = namespaceDescriptor.value;
    const descriptor = Object.getOwnPropertyDescriptor(routeNamespace, "default");

    if (
      !descriptor ||
      !("value" in descriptor) ||
      descriptor.value === null ||
      typeof descriptor.value !== "object" ||
      Array.isArray(descriptor.value)
    )
      throw new TypeError("The loaded static route has no own default configuration object");

    const routeConfiguration: object = descriptor.value;

    captured.push(
      Object.freeze({
        routeId: selected.routeId,
        kind: "route",
        routeNamespace,
        routeConfiguration,
        settings: captureStaticRouteSettings(routeConfiguration),
      }),
    );
  }

  return Object.freeze(captured);
}

function captureFilesystemStaticRouteHeaders(
  manifest: RouteManifest,
  population: FilesystemStaticBuildPopulationV1,
  values: readonly FilesystemStaticRouteHeaderProgramV1[] | undefined,
): ReadonlyMap<string, Headers> {
  const routeIds = population.routes.map((route) => route.routeId);
  const headers = new Map<string, Headers>();

  if (values === undefined) {
    for (const routeId of routeIds) headers.set(routeId, new Headers());

    return headers;
  }

  if (!Array.isArray(values) || values.length !== routeIds.length)
    throw new TypeError("The static entry requires one route-header program per selected page");

  const programs = new Map<string, FilesystemStaticRouteHeaderProgramV1>();

  for (const program of values) {
    if (
      !program ||
      typeof program.routeId !== "string" ||
      program.routeId.length === 0 ||
      programs.has(program.routeId)
    )
      throw new TypeError("The static route-header programs repeat a page identity");

    programs.set(program.routeId, program);
  }

  for (const routeId of routeIds) {
    const program = programs.get(routeId);

    if (!program)
      throw new TypeError("The static route-header program population differs from its pages");

    const chain = filesystemStaticRouteAncestry(manifest.root, routeId);
    const routeFileIds = chain.filter((route) => route.files.route).map((route) => route.id);
    const seen = new Set<string>();
    let previousIndex = -1;

    if (!Array.isArray(program.layerRouteIds))
      throw new TypeError("The static route-header layer roster must be an array");

    for (const layerRouteId of program.layerRouteIds) {
      const index = routeFileIds.indexOf(layerRouteId);

      if (typeof layerRouteId !== "string" || index <= previousIndex || seen.has(layerRouteId))
        throw new TypeError(
          "A static route-header layer differs from its root-to-page route chain",
        );

      previousIndex = index;
      seen.add(layerRouteId);
    }

    if (
      !program.program ||
      !Array.isArray(program.program.layers) ||
      program.program.layers.length !== program.layerRouteIds.length
    )
      throw new TypeError("The static route-header layers differ from their route identities");

    headers.set(routeId, resolveRouteHeaders(program.program));
  }

  if (programs.size !== routeIds.length)
    throw new TypeError("The static route-header programs contain an unselected page");

  return headers;
}

function filesystemStaticRouteAncestry(root: RouteNode, routeId: string): readonly RouteNode[] {
  const visit = (
    node: RouteNode,
    ancestors: readonly RouteNode[],
  ): readonly RouteNode[] | undefined => {
    const current = [...ancestors, node];

    if (node.id === routeId) return current;

    for (const child of node.children) {
      const match = visit(child, current);

      if (match) return match;
    }

    return undefined;
  };

  const ancestry = visit(root, []);

  if (!ancestry) throw new TypeError("The selected static page is absent from its route tree");

  return ancestry;
}

/** Construct one fixed requestless static entry from its actual captured static frame. */
export function createFilesystemStaticServerEntry(
  input: FilesystemStaticServerEntryInputV1 | FilesystemStaticBuildServerEntryInputV1,
): FilesystemStaticServerEntryV1 {
  const runtime = input.nativeRuntime;
  const admittedClosureBindings = readClosedClosureBindingsV1(input.closureBindings);

  if (!admittedClosureBindings)
    throw new TypeError("The static entry requires its exact verified server/resume closure pair");

  if ("population" in input && "bootstrap" in input)
    throw new TypeError("A static entry cannot mix singleton and finite population inputs");

  const complete = "population" in input;
  const suppliedPopulation: FilesystemStaticBuildPopulationV1 =
    "population" in input
      ? input.population
      : {
          version: 1,
          buildIdentity: input.bootstrap.buildIdentity,
          renderIdentity: input.bootstrap.renderIdentity,
          routes: [{ routeId: input.bootstrap.routePlan.routeId, rowCount: 1 }],
          plans: [input.bootstrap],
        };
  const population = validateFilesystemStaticBuildPopulation(
    suppliedPopulation,
    input.manifest,
    admittedClosureBindings,
    complete,
  );
  const routeSettings = captureFilesystemStaticRouteSettings(
    input.manifest,
    population.routes,
    input.routeModules,
  );
  const routeHeaders = captureFilesystemStaticRouteHeaders(
    input.manifest,
    population,
    input.routeHeaderPrograms,
  );

  if (runtime.buildIdentity !== population.buildIdentity)
    throw new TypeError("The static entry belongs to a different native module parent");

  if (
    input.moduleCustody === null ||
    (typeof input.moduleCustody !== "object" && typeof input.moduleCustody !== "function") ||
    typeof input.loadComposition !== "function" ||
    !Number.isSafeInteger(input.maxBoundaryCount) ||
    input.maxBoundaryCount <= 0
  )
    throw new TypeError(
      "The static entry requires its admitted custody and checked renderer inputs",
    );

  for (const name of [
    "beginStaticBuildExecution",
    "acquireExecutionServerRenderSessionLifetime",
    "runServerExecution",
  ] as const)
    if (typeof runtime[name] !== "function")
      throw new TypeError("The native Runtime omits " + name + " for static execution");

  let record: FilesystemStaticServerEntryRecord | undefined;
  let resolveDrain: (() => void) | undefined;
  const drainPromise = new Promise<void>((resolve) => {
    resolveDrain = resolve;
  });

  if (!resolveDrain) throw new TypeError("The static entry drain has no resolver");
  void drainPromise.catch(() => undefined);
  const entry: FilesystemStaticServerEntryV1 = Object.freeze({
    buildIdentity: population.buildIdentity,
  });
  const beginClose = (): void => {
    if (!record) throw new TypeError("The static entry has no completed construction record");
    if (record.closed) return;
    record.closed = true;
    finishFilesystemStaticEntryDrain(record);
  };
  const owner: FilesystemStaticServerEntryOwnerV1 = Object.freeze({
    version: 1,
    entry,
    buildIdentity: population.buildIdentity,
    beginClose,
    drain: () => drainPromise,
  });
  const retainedInput: FilesystemStaticBuildServerEntryInputV1 = Object.freeze({
    manifest: input.manifest,
    population,
    closureBindings: admittedClosureBindings,
    nativeRuntime: runtime,
    moduleCustody: input.moduleCustody,
    projectPolicy: input.projectPolicy,
    maxBoundaryCount: input.maxBoundaryCount,
    loadComposition: input.loadComposition,
    routeModules: input.routeModules,
    ...(input.routeHeaderPrograms === undefined
      ? {}
      : { routeHeaderPrograms: input.routeHeaderPrograms }),
  });

  record = {
    kind: "build",
    entry,
    owner,
    input: retainedInput,
    routeSettings,
    routeHeaders,
    plansByVariant: new Map(population.plans.map((plan) => [plan.routePlan.variantId, plan])),
    startedVariants: new Set(),
    activeOperations: new Set(),
    drainPromise,
    resolveDrain,
    closed: false,
    drainSettled: false,
  };
  staticServerEntryRecords.set(entry, record);
  staticServerEntryOwners.set(entry, owner);
  return entry;
}

/**
 * Construct the immutable row-independent entry for the exact configured STATIC-role capture.
 * The selected row and render operation are admitted later by the real same-entry provider path.
 */
export async function createFilesystemStaticProviderServerEntry(
  input: FilesystemStaticProviderServerEntryInputV1,
): Promise<FilesystemStaticProviderServerEntryV1> {
  const supplied = input as unknown;

  if (!staticDataRecord(supplied))
    throw new TypeError("The configured static provider entry input must be a plain data record");

  const expectedKeys = [
    "buildIdentity",
    "renderIdentity",
    "manifest",
    "canonicalMount",
    "staticSelectionPlans",
    "routeModules",
    "closureBindings",
    "nativeRuntime",
    "moduleCustody",
    "projectPolicy",
    "maxBoundaryCount",
    "loadComposition",
  ];
  const keys = Reflect.ownKeys(supplied);

  if (
    keys.some(
      (key) =>
        typeof key !== "string" ||
        (!expectedKeys.includes(key) && key !== "dataBindingForGeneration"),
    ) ||
    expectedKeys.some((key) => !keys.includes(key))
  )
    throw new TypeError("The configured static provider entry input has an invalid shape");

  const inputRecord = supplied as Readonly<Record<string, unknown>>;
  const buildIdentity = inputRecord.buildIdentity;
  const renderIdentity = inputRecord.renderIdentity;
  const manifest = inputRecord.manifest as RouteManifest;
  const canonicalMount = normalizeStaticMountPath(inputRecord.canonicalMount as string);
  const staticSelectionPlans =
    inputRecord.staticSelectionPlans as readonly StaticSelectionPagePlanV1[];
  const routeModules = inputRecord.routeModules as readonly FilesystemStaticRouteModuleV1[];
  const closureBindings = readClosedClosureBindingsV1(inputRecord.closureBindings);
  const runtime = inputRecord.nativeRuntime as NativeModuleRuntimeV1;
  const moduleCustody = inputRecord.moduleCustody;
  const projectPolicy = inputRecord.projectPolicy as CompiledProjectPolicy;
  const maxBoundaryCount = inputRecord.maxBoundaryCount;
  const hasGenerationSupplier = keys.includes("dataBindingForGeneration");
  const dataBindingForGeneration = inputRecord.dataBindingForGeneration;
  const loadComposition =
    inputRecord.loadComposition as FilesystemStaticProviderServerEntryInputV1["loadComposition"];

  if (
    typeof buildIdentity !== "string" ||
    buildIdentity.length === 0 ||
    typeof renderIdentity !== "string" ||
    renderIdentity.length === 0 ||
    !closureBindings ||
    closureBindings.buildIdentity !== buildIdentity ||
    runtime.buildIdentity !== buildIdentity ||
    moduleCustody === null ||
    (typeof moduleCustody !== "object" && typeof moduleCustody !== "function") ||
    typeof loadComposition !== "function" ||
    (hasGenerationSupplier && typeof dataBindingForGeneration !== "function") ||
    typeof maxBoundaryCount !== "number" ||
    !Number.isSafeInteger(maxBoundaryCount) ||
    maxBoundaryCount <= 0
  )
    throw new TypeError(
      "The configured static entry requires its exact STATIC closure, Native custody and checked inputs",
    );

  for (const name of [
    "beginStaticRenderExecution",
    "acquireExecutionServerRenderSessionLifetime",
    "runServerExecution",
    "actualExecutionContextFor",
    "assertCurrentProviderJobExecution",
    "staticCacheScopeFor",
    "captureStaticCacheAssociation",
    "assertCurrentStaticCacheAssociation",
  ] as const)
    if (typeof runtime[name] !== "function")
      throw new TypeError("The native Runtime omits " + name + " for configured static rendering");

  const roster = await snapshotStaticSelectionPlanRosterV1(
    manifest,
    staticSelectionPlans,
    buildIdentity,
  );
  const routeSettings = captureFilesystemStaticRouteSettings(manifest, roster.plans, routeModules);
  const entry: FilesystemStaticProviderServerEntryV1 = Object.freeze({
    buildIdentity,
    renderIdentity,
  });
  let record: FilesystemStaticProviderServerEntryRecord | undefined;
  let resolveDrain: (() => void) | undefined;
  const drainPromise = new Promise<void>((resolve) => {
    resolveDrain = resolve;
  });

  if (!resolveDrain) throw new TypeError("The configured static entry drain has no resolver");
  void drainPromise.catch(() => undefined);

  const beginClose = (): void => {
    if (!record) throw new TypeError("The configured static entry has no completed record");
    if (record.closed) return;
    record.closed = true;
    finishFilesystemStaticEntryDrain(record);
  };
  const owner: FilesystemStaticProviderServerEntryOwnerV1 = Object.freeze({
    version: 1,
    entry,
    buildIdentity,
    beginClose,
    drain: () => drainPromise,
  });
  const retainedInput = Object.freeze({
    buildIdentity,
    renderIdentity,
    manifest,
    canonicalMount,
    staticSelectionRoster: roster,
    closureBindings,
    nativeRuntime: runtime,
    moduleCustody,
    projectPolicy,
    maxBoundaryCount,
    ...(hasGenerationSupplier
      ? { dataBindingForGeneration: dataBindingForGeneration as DataBindingForGenerationV1 }
      : {}),
    loadComposition,
  });

  record = {
    kind: "provider",
    entry,
    owner,
    input: retainedInput,
    routeSettings,
    activeOperations: new Set(),
    drainPromise,
    resolveDrain,
    closed: false,
    drainSettled: false,
  };
  staticServerEntryRecords.set(entry, record);
  staticServerEntryOwners.set(entry, owner);

  return entry;
}

/** @internal Return the five-field owner paired with an exact static entry. */
export function filesystemStaticServerEntryOwner(
  entry: FilesystemStaticServerEntryV1,
): FilesystemStaticServerEntryOwnerV1 {
  const owner = staticServerEntryOwners.get(entry);
  const record = staticServerEntryRecords.get(entry);

  if (
    !owner ||
    !record ||
    record.kind !== "build" ||
    record.entry !== entry ||
    record.owner !== owner
  )
    throw new TypeError("The static entry has no exact producer-owned retirement record");

  return owner as FilesystemStaticServerEntryOwnerV1;
}

/** @internal Return the retirement owner paired with a configured STATIC-role entry. */
export function filesystemStaticProviderServerEntryOwner(
  entry: FilesystemStaticProviderServerEntryV1,
): FilesystemStaticProviderServerEntryOwnerV1 {
  const owner = staticServerEntryOwners.get(entry);
  const record = staticServerEntryRecords.get(entry);

  if (
    !owner ||
    !record ||
    record.kind !== "provider" ||
    record.entry !== entry ||
    owner.entry !== entry
  )
    throw new TypeError(
      "The configured static entry has no exact producer-owned retirement record",
    );

  return record.owner;
}

function filesystemStaticProviderPassivePlanProjection(
  record: FilesystemStaticProviderServerEntryRecord,
  plan: StaticSelectionPagePlanV1,
) {
  return staticRevisionPassivePlanProjection(
    record.input.buildIdentity,
    record.input.renderIdentity,
    record.input.staticSelectionRoster.routeTreeIdentity,
    plan,
  );
}

function filesystemStaticProviderPassivePlan(
  entry: FilesystemStaticProviderServerEntryV1,
  routeId: string,
) {
  const record = staticServerEntryRecords.get(entry);

  if (!record || record.kind !== "provider" || record.entry !== entry || record.closed)
    throw new TypeError("The static plan digest requires its exact open STATIC-role entry");

  const plan = record.input.staticSelectionRoster.plans.find(
    (candidate) => candidate.routeId === routeId,
  );

  if (!plan)
    throw new TypeError("The static plan digest route is absent from this STATIC-role entry");

  return filesystemStaticProviderPassivePlanProjection(record, plan);
}

/** @internal Return detached canonical bytes for the checked passive STATIC route plan. */
export function filesystemStaticProviderPlanBytes(
  entry: FilesystemStaticProviderServerEntryV1,
  routeId: string,
): Uint8Array {
  return staticAuthorityPayloadCodec.canonicalBytes(
    filesystemStaticProviderPassivePlan(entry, routeId),
  );
}

/** @internal Digest the exact passive route plan retained by one STATIC-role entry. */
export async function filesystemStaticProviderPlanDigest(
  entry: FilesystemStaticProviderServerEntryV1,
  routeId: string,
): Promise<Awaited<ReturnType<typeof staticAuthorityPayloadCodec.digestValue>>> {
  return staticAuthorityPayloadCodec.digestValue(
    filesystemStaticProviderPassivePlan(entry, routeId),
  );
}

/** @internal Capture the request entry's own candidate; it does not admit revision policy. */
export async function captureFilesystemRequestRevisionPolicy(input: {
  readonly entry: object;
  readonly companion: object;
  readonly nativeRuntime: NativeModuleRuntimeV1;
  readonly moduleCustody: object;
  readonly configuration: Parameters<
    NativeModuleRuntimeV1["issueConfiguredProviderInstallation"]
  >[2];
  readonly project: StaticProjectPolicyCapture;
  readonly invalidationBudgets: ResolvedInvalidationBudgets;
}): Promise<
  | { readonly kind: "unavailable" }
  | { readonly kind: "captured"; readonly bytes: Uint8Array; readonly digest: string }
> {
  const entry = input.entry as ServerRequestEntry;
  const record = filesystemRequestPolicyCaptures.get(entry);

  if (!record) return Object.freeze({ kind: "unavailable" });

  const checkCurrent = (): void => {
    if (
      filesystemRequestPolicyCaptures.get(entry) !== record ||
      filesystemServerEntryOwners.get(entry) !== record.owner ||
      record.owner !== input.companion ||
      record.nativeRuntime !== input.nativeRuntime ||
      record.moduleCustody !== input.moduleCustody ||
      input.nativeRuntime.ownerForEntry(entry) !== record.owner ||
      input.nativeRuntime.buildIdentity !== entry.buildIdentity ||
      input.configuration.resources.provider !== "cloudflare" ||
      !Object.isFrozen(input.configuration) ||
      !Object.isFrozen(input.configuration.resources)
    )
      throw new TypeError("Request policy lost its entry or installed configuration");
  };

  checkCurrent();
  const roster = await snapshotStaticSelectionPlanRosterV1(
    record.manifest,
    record.plans,
    entry.buildIdentity,
  );

  checkCurrent();
  const candidate = await encodeFilesystemStaticRevisionPolicy({
    configuration: input.configuration,
    project: input.project,
    invalidationBudgets: input.invalidationBudgets,
    buildIdentity: entry.buildIdentity,
    renderIdentity: record.renderIdentity,
    roster,
    routeSettings: record.routeSettings,
    checkCurrent,
  });

  checkCurrent();
  const routeTreeIdentity = await manifestRouteTreeIdentity(record.manifest);

  checkCurrent();

  if (routeTreeIdentity !== roster.routeTreeIdentity)
    throw new TypeError("Request policy lost its checked route manifest");

  return candidate;
}

/** @internal Capture a candidate payload from the exact open STATIC entry, before admission. */
export async function captureFilesystemStaticProviderRevisionPolicy(input: {
  readonly entry: object;
  readonly companion: object;
  readonly nativeRuntime: NativeModuleRuntimeV1;
  readonly moduleCustody: object;
  readonly configuration: Parameters<
    NativeModuleRuntimeV1["issueConfiguredProviderInstallation"]
  >[2];
  readonly observation: NonNullable<StrongAuthorityReadPage["cloudflareDeploymentObservation"]>;
  readonly project: StaticProjectPolicyCapture;
  readonly invalidationBudgets: ResolvedInvalidationBudgets;
}): Promise<
  | { readonly kind: "unavailable" }
  | { readonly kind: "captured"; readonly bytes: Uint8Array; readonly digest: string }
> {
  const record = staticServerEntryRecords.get(input.entry as FilesystemStaticEntryV1);

  if (!record || record.kind !== "provider" || record.entry !== input.entry)
    throw new TypeError("Revision policy requires its actual STATIC entry");

  const scopeKey = staticAuthorityPolicy.deriveConfiguredScopeKey(input.configuration);
  const checkCurrent = (): void => {
    if (
      staticServerEntryRecords.get(record.entry) !== record ||
      record.closed ||
      record.owner !== input.companion ||
      record.input.nativeRuntime !== input.nativeRuntime ||
      record.input.moduleCustody !== input.moduleCustody ||
      input.nativeRuntime.ownerForEntry(record.entry) !== record.owner ||
      input.nativeRuntime.buildIdentity !== record.input.buildIdentity ||
      !Object.isFrozen(input.configuration) ||
      input.observation.scopeKey !== scopeKey ||
      input.observation.activatedIdentity !== input.configuration.publicationRevision
    )
      throw new TypeError("Revision policy lost its STATIC entry or deployment ownership");
  };

  checkCurrent();
  return encodeFilesystemStaticRevisionPolicy({
    configuration: input.configuration,
    project: input.project,
    invalidationBudgets: input.invalidationBudgets,
    buildIdentity: record.input.buildIdentity,
    renderIdentity: record.input.renderIdentity,
    roster: record.input.staticSelectionRoster,
    routeSettings: record.routeSettings,
    checkCurrent,
  });
}

function staticRevisionPassivePlanProjection(
  buildIdentity: string,
  renderIdentity: string,
  routeTreeIdentity: string,
  plan: StaticSelectionPagePlanV1,
) {
  return {
    domain: "hesperia-static-selection-plan/v1",
    version: 1,
    buildIdentity,
    renderIdentity,
    routeTreeIdentity,
    routeId: plan.routeId,
    renderTarget: plan.renderTarget,
  };
}

async function encodeFilesystemStaticRevisionPolicy(input: {
  readonly configuration: Parameters<
    NativeModuleRuntimeV1["issueConfiguredProviderInstallation"]
  >[2];
  readonly project: StaticProjectPolicyCapture;
  readonly invalidationBudgets: ResolvedInvalidationBudgets;
  readonly buildIdentity: string;
  readonly renderIdentity: string;
  readonly roster: StaticSelectionPlanRosterV1;
  readonly routeSettings: readonly FilesystemStaticRouteSettingsSourceV1[];
  readonly checkCurrent: () => void;
}): Promise<
  | { readonly kind: "unavailable" }
  | { readonly kind: "captured"; readonly bytes: Uint8Array; readonly digest: string }
> {
  const scopeKey = staticAuthorityPolicy.deriveConfiguredScopeKey(input.configuration);

  if (input.project.regeneration.kind === "unavailable")
    return Object.freeze({ kind: "unavailable" });

  const projectGroup =
    input.project.regeneration.kind === "present" ? input.project.regeneration.value : undefined;
  const projectDeadline = projectGroup?.deadlineMs;
  const projectRetry = projectGroup?.publicationRetryLimit;
  const deployedAge =
    input.project.deploymentOverrides.kind === "present"
      ? input.project.deploymentOverrides.value.regeneration?.revalidateAfterMs
      : undefined;

  if (input.project.regenerationBuildVersion !== 2 && deployedAge === undefined)
    return Object.freeze({ kind: "unavailable" });

  const projectAge = projectGroup?.revalidateAfterMs;
  const projectAgeSetting =
    projectAge === undefined
      ? { mode: "inherit" as const }
      : projectAge === false
        ? { mode: "disabled" as const }
        : { mode: "finite" as const, intervalMs: projectAge };
  const projectGenerationOverride =
    projectDeadline === undefined
      ? { kind: "absent" as const }
      : { kind: "present" as const, durationMs: projectDeadline };
  const projectRetryOverride =
    projectRetry === undefined
      ? { kind: "absent" as const }
      : { kind: "present" as const, additionalAttempts: projectRetry };
  const projectFreshness = input.project.freshness ?? "revoke";
  const projectStaleRetentionMs = input.project.staleRetentionMs ?? null;
  const routes: PayloadContentMap["static-revision-policy"]["routes"][number][] = [];
  const roster = input.roster;

  if (input.routeSettings.length !== roster.plans.length)
    throw new TypeError("Revision policy requires the complete STATIC route capture");

  for (let index = 0; index < roster.plans.length; index++) {
    const plan = roster.plans[index]!;
    const source = input.routeSettings[index];

    if (!source || source.routeId !== plan.routeId)
      throw new TypeError("Revision policy route settings differ from the STATIC roster");

    const settings = source.kind === "route" ? source.settings : undefined;
    const pageDeadline = settings?.regeneration?.deadlineMs;
    const pageRetry = settings?.regeneration?.publicationRetryLimit;
    const pageAge = settings?.regeneration?.revalidateAfterMs;
    const pageAgeSetting =
      pageAge === undefined
        ? { mode: "inherit" as const }
        : pageAge === false
          ? { mode: "disabled" as const }
          : { mode: "finite" as const, intervalMs: pageAge };
    const resolvedAgePolicy =
      pageAgeSetting.mode === "finite"
        ? {
            mode: "finite" as const,
            intervalMs: pageAgeSetting.intervalMs,
            source: "page" as const,
          }
        : pageAgeSetting.mode === "inherit" && projectAgeSetting.mode === "finite"
          ? {
              mode: "finite" as const,
              intervalMs: projectAgeSetting.intervalMs,
              source: "project" as const,
            }
          : { mode: "disabled" as const };

    routes.push({
      routeId: plan.routeId,
      passiveSelectionBytes: staticAuthorityPayloadCodec.canonicalBytes(
        staticRevisionPassivePlanProjection(
          input.buildIdentity,
          input.renderIdentity,
          roster.routeTreeIdentity,
          plan,
        ),
      ),
      freshness: settings?.freshness ?? projectFreshness,
      staleRetentionMs: settings?.staleRetentionMs ?? projectStaleRetentionMs,
      pageOverride:
        pageDeadline === undefined
          ? { kind: "absent" }
          : { kind: "present", durationMs: pageDeadline },
      resolved:
        pageDeadline !== undefined
          ? { source: "page", durationMs: pageDeadline }
          : projectDeadline !== undefined
            ? { source: "project", durationMs: projectDeadline }
            : { source: "framework", durationMs: 60_000 },
      pageRetryOverride:
        pageRetry === undefined
          ? { kind: "absent" }
          : { kind: "present", additionalAttempts: pageRetry },
      resolvedRetry:
        pageRetry !== undefined
          ? { source: "page", additionalAttempts: pageRetry }
          : projectRetry !== undefined
            ? { source: "project", additionalAttempts: projectRetry }
            : { source: "framework", additionalAttempts: 3 },
      pageAgeSetting,
      resolvedAgePolicy,
    });
  }

  routes.sort((left, right) =>
    left.routeId < right.routeId ? -1 : left.routeId > right.routeId ? 1 : 0,
  );
  const identity = {
    buildIdentity: input.buildIdentity,
    renderIdentity: input.renderIdentity,
    routeTreeIdentity: roster.routeTreeIdentity,
    routes,
  };
  const rosterDigest = await staticAuthorityPayloadCodec.digestValue({
    domain: "hesperia-static-revision-roster/v1",
    version: 1,
    buildIdentity: identity.buildIdentity,
    renderIdentity: identity.renderIdentity,
    routeTreeIdentity: identity.routeTreeIdentity,
    routes: routes.map(({ routeId, passiveSelectionBytes }) => ({
      routeId,
      passiveSelectionBytes,
    })),
  });

  input.checkCurrent();
  const payload: PayloadContentMap["static-revision-policy"] = {
    version: 1,
    scopeKey,
    applicationId: input.configuration.applicationId,
    publicationId: input.configuration.publicationId,
    partitionId: input.configuration.partitionId,
    revision: input.configuration.publicationRevision,
    ...identity,
    rosterDigest,
    projectFreshness,
    projectStaleRetentionMs,
    invalidationBudgets: input.invalidationBudgets,
    invalidationFreshness:
      projectFreshness === "revoke"
        ? { mode: "revoke" }
        : projectStaleRetentionMs === null
          ? null
          : { mode: "retain-old", finiteStaleWindowMs: projectStaleRetentionMs },
    projectGenerationOverride,
    projectRetryOverride,
    projectAgeSetting,
  };
  const encoded = await staticAuthorityPayloadCodec.encode("static-revision-policy", payload);

  input.checkCurrent();
  return Object.freeze({ kind: "captured", bytes: encoded.bytes, digest: encoded.digest });
}

/** @internal Prepare a row candidate; validation does not establish provider admission. */
export async function prepareFilesystemStaticProviderSelectedRow(
  entry: object,
  context: ActualExecutionContext,
  request: StaticGenerationAdmissionRequest,
  configuration: Parameters<NativeModuleRuntimeV1["issueConfiguredProviderInstallation"]>[2],
): Promise<
  | {
      readonly entry: FilesystemStaticProviderServerEntryV1;
      readonly row: import("hesperia/runtime").StaticSelectedRowPayloadV1;
    }
  | undefined
> {
  const record = staticServerEntryRecords.get(entry as FilesystemStaticEntryV1);

  if (!record || record.kind !== "provider" || record.entry !== entry || record.closed)
    throw new TypeError("The selected row requires its exact open STATIC entry");

  const checkCurrent = (): void => {
    if (
      staticServerEntryRecords.get(record.entry) !== record ||
      record.closed ||
      record.input.nativeRuntime.actualExecutionContextFor(context.execution) !== context ||
      context.binding === undefined
    )
      throw new TypeError("The selected row lost its actual STATIC entry or provider execution");

    record.input.nativeRuntime.assertCurrentProviderJobExecution(
      context,
      record.entry,
      configuration,
    );
  };

  checkCurrent();

  if (
    request.buildIdentity !== record.input.buildIdentity ||
    request.renderIdentity !== record.input.renderIdentity ||
    request.routeTreeIdentity !== record.input.staticSelectionRoster.routeTreeIdentity ||
    !record.input.staticSelectionRoster.plans.some((plan) => plan.routeId === request.routeId)
  )
    return undefined;

  const scopeKey = staticAuthorityPolicy.deriveConfiguredScopeKey(configuration);
  const planDigest = await filesystemStaticProviderPlanDigest(record.entry, request.routeId);

  checkCurrent();
  const selectedRow: import("hesperia/runtime").StaticSelectedRowPayloadV1 = Object.freeze({
    ...request,
    planDigest,
    scopeKey,
    applicationId: configuration.applicationId,
    publicationId: configuration.publicationId,
    partitionId: configuration.partitionId,
    publicationRevision: configuration.publicationRevision,
  });

  try {
    await restoreStaticGenerationRowV1({
      selectedRow,
      manifest: record.input.manifest,
      canonicalMount: record.input.canonicalMount,
      plans: record.input.staticSelectionRoster.plans,
      scope: {
        kind: "configured",
        scopeKey,
        configuration: {
          applicationId: configuration.applicationId,
          publicationId: configuration.publicationId,
          partitionId: configuration.partitionId,
          publicationRevision: configuration.publicationRevision,
        },
        partition: { partitionId: configuration.partitionId },
      },
      renderIdentity: record.input.renderIdentity,
      planDigest,
    });
  } catch (cause) {
    if (!isStaticSelectedRowMismatch(cause)) throw cause;
    checkCurrent();
    return undefined;
  }

  checkCurrent();
  return Object.freeze({ entry: record.entry, row: selectedRow });
}

/** Return the actual route namespaces and settings retained by this static entry. @internal */
export function filesystemStaticRouteSettingsSource(
  entry: FilesystemStaticServerEntryV1,
): readonly FilesystemStaticRouteSettingsSourceV1[] {
  const record = staticServerEntryRecords.get(entry);

  if (!record || record.kind !== "build" || record.entry !== entry)
    throw new TypeError("The static entry has no retained route settings source");

  return record.routeSettings;
}

/** Return fresh effective headers when the matched route belongs to this static population. */
export function filesystemStaticRouteHeaders(
  entry: FilesystemStaticServerEntryV1,
  routeId: string,
): Headers | undefined {
  const record = staticServerEntryRecords.get(entry);

  if (!record || record.kind !== "build" || record.entry !== entry)
    throw new TypeError("The static entry has no retained route headers source");

  const headers = record.routeHeaders.get(routeId);

  return headers ? new Headers(headers) : undefined;
}

function linkStaticManifestRoutes(manifest: RouteManifest): RouteManifest {
  const nodes = new Map<string, RouteNode>();
  const visit = (node: RouteNode): void => {
    if (!node || nodes.has(node.id) || !Array.isArray(node.children))
      throw new TypeError("The captured static route tree repeats or loses a route identity");

    nodes.set(node.id, node);
    for (const child of node.children) visit(child);
  };

  visit(manifest.root);

  const routes = manifest.routes.map((route) => {
    const node = nodes.get(route.id);

    if (!node || JSON.stringify(node) !== JSON.stringify(route))
      throw new TypeError("A captured static route differs from its actual route-tree node");

    return node;
  });

  if (new Set(routes).size !== routes.length)
    throw new TypeError("The captured static manifest repeats a selected route");

  const linked = Object.freeze({ root: manifest.root, routes: Object.freeze(routes) });

  if (JSON.stringify(linked) !== JSON.stringify(manifest))
    throw new TypeError("Linking the static route manifest changed its captured data");

  return linked;
}

/** Select from the actual standalone entry's captured route and input declarations. @internal */
export function selectFilesystemStaticBuildRequest(
  entry: FilesystemStaticServerEntryV1,
  request: Request,
  canonicalMount: string,
): Promise<StaticRequestSelectionWithVaryV1> {
  const record = staticServerEntryRecords.get(entry);

  if (!record || record.kind !== "build" || record.entry !== entry || record.closed)
    throw new TypeError("Static selection requires its current owned build entry");

  if (record.input.population.plans.some((plan) => plan.routeRequest.mountPath !== canonicalMount))
    throw new TypeError("Static selection requires the generated documents' captured mount");

  const operation = (async (): Promise<StaticRequestSelectionWithVaryV1> => {
    const manifest = linkStaticManifestRoutes(record.input.manifest);
    const routeTreeIdentity = await manifestRouteTreeIdentity(manifest);
    const plans: StaticSelectionPagePlanV1[] = [];
    const rechecks: (() => void)[] = [];

    for (const source of record.routeSettings) {
      const selected = record.input.population.plans.filter(
        (plan) => plan.routePlan.routeId === source.routeId,
      );
      const first = selected[0];

      if (!first) continue;

      if (
        selected.some(
          (plan) => JSON.stringify(plan.projection) !== JSON.stringify(first.projection),
        )
      )
        throw new TypeError("Static variants of one route must retain their selected projection");

      let inputsDeclaration: Route.InputsDeclaration | undefined;

      if (source.kind === "route") {
        const defaultExport = Object.getOwnPropertyDescriptor(source.routeNamespace, "default");

        if (
          !defaultExport ||
          !("value" in defaultExport) ||
          defaultExport.value !== source.routeConfiguration
        )
          throw new TypeError("The selected static route lost its original default configuration");

        const descriptor = Object.getOwnPropertyDescriptor(source.routeConfiguration, "inputs");

        if (!descriptor && "inputs" in source.routeConfiguration)
          throw new TypeError("Static route inputs must be an own declaration");

        if (descriptor && (!("value" in descriptor) || !descriptor.enumerable))
          throw new TypeError("Static route inputs must be an enumerable own data declaration");

        if (descriptor && "value" in descriptor)
          inputsDeclaration = descriptor.value as Route.InputsDeclaration | undefined;

        rechecks.push(() => {
          const currentExport = Object.getOwnPropertyDescriptor(source.routeNamespace, "default");
          const currentInputs = Object.getOwnPropertyDescriptor(
            source.routeConfiguration,
            "inputs",
          );

          if (
            !currentExport ||
            !("value" in currentExport) ||
            currentExport.value !== source.routeConfiguration ||
            (descriptor === undefined) !== (currentInputs === undefined) ||
            (descriptor !== undefined &&
              (!currentInputs ||
                !("value" in currentInputs) ||
                !("value" in descriptor) ||
                currentInputs.value !== descriptor.value ||
                currentInputs.enumerable !== descriptor.enumerable ||
                currentInputs.configurable !== descriptor.configurable ||
                currentInputs.writable !== descriptor.writable)) ||
            (currentInputs === undefined && "inputs" in source.routeConfiguration)
          )
            throw new TypeError("The selected static route input declaration changed");
        });
      }

      plans.push(
        Object.freeze({
          version: 1 as const,
          routeId: source.routeId,
          routeTreeIdentity,
          buildIdentity: record.input.population.buildIdentity,
          renderTarget: first.projection,
          ...(inputsDeclaration === undefined ? {} : { inputsDeclaration }),
        }),
      );
    }

    const result = await selectStaticRequestWithVaryV1({
      request,
      manifest,
      canonicalMount,
      plans,
      scope: Object.freeze({
        kind: "standalone" as const,
        buildIdentity: record.input.population.buildIdentity,
        partition: Object.freeze({
          kind: "private" as const,
          partitionId: record.input.population.buildIdentity,
        }),
      }),
    });

    for (const recheck of rechecks) recheck();
    return result;
  })();
  const retirement = operation.then(
    () => undefined,
    () => undefined,
  );

  record.activeOperations.add(retirement);
  void retirement.then(() => {
    record.activeOperations.delete(retirement);
    finishFilesystemStaticEntryDrain(record);
  });

  return operation;
}

/** Start the entry-captured static page through its exact native execution and Hosting factory. */
export function startFilesystemStaticBuildDocument(
  entry: FilesystemStaticServerEntryV1,
  variantId?: string,
): BufferedStaticDocumentOperation {
  const record = staticServerEntryRecords.get(entry);

  if (!record || record.entry !== entry)
    throw new TypeError("A static document requires its exact generated entry");

  if (record.kind !== "build")
    throw new TypeError("A standalone static build cannot start a configured provider entry");

  if (record.closed) throw new TypeError("The generated static entry is closed");

  if (variantId === undefined && record.input.population.plans.length !== 1)
    throw new TypeError("A static document requires an exact selected variant");

  const bootstrap =
    variantId === undefined
      ? record.input.population.plans[0]
      : record.plansByVariant.get(variantId);

  if (!bootstrap) throw new TypeError("The static variant is not in the admitted build population");
  const staticResumeBinding: StaticRouteResumeBindingV1 = Object.freeze({
    version: 1,
    variantId: bootstrap.routePlan.variantId,
    routeId: bootstrap.routePlan.routeId,
    pathname: new URL(bootstrap.routeRequest.href, "https://hesperia.invalid").pathname,
    mountPath: bootstrap.routeRequest.mountPath,
    params: bootstrap.routeRequest.params,
    data: "none",
    scope: null,
  });

  if (record.startedVariants.has(bootstrap.routePlan.variantId))
    throw new TypeError("The static variant document already started");

  record.startedVariants.add(bootstrap.routePlan.variantId);
  const execution = record.input.nativeRuntime.beginStaticBuildExecution(entry);
  let lifetime: ServerRenderSessionLifetime;

  try {
    lifetime = record.input.nativeRuntime.acquireExecutionServerRenderSessionLifetime(execution);
  } catch (reason) {
    try {
      record.input.nativeRuntime.closeExecutionAdmission(execution);
      record.input.nativeRuntime.beginExecutionClose(execution);
      void record.input.nativeRuntime.finishExecutionAdmission(execution).catch(() => undefined);
    } catch (cleanupFailure) {
      throw new AggregateError(
        [reason, cleanupFailure],
        "Static Host lifetime acquisition and cleanup failed",
      );
    }

    throw reason;
  }

  const operation = record.input.nativeRuntime.runServerExecution(execution, (executionContext) => {
    const render = async (session: ServerRenderSession) => {
      const applicationImport = beginNativeApplicationImport(
        record.input.moduleCustody,
        entry,
        bootstrap.routePlan.routeId,
      );
      let compositionPromise: Promise<FilesystemStaticRequestComposition>;

      try {
        compositionPromise = record.input.loadComposition(bootstrap.routePlan.routeId);
      } catch (reason) {
        applicationImport.fail(reason);

        throw reason;
      }

      applicationImport.observe(compositionPromise);

      const composition = await compositionPromise;

      session.owner.assertActive();

      const program = composition.staticLoadProgram;
      const expectedActionIds = bootstrap.staticLoadRouteIds ?? [];

      if (program === undefined)
        throw new TypeError(
          "The static composition omitted its checked loader and literal tag program",
        );

      if (
        program.version !== 1 ||
        !Array.isArray(program.actions) ||
        !Array.isArray(program.literalTags) ||
        program.actions.some(
          (action) =>
            !action ||
            typeof action.producingRouteId !== "string" ||
            !action.producingRouteId ||
            typeof action.load !== "function",
        ) ||
        program.actions.length !== expectedActionIds.length ||
        program.actions.some(
          (action, index) => action.producingRouteId !== expectedActionIds[index],
        )
      )
        throw new TypeError("The admitted static composition has an invalid loader program");

      const context: Omit<Route.StaticLoadContext, "tags"> = Object.freeze({
        request: undefined,
        canonicalMount: bootstrap.routeRequest.mountPath,
        routeId: bootstrap.routePlan.routeId,
        params: bootstrap.routeRequest.params,
        inputs: bootstrap.routeRequest.inputs,
      });
      const loaded = await executeMatchedStaticLoadProgram(
        program,
        context,
        session.owner.signal,
        (value) => validateServerRouteLoadValue(session.owner, value),
        () => session.owner.assertActive(),
      );

      if (loaded.kind === "response")
        return Object.freeze({
          production: retainStaticGenerationTerminalResponse(
            loaded.response,
            loaded.producingRouteId,
          ),
          literalTags: program.literalTags,
          dynamicTags: loaded.dynamicTags,
        });

      if (loaded.kind === "aborted") throw loaded.reason;
      if (loaded.kind === "failure") throw loaded.cause;

      session.owner.assertActive();
      const routeLoadValues = loaded.values;

      const executionPlan: FilesystemStaticExecutionPlanV1 = Object.freeze({
        ...bootstrap.compositionPlan,
        executionContext: executionContext.policyContext,
        staticResumeBinding,
      });
      const rendered = await composition.renderComposition(
        session,
        executionPlan,
        bootstrap.routeRequest.inputs,
        session.owner.signal,
        record.input.closureBindings,
        routeLoadValues,
      );

      if (isFilesystemCompositionFailure(rendered)) throw rendered.error;

      return Object.freeze({
        production: rendered,
        literalTags: program.literalTags,
        dynamicTags: loaded.dynamicTags,
      });
    };

    return startBufferedStaticDocument({
      lifetime,
      identity: crypto.randomUUID(),
      projectPolicy: record.input.projectPolicy,
      maxBoundaryCount: record.input.maxBoundaryCount,
      executionContext: executionContext.policyContext,
      ...(bootstrap.projection.activation === "hydrate" && bootstrap.routePlan.resumeAsset !== null
        ? {
            staticResume: {
              binding: staticResumeBinding,
              buildIdentity: bootstrap.buildIdentity,
              renderIdentity: bootstrap.renderIdentity,
              request: {
                href: bootstrap.routeRequest.href,
                mountPath: bootstrap.routeRequest.mountPath,
                routeId: bootstrap.routeRequest.routeId,
                params: bootstrap.routeRequest.params,
                querySearch: bootstrap.routeRequest.querySearch,
              },
              closureBindings: record.input.closureBindings,
              resumeAsset: bootstrap.routePlan.resumeAsset,
              generatedAssets: resolveGeneratedAssets(bootstrap.routeRequest.mountPath),
            },
          }
        : {}),
      render,
    });
  });

  record.activeOperations.add(operation.retired);

  // Entry drain joins the original retirement; Native Runtime observes its cleanup failure.
  void operation.retired.then(
    () => {
      record.activeOperations.delete(operation.retired);
      finishFilesystemStaticEntryDrain(record);
    },
    () => {
      record.activeOperations.delete(operation.retired);
      finishFilesystemStaticEntryDrain(record);
    },
  );

  return operation;
}

/** @internal Start one route-specific static document under its associated native entry. */
export function startFilesystemStaticRouteDocument(
  entry: ServerRequestEntry,
  routeRequest: RequestInputs,
  context: FilesystemHostingRenderContext,
): BufferedRouteDocumentOperation {
  const producer = staticRouteProducers.get(entry);

  if (!producer)
    throw new TypeError("A static route document requires its actual generated server entry");

  return producer(routeRequest, context);
}

function sameRouteParams(left: unknown, right: unknown): boolean {
  if (
    left === null ||
    typeof left !== "object" ||
    Array.isArray(left) ||
    right === null ||
    typeof right !== "object" ||
    Array.isArray(right)
  )
    return false;

  const leftKeys = Reflect.ownKeys(left);
  const rightKeys = Reflect.ownKeys(right);

  if (leftKeys.length !== rightKeys.length || leftKeys.some((key) => typeof key !== "string"))
    return false;

  for (const key of leftKeys) {
    const leftDescriptor = Object.getOwnPropertyDescriptor(left, key);
    const rightDescriptor = Object.getOwnPropertyDescriptor(right, key);

    if (
      typeof key !== "string" ||
      !leftDescriptor ||
      !("value" in leftDescriptor) ||
      !rightDescriptor ||
      !("value" in rightDescriptor)
    )
      return false;

    const leftValue: unknown = leftDescriptor.value;
    const rightValue: unknown = rightDescriptor.value;

    if (Array.isArray(leftValue) && Array.isArray(rightValue)) {
      if (leftValue.length !== rightValue.length) return false;

      for (let index = 0; index < leftValue.length; index++) {
        const leftItem = Object.getOwnPropertyDescriptor(leftValue, String(index));
        const rightItem = Object.getOwnPropertyDescriptor(rightValue, String(index));

        if (
          !leftItem ||
          !("value" in leftItem) ||
          !rightItem ||
          !("value" in rightItem) ||
          typeof leftItem.value !== "string" ||
          leftItem.value !== rightItem.value
        )
          return false;
      }
    } else if (typeof leftValue !== "string" || leftValue !== rightValue) return false;
  }

  return true;
}

function assertStaticRouteInput(
  manifest: RouteManifest,
  routeRequest: RequestInputs,
  context: FilesystemHostingRenderContext,
): void {
  if (
    !routeRequest ||
    typeof routeRequest.href !== "string" ||
    typeof routeRequest.mountPath !== "string" ||
    typeof routeRequest.routeId !== "string" ||
    typeof routeRequest.querySearch !== "string" ||
    routeRequest.mountPath !== context.mountPath
  )
    throw new TypeError("A static route document requires its actual selected route input");

  const url = new URL(routeRequest.href);

  if (routeRequest.querySearch !== url.search)
    throw new TypeError("The selected route input has a different captured query string");

  const prefix = context.mountPath === "/" ? "" : context.mountPath;

  if (prefix && url.pathname !== prefix && !url.pathname.startsWith(prefix + "/"))
    throw new TypeError("The selected route input is outside the actual Hosting mount");

  const routeURL = new URL(url);

  routeURL.pathname = url.pathname.slice(prefix.length) || "/";

  const match = matchRoute(manifest, routeURL);

  if (
    !match ||
    match.leaf.id !== routeRequest.routeId ||
    !sameRouteParams(match.params, routeRequest.params)
  )
    throw new TypeError("The selected route input does not match the captured route manifest");
}

function filesystemRouteIdentity(view: FilesystemRouteView, routeId: string): string {
  return JSON.stringify([view, routeId]);
}

function readFilesystemRouteView(value: unknown, label: string): FilesystemRouteView {
  if (value === null || (typeof value !== "object" && typeof value !== "function"))
    throw new TypeError(label + " must be a record");

  const descriptor = Object.getOwnPropertyDescriptor(value, "view");

  if (!descriptor) {
    if ("view" in value) throw new TypeError(label + ".view must be an own data field");

    return "page";
  }

  if (!("value" in descriptor) || !descriptor.enumerable)
    throw new TypeError(label + ".view must be an own data field");

  if (descriptor.value !== "page" && descriptor.value !== "not-found")
    throw new TypeError(label + ".view is unsupported");

  return descriptor.value;
}

function expectedFilesystemRouteViews(manifest: RouteManifest): ReadonlySet<string> {
  const identities = new Set<string>();

  const add = (view: FilesystemRouteView, routeId: string): void => {
    const identity = filesystemRouteIdentity(view, routeId);

    if (identities.has(identity))
      throw new TypeError("The captured route manifest repeats a route-view identity");

    identities.add(identity);
  };

  for (const route of manifest.routes) add("page", route.id);

  const visit = (node: RouteManifest["root"]): void => {
    if (node.files.notFound !== undefined) add("not-found", node.id);

    for (const child of node.children) visit(child);
  };

  visit(manifest.root);

  return identities;
}

function assertRouteDataCapabilityMatchesEntry(
  host: HostingRouteDataEntryV1 | undefined,
  entry: HostingRouteDataEntryV1 | undefined,
  hostBuildIdentity: string | undefined,
  entryBuildIdentity: string,
): void {
  if (host === undefined) return;

  if (
    entry === undefined ||
    hostBuildIdentity !== entryBuildIdentity ||
    host.renderIdentity !== entry.renderIdentity ||
    host.serverEntry.path !== entry.serverEntry.path ||
    host.serverEntry.exportName !== entry.serverEntry.exportName
  )
    throw new TypeError("The Host route-data descriptor differs from its loaded server entry");
}

function assertRouteDataRequestContext(
  context: RouteDataRequestV1,
  request: Request,
  routeDataCapability: HostingRouteDataEntryV1 | undefined,
  routeLoadPrograms: readonly HostingRouteLoadProgramV1[] | undefined,
): void {
  if (
    context.version !== 1 ||
    context.mediaType !== routeDataMediaType ||
    request.headers.get("accept")?.trim().toLowerCase() !== routeDataMediaType ||
    (request.method !== "GET" && request.method !== "HEAD") ||
    routeDataCapability === undefined ||
    routeLoadPrograms === undefined
  )
    throw new TypeError(
      "The Host route-data request context does not match its captured capability",
    );
}

function assertRouteLoadProgramsMatchHostCapability(
  capabilities: readonly HostingRouteLoadProgramV1[],
  routeViews: ReadonlySet<string>,
  programs: ReadonlyMap<string, MatchedRouteLoadProgramV1>,
): void {
  if (capabilities.length !== routeViews.size)
    throw new TypeError("The Host route-data capability has an incomplete route-view population");

  const seen = new Set<string>();

  for (const capability of capabilities) {
    if (
      !capability ||
      (capability.view !== "page" && capability.view !== "not-found") ||
      typeof capability.routeId !== "string" ||
      !Array.isArray(capability.actionRouteIds)
    )
      throw new TypeError("The Host route-data capability has an invalid route-view entry");

    const identity = filesystemRouteIdentity(capability.view, capability.routeId);
    const program = programs.get(identity);

    if (!routeViews.has(identity) || seen.has(identity) || !program)
      throw new TypeError("The Host route-data capability does not match the generated entry");

    assertRouteLoadProgram(program);

    const actionRouteIds = program.actions.map((action) => action.producingRouteId);

    if (
      actionRouteIds.length !== capability.actionRouteIds.length ||
      actionRouteIds.some((routeId, index) => routeId !== capability.actionRouteIds[index])
    )
      throw new TypeError(
        "The Host route-data action identities differ from the generated program",
      );

    seen.add(identity);
  }

  if (seen.size !== routeViews.size)
    throw new TypeError("The Host route-data capability omits a captured route view");
}

function addAcceptToVary(headers: Headers): void {
  const current = headers.get("vary");

  if (current === "*") return;

  if (current?.split(",").some((value) => value.trim().toLowerCase() === "accept")) return;

  headers.set("vary", current ? current + ", Accept" : "Accept");
}

function assertRouteLoadProgram(program: MatchedRouteLoadProgramV1 | undefined): void {
  if (!program) return;

  if (program.version !== 1 || !Array.isArray(program.actions))
    throw new TypeError("The generated server entry has an invalid route-load program");
}

function isFilesystemCompositionFailure(value: unknown): value is FilesystemCompositionFailure {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;

  const prototype = Object.getPrototypeOf(value);

  if (prototype !== Object.prototype && prototype !== null) return false;

  const keys = Reflect.ownKeys(value);

  if (keys.length !== 2 || keys.some((key) => key !== "kind" && key !== "error")) return false;

  const kind = Object.getOwnPropertyDescriptor(value, "kind");
  const error = Object.getOwnPropertyDescriptor(value, "error");

  return Boolean(
    kind &&
    "value" in kind &&
    kind.enumerable &&
    kind.value === "failure" &&
    error &&
    "value" in error &&
    error.enumerable,
  );
}

function isRouteResponseResult(value: unknown): value is RouteResponseResult {
  if (value instanceof Response || typeof value !== "object" || value === null) return false;

  return (
    "kind" in value &&
    value.kind === "route-response" &&
    "response" in value &&
    value.response instanceof Response &&
    "loadProduction" in value
  );
}

function sameProgressivePolicy(
  left: ResolvedProgressivePolicyV1,
  right: ResolvedProgressivePolicyV1,
): boolean {
  return (
    left.version === right.version &&
    left.identity === right.identity &&
    left.revision === right.revision &&
    left.maxBoundaryCount === right.maxBoundaryCount &&
    left.maxBoundaryBytes === right.maxBoundaryBytes &&
    left.maxQueuedBytes === right.maxQueuedBytes &&
    left.maxQueuedEvents === right.maxQueuedEvents &&
    left.maxFrameBytes === right.maxFrameBytes &&
    left.maxRegionNodes === right.maxRegionNodes &&
    left.maxRegionTextBytes === right.maxRegionTextBytes
  );
}
