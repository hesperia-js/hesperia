import {
  NativeHttpWorkLedger,
  type NativeExecutionProducerOriginalsV1,
  type NativeExecutionProducerUseV1,
  type NativeHttpRequestUseV1,
} from "./native-http-work.ts";
import { readClosedClosureBindingsV1, type ClosedClosureBindingsV1 } from "./closure-evidence.ts";
import {
  matchNativeRequestRoute,
  type RouteFiles,
  type RouteManifest,
  type RouteNode,
  type RouteSegment,
} from "../routing/manifest.ts";
import { readNativeRequestImportCarrier } from "hesperia/internal/native-request-import-carrier";
import {
  prepareRequiredTransferCapture,
  type Contract,
  type Graph,
  type GraphOptions,
} from "aeolia";
import type {
  DataApplication,
  DataBindingBootstrap,
  DataBindingEnvironment,
  DataSecurity,
  DataSecurityPartition,
  StaticCacheAssociation,
  StaticCacheScope,
} from "../data/environment.ts";
export type { StaticCacheAssociation, StaticCacheScope };
import { readOwnerCleanupDisposition, type Owner, type RuntimeServices } from "./owner.ts";
import type {
  StaticProviderCommandMap,
  StaticProviderCleanupResource,
  StaticProviderConfiguration,
  StaticGenerationAdmissionRequestV1,
  StaticGenerationAdmissionResultV1,
  PolicyInstant,
} from "./static-authority-types.ts";
import { staticAuthorityPayloadCodec } from "./static-authority-codec.ts";
import { staticAuthorityPolicy } from "./static-authority.ts";
import {
  createAdmittedAeoliaGraph,
  readActualGraphConstruction,
  readRecordedAeoliaGraphConstruction,
} from "../data/api.ts";
import {
  captureActualReactiveCall,
  readActualReactiveConstruction,
  type ActualReactiveConstruction,
} from "../client.ts";
import {
  readActualFeedPreparation,
  recordActualFeedCall,
  readActualChannelPreparation,
  type ExpectedPassiveChannelCall,
  recordActualChannelCall,
  type ActualChannelPreparation,
  type ActualPositionedFeedStage,
  recordActualQueryCall,
  prepareResumeQuery as prepareActualResumeQuery,
} from "../data/contract.ts";
import { readActualQueryPreparation } from "../data/query.ts";
import type { PassiveQueryObservationCohort } from "../data/observation.ts";
import {
  currentDataBindingEnvironment,
  currentDataBindingEnvironmentOrNone,
} from "../data/environment.ts";
import { readActualComponentSourceUses } from "./components.ts";
import {
  acquireAdmittedServerRenderSessionLifetime,
  acquireExecutionServerRenderSessionLifetime,
  type ServerRenderSessionLifetime,
} from "./host.ts";
import {
  assertServerRequestExecutionContext,
  assertServerRequestExecutionReady,
  assertServerExecutionOwner,
  readServerRequestDataSecurityKind,
  bindConfiguredProvider as bindConfiguredProviderRecord,
  bindServerExecutionDataIdentity,
  bindServerExecutionOwner,
  issueCloudflareWorkerReadProviderInstallation as issueCloudflareWorkerReadProviderInstallationRecord,
  issueConfiguredProviderInstallation as issueConfiguredProviderInstallationRecord,
  issueServerExecutionContext,
  issueServerRequestExecutionContext,
  releaseServerExecutionContext,
  releaseServerRequestExecutionContext,
  readServerSourceOwnerBinding,
  readServerSourceOwnerDataIdentity,
  readServerRequestExecutionOwner,
  assertServerSourceOwnerDataIdentity,
  revokeConfiguredProviderBinding,
  serverBackendBindingFor,
  type ConfiguredProviderInstallation,
  type ServerBackendBinding,
  type ServerExecutionContext as ServerPolicyExecutionContext,
  type ServerRequestExecutionContext,
  type ServerSourceOwnerBinding,
} from "./server-policy.ts";
import {
  acquirePhysicalNativeExecutionWork,
  acquirePhysicalNativeModuleLifetime,
  bindPhysicalGraphConstructionUse,
  assertPhysicalGraphConstructionUse,
  readPhysicalGraphConstructionUse,
  beginPhysicalNativeWork,
  completePhysicalNativeWork,
  failPhysicalNativeWork,
  nativePromiseBrand,
  physicalNativeRequestForOwner,
  physicalNativeExecutionForOwner,
  physicalOwnerAdmissionOpen,
  recordPhysicalNativeWorkCleanupFailure,
  retainPhysicalNativeWork,
  retainPhysicalServerModuleImport,
  type PhysicalNativeExecutionLifetime,
  type PhysicalNativeModuleLifetime,
  type PhysicalNativeRequestLifetime,
  type PhysicalNativeWork,
} from "./retirement.ts";

const nativeReflectApply = Reflect.apply;
const nativeReflectGet = Reflect.get;
const requestSignal = Object.getOwnPropertyDescriptor(Request.prototype, "signal")?.get;
const signalAborted = Object.getOwnPropertyDescriptor(AbortSignal.prototype, "aborted")?.get;
const NativePromise = Promise;
const nativePromiseThen = Promise.prototype.then;
const RequestImportTypeError = TypeError;
const requestImportArrayIsArray = Array.isArray;
const NativeRequestImportWeakMap = WeakMap;
const requestImportWeakMapGet = WeakMap.prototype.get;
const requestImportWeakMapSet = WeakMap.prototype.set;
const NativeRequestImportWeakSet = WeakSet;
const requestImportWeakSetAdd = WeakSet.prototype.add;
const requestImportWeakSetDelete = WeakSet.prototype.delete;
const requestImportWeakSetHas = WeakSet.prototype.has;
const requestImportObjectCreate = Object.create;
const requestImportObjectDefineProperty = Object.defineProperty;
const requestImportObjectFreeze = Object.freeze;
const requestImportObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const requestImportObjectIsFrozen = Object.isFrozen;
const requestImportNumberIsSafeInteger = Number.isSafeInteger;
const requestImportReflectOwnKeys = Reflect.ownKeys;
const RequestImportURL = typeof URL === "function" ? URL : undefined;
const requestImportRequestUrlGetter =
  typeof Request === "function"
    ? Object.getOwnPropertyDescriptor(Request.prototype, "url")?.get
    : undefined;
const requestImportUrlPathname = RequestImportURL
  ? Object.getOwnPropertyDescriptor(RequestImportURL.prototype, "pathname")
  : undefined;
const requestImportStringSlice = String.prototype.slice;
const providerCommandNames = new Set([
  "authorityRead",
  "authorityTransition",
  "admitOperation",
  "payloadWrite",
  "payloadRead",
  "queueSend",
  "deliveryFinish",
  "doAlarmTransaction",
  "artifactUpload",
  "providerPurge",
]);

/**
 * @internal Opaque identity for one construction admitted by a native module parent.
 * Only `consumeEntryCapability` can issue it; callers must keep it private to the fixed entry
 * constructor that obtained the matching capability.
 */
export type NativeEntryConstruction = object;

/**
 * @internal The existing five-field Tooling companion associated with one actual server entry.
 * @typeParam Entry The actual server entry object type.
 * Matching these fields checks consistency; it does not authenticate an authored companion.
 * The fixed Tooling constructor must pass the exact object it created before the entry escapes.
 */
export interface NativeEntryOwnerV1<Entry extends object = object> {
  /** The companion contract version. */
  readonly version: 1;

  /** The exact server entry created by the same Tooling constructor. */
  readonly entry: Entry;

  /** The trusted build identity used when the module parent was created. */
  readonly buildIdentity: string;

  /**
   * Start this entry's close path.
   *
   * @returns Nothing. Use `drain` to observe completion and cleanup failure.
   */
  beginClose(): void;

  /**
   * Return this entry's original-work drain promise.
   *
   * @returns Promise that settles this entry's original work and may reject on cleanup failure.
   */
  drain(): Promise<void>;
}

export type ProviderCommand = keyof StaticProviderCommandMap;
export type ProviderInput<K extends ProviderCommand> = StaticProviderCommandMap[K]["input"];
export type ProviderValue<K extends ProviderCommand> = StaticProviderCommandMap[K]["result"];

export type ProviderBodyReader = ReadableStreamDefaultReader<Uint8Array>;
export type ProviderBodyResource = StaticProviderCleanupResource & {
  readonly reader: ProviderBodyReader;
};
export type ProviderBodyOutcome = { readonly kind: "eof" } | { readonly kind: "cancelled" };

export type ProviderCleanupToken = object & { readonly [providerCleanupKey]: never };
export type ServerExecutionUse = object & { readonly [executionUseKey]: never };
export type ActualProducerContext = object & { readonly [actualProducerContextKey]: never };

export interface ProviderCommandUseView<K extends ProviderCommand> {
  readonly command: K;
  readonly retired: Promise<void>;
  cleanupResource(token: ProviderCleanupToken, reason?: unknown): Promise<void> | undefined;
}

export interface ProviderDriverUse<K extends ProviderCommand> {
  readonly context: ActualExecutionContext;
  readonly commandUse: ProviderCommandUseView<K>;
  ownResource(resource: ProviderBodyResource): ProviderCleanupToken;
  startResource(token: ProviderCleanupToken): ProviderBodyReader;
  resourceCancellationRequested(token: ProviderCleanupToken): boolean;
  resourceHandoffPending(token: ProviderCleanupToken): boolean;
  handoffResource(
    token: ProviderCleanupToken,
    consumerOriginal: Promise<ProviderBodyOutcome>,
  ): void;
  failResourceHandoff(token: ProviderCleanupToken, reason: unknown): void;
}

export interface ProviderOperationUse<K extends ProviderCommand> extends ServerExecutionUse {
  readonly command: K;
  readonly retired: Promise<void>;
  cleanupResource(token: ProviderCleanupToken, reason?: unknown): Promise<void> | undefined;
  closeCleanupAdmission(): void;
}

export interface OwnedProviderInvocation<K extends ProviderCommand> {
  readonly command: K;
  readonly result: Promise<ProviderValue<K>>;
  readonly retired: Promise<void>;
  readonly use: ProviderCommandUseView<K>;
}

export type ConfiguredProviderDriver = { readonly configuration: StaticProviderConfiguration } & {
  readonly [K in ProviderCommand]: (
    input: ProviderInput<K>,
    use: ProviderDriverUse<K>,
  ) => Promise<ProviderValue<K>>;
};

/** @internal One exact Worker-to-DO admission RPC retained by its actual request Owner. */
export interface StaticGenerationAdmissionOperationV1 {
  readonly result: Promise<StaticGenerationAdmissionResultV1>;
  readonly settled: Promise<void>;
  readonly retired: Promise<void>;
}

/** @internal One exact static-serving read retained by its actual request Owner. */
export interface StaticServingOperationV1 {
  readonly result: Promise<StaticServingResultV1>;
  readonly settled: Promise<void>;
  readonly retired: Promise<void>;
}
export type StaticServingResultV1 =
  | { readonly kind: "served"; readonly response: Response }
  | { readonly kind: "pending" | "unknown" | "unavailable" };

/** @internal Cloudflare Worker authority commands; mutation runs in the scope Durable Object. */
export type CloudflareWorkerReadProviderDriver = Pick<
  ConfiguredProviderDriver,
  "configuration" | "authorityRead" | "payloadRead"
> & {
  /** The actual resources of the current platform invocation. */
  readonly selectedInvocationResources?: () => object;
  /** Separate private RPC capability; it is not a configured provider command. */
  readonly staticGenerationAdmission?: (
    context: ActualExecutionContext,
    dispatch: SelectedVisitorDispatch,
  ) => StaticGenerationAdmissionOperationV1;
  /** Separate private serving capability; it is not a configured provider command. */
  readonly staticServing?: (
    context: ActualExecutionContext,
    owner: Owner<RuntimeServices>,
    method: "GET" | "HEAD",
    request: StaticGenerationAdmissionRequestV1,
    invocation: SelectedServingInvocation,
  ) => StaticServingOperationV1;
};

export interface ServerProducerOperation {
  readonly result: Promise<unknown>;
  readonly settled: Promise<unknown>;
  readonly retired: Promise<void>;
}

type NativeServerExecutionOperation = ServerProducerOperation;

/** @internal Input accepted by the configured Hosting invalidation producer. */
export interface ScopedInvalidationInput {
  readonly tags: readonly string[];
  readonly idempotencyKey?: string;
  readonly freshness?: "revoke" | "retain";
}

/** @internal The fixed invalidation producer owned by the configured Hosting entry. */
export type ScopedInvalidationProducer = (
  context: ServerExecutionContext,
  input: ScopedInvalidationInput,
) => ServerProducerOperation;

/**
 * @internal Bound operations for one physical native module parent.
 * The fixed Tooling bridge must retain this exact view and use its capability and methods for the
 * same staged module instance.
 */
export interface NativeModuleRuntimeV1 {
  /** The build identity captured by the bridge that created this parent. */
  readonly buildIdentity: string;

  /** Opaque, one-use authority to construct this parent's one server entry. */
  readonly entryCapability: object;

  /**
   * Consume this parent's genuine capability and retain its construction record.
   * A capability issued before `beginClose` may still be consumed afterward unless it was first
   * retired by `retireUnusedEntryCapability`.
   *
   * @param capability The exact opaque object returned by this view.
   * @returns The private construction identity required by the other construction methods.
   * @throws {TypeError} If the capability is foreign, forged, or already consumed.
   */
  consumeEntryCapability(capability: object): NativeEntryConstruction;

  /**
   * Revoke this parent's exact entry capability when no entry construction or native work has
   * been admitted. A successful retirement begins the existing parent close; callers must still
   * await `drain` for real native and module cleanup.
   *
   * @param capability The exact opaque object returned by this view.
   * @returns True only when the still-unused capability was revoked; false when it is foreign,
   * consumed, associated with an entry import, or any tracked work can still require it.
   */
  retireUnusedEntryCapability(capability: object): boolean;

  /**
   * Associate a completed frozen entry with its exact existing Tooling companion.
   * The fixed constructor must call this before returning the entry to its caller.
   *
   * @typeParam Entry The server entry object's type.
   * @param construction The partial construction returned by `consumeEntryCapability`.
   * @param entry The exact completed entry object.
   * @param companion The exact five-field companion created alongside that entry.
   * @returns Nothing. On success, lookup is available through `ownerForEntry`.
   * @throws {TypeError} If the construction is foreign or no longer pending, or if the entry and
   * companion do not have the required frozen shape and matching identities.
   * @throws If reading companion descriptors throws, that exact error is retained and rethrown.
   */
  completeEntryConstruction<Entry extends object>(
    construction: NativeEntryConstruction,
    entry: Entry,
    companion: NativeEntryOwnerV1<Entry>,
  ): void;

  /**
   * Retain the first failure of an admitted partial construction, including `undefined`.
   * This method does not start close. Before `beginClose`, `drain` remains pending; after close has
   * begun, recording the first failure can settle it.
   * A repeated failure after the record is unacknowledged leaves the first cause unchanged.
   *
   * @param construction The partial construction returned by `consumeEntryCapability`.
   * @param reason The original constructor or association failure.
   * @returns Nothing. A repeated failure leaves the retained reason unchanged.
   * @throws {TypeError} If the construction is foreign or is not a retained partial record.
   */
  failEntryConstruction(construction: NativeEntryConstruction, reason: unknown): void;

  /**
   * Idempotently begin closing this module parent. This rejects new imports and request-use
   * admissions; an import, request use, or construction admitted before close remains joined.
   *
   * @returns Nothing. Synchronous entry and request-work failures are retained for `drain`.
   */
  beginClose(): void;

  /**
   * Return the parent's cached close promise without beginning close.
   * This source joins the admitted original entry import, route imports, successful and failed
   * request-session retirement, HTTP response/body work, entry cleanup, and registered native
   * Graph/provider lifetimes. Uncovered original work keeps drain fail-closed.
   *
   * @returns The cached close promise, which rejects while required work owners are unavailable.
   */
  drain(): Promise<void>;

  /**
   * Admit observation of this module instance's single original native entry import.
   * The fixed loader calls this immediately before invoking its captured `import()` expression.
   * An admitted import remains part of close even if its consumer stops waiting.
   *
   * @returns A one-use handle for observing the exact import promise or reporting a synchronous
   * import or observer failure.
   * @throws {TypeError} If close has begun or an import was already admitted.
   */
  beginEntryImport(): NativeEntryImportUseV1;

  /**
   * Admit one exact entry and Request pair before request dispatch. The parent refuses new
   * admissions after close begins and rejects overlapping reuse of the same Request object.
   * @param entry The actual entry associated with this module parent.
   * @param request The actual Request object about to be dispatched.
   * @param mode The immutable completion contract; native delivery is the default. Platform
   * handoff joins owned production and reader work without observing transport drain.
   * @returns The request's fixed response and native-body lifetime use.
   * @throws {TypeError} If the entry is foreign, the parent is closing, the mode is invalid,
   * or this Request already has an active use.
   */
  acquireHttpRequestUse(
    entry: object,
    request: Request,
    mode?: "native-delivery" | "platform-handoff",
  ): NativeHttpRequestUseV1;

  /**
   * Admit an actual entry and Request pair for ordinary Host.handle, whose response is not
   * completed by a native delivery adapter. Original response and body work is retained, then
   * retirement rejects because transport completion has no observed owner.
   * @param entry The actual entry associated with this module parent.
   * @param request The actual Request object about to be dispatched.
   * @returns The request's response and native-body lifetime use with delivery unacknowledged.
   * @throws {TypeError} If the entry is foreign, the parent is closing, or this Request already
   * has an active use.
   */
  acquireUnacknowledgedHttpRequestUse(entry: object, request: Request): NativeHttpRequestUseV1;

  /**
   * Claim the previously admitted exact entry and Request pair at the generated request entry.
   * Claims remain valid after parent close because their use was admitted before the fence.
   * @param entry The actual entry associated with this module parent.
   * @param request The same Request object admitted before dispatch.
   * @returns The existing one-use request lifetime handle.
   * @throws {TypeError} If no matching unclaimed use exists.
   */
  claimHttpRequestUse(entry: object, request: Request): NativeHttpRequestUseV1;

  /**
   * Issue one requestless static-build execution for this parent's associated entry.
   * The optional bootstrap is the actual Data binding for the Host session; absence selects no backend.
   */
  beginStaticBuildExecution(
    entry: object,
    dataBinding?: DataBindingBootstrap,
  ): BoundServerExecution;

  /** @internal Create a backend-free render child from an active same-entry provider job. */
  beginStaticRenderExecution(parent: ActualExecutionContext): BoundServerExecution;

  /** Acquire the one Host session lifetime bound to this execution child. */
  acquireExecutionServerRenderSessionLifetime(
    execution: BoundServerExecution,
  ): ServerRenderSessionLifetime;

  /** Issue a sibling requestless execution from an existing execution without copying a Request. */
  beginIndependentServerExecution(parentExecution: BoundServerExecution): BoundServerExecution;

  /** Run the fixed producer in this parent's captured async scope and return its original operation. */
  runServerExecution<Result extends NativeServerExecutionOperation>(
    execution: BoundServerExecution,
    producer: (context: ServerExecutionContext) => Result,
  ): Result;

  /** Return Runtime's actual context for the exact admitted execution. */
  actualExecutionContextFor(execution: BoundServerExecution): ActualExecutionContext;

  /** @internal Recheck the exact active provider job before new coordination IO. */
  assertCurrentProviderJobExecution(
    context: ActualExecutionContext,
    entry: object,
    configuration?: StaticProviderConfiguration,
    owner?: Owner<RuntimeServices>,
  ): void;

  /** @internal Validate one Data/static-cache association against an actual render Owner. */
  captureStaticCacheAssociation(
    context: ActualExecutionContext,
    owner: Owner<RuntimeServices>,
    association: StaticCacheAssociation | null,
  ): DataBindingEnvironment | undefined;

  /** @internal Recheck the original Owner, environment, and installed provider scope. */
  assertCurrentStaticCacheAssociation(
    context: ActualExecutionContext,
    owner: Owner<RuntimeServices>,
    association: StaticCacheAssociation | null,
    captured: DataBindingEnvironment | undefined,
  ): void;

  /** @internal Return the authenticated logical scope before generation Data setup. */
  staticCacheScopeFor(context: ActualExecutionContext): StaticCacheScope;

  /** @internal Return configured identity only from the exact active static-render child. */
  staticSelectionScopeFor(context: ActualExecutionContext): ActualStaticSelectionScopeV1;

  /** @internal Capture an explicit Data/cache association on this exact live request Owner. */
  captureRequestStaticCacheAssociation(
    context: ActualExecutionContext,
    owner: Owner<RuntimeServices>,
    association: StaticCacheAssociation | null,
  ): DataBindingEnvironment | undefined;

  /** @internal Recheck the Runtime-retained request association after asynchronous work. */
  assertCurrentRequestStaticCacheAssociation(
    context: ActualExecutionContext,
    owner: Owner<RuntimeServices>,
  ): void;

  /** @internal Invoke the captured private CF admission sender from this exact live request owner. */
  admitStaticGeneration(
    context: ActualExecutionContext,
    owner: Owner<RuntimeServices>,
    request: StaticGenerationAdmissionRequestV1,
  ): StaticGenerationAdmissionOperationV1;

  /** @internal Capture the prospective arrival of the exact live static request. */
  issueVisitorSelectedArrival(
    context: ActualExecutionContext,
    request: Request,
  ): SelectedArrivalWitness | undefined;

  /** @internal Bind this serving invocation to its original live visitor arrival. */
  bindVisitorSelectedServing(
    context: ActualExecutionContext,
    owner: Owner<RuntimeServices>,
    request: StaticGenerationAdmissionRequestV1,
    invocation: SelectedServingInvocation,
  ): SelectedServingWitness | undefined;

  /** @internal Invoke the installed visitor-only admission member using the original serving witness. */
  invokeCloudflareVisitorAdmission(
    context: ActualExecutionContext,
    owner: Owner<RuntimeServices>,
    request: StaticGenerationAdmissionRequestV1,
    invocation: SelectedServingInvocation,
    witness: SelectedServingWitness,
    comparison: object,
  ): StaticGenerationAdmissionOperationV1;

  /** @internal Resolve a live visitor dispatch only for its fixed installed driver. */
  readCloudflareVisitorDispatch(
    context: ActualExecutionContext,
    dispatch: SelectedVisitorDispatch,
  ):
    | {
        readonly owner: Owner<RuntimeServices>;
        readonly request: StaticGenerationAdmissionRequestV1;
        readonly originalObservation: PolicyInstant;
        readonly rawKeyBytes: Uint8Array;
        readonly comparison: object;
      }
    | undefined;

  /** @internal Serve only from a current authorized artifact set through the installed CF binding. */
  serveStaticRequest(
    context: ActualExecutionContext,
    owner: Owner<RuntimeServices>,
    method: "GET" | "HEAD",
    request: StaticGenerationAdmissionRequestV1,
    arrival: SelectedArrivalWitness | undefined,
  ): StaticServingOperationV1;

  /** Stop new uses for this execution while preserving already admitted native work. */
  closeExecutionAdmission(execution: BoundServerExecution): void;

  /** Start the physical child close after the actual producer closes its use horizon. */
  beginExecutionClose(execution: BoundServerExecution): void;

  /** Finish child admission and return its cached native retirement promise. */
  finishExecutionAdmission(execution: BoundServerExecution): Promise<void>;

  /** Retain the trusted configuration and actual driver before entry exposure. */
  issueConfiguredProviderInstallation(
    entry: object,
    moduleCustody: object,
    configuration: StaticProviderConfiguration,
    driver: ConfiguredProviderDriver,
  ): ConfiguredProviderInstallation;

  /** Admit a Cloudflare Worker's actual read-only provider commands at startup. */
  issueCloudflareWorkerReadProviderInstallation(
    entry: object,
    moduleCustody: object,
    configuration: StaticProviderConfiguration,
    driver: CloudflareWorkerReadProviderDriver,
  ): ConfiguredProviderInstallation;

  /** Bind one exact startup installation to its original entry and custody. */
  bindConfiguredProvider(
    entry: object,
    moduleCustody: object,
    installation: ConfiguredProviderInstallation,
  ): ServerBackendBinding;

  /** Bind the one Hosting-owned invalidation producer before this entry admits work. */
  registerScopedInvalidationProducer(
    entry: object,
    binding: ServerBackendBinding,
    producer: ScopedInvalidationProducer,
  ): void;

  /** Issue a provider job from the exact configured entry binding. */
  beginProviderJobExecution(entry: object, binding: ServerBackendBinding): BoundServerExecution;

  /** @internal Reserve the fixed private Cloudflare ingress and its one Host lifetime. */
  beginCloudflareStaticAdmissionJob(
    entry: object,
    binding: ServerBackendBinding,
    request: Request,
  ): { readonly execution: BoundServerExecution; readonly lifetime: ServerRenderSessionLifetime };

  /** Invoke one fixed provider command under its active authenticated frame. */
  invokeProviderOperation<K extends ProviderCommand>(
    context: ActualExecutionContext,
    command: K,
    input: ProviderInput<K>,
  ): OwnedProviderInvocation<K>;
  /**
   * Return the exact companion already associated with this entry and this module parent.
   * This method neither creates an association nor accepts a build-identity match as authority.
   * @typeParam Entry The server entry object's type.
   * @param entry The exact entry object supplied during completion.
   * @returns Its existing five-field companion.
   * @throws {TypeError} If the entry was not associated by this parent.
   */
  ownerForEntry<Entry extends object>(entry: Entry): NativeEntryOwnerV1<Entry>;
}

/** @internal One admitted observation of the original dynamic-import promise. */
export interface NativeEntryImportUseV1 {
  /**
   * Retain the exact promise returned by the native `import()` expression.
   *
   * @param original The original dynamic-import promise, before any race or wrapper.
   * @returns Nothing. Its fulfillment or rejection is observed without replacing the caller's
   * promise or error channel.
   * @throws The exact synchronous error if observing the original promise fails.
   * @throws {TypeError} If this handle was already used.
   */
  observe(original: Promise<unknown>): void;

  /**
   * Retain a synchronous import invocation or promise-observation failure, including `undefined`.
   *
   * @param reason The original synchronous failure.
   * @returns Nothing. Parent close retains this cause.
   * @throws {TypeError} If this handle was used with a different outcome or an original promise
   * was already observed.
   */
  fail(reason: unknown): void;
}

/**
 * @internal One admitted observation of an application route module import.
 * The fixed loader reserves this handle before invoking the original `import()` expression.
 */
export interface NativeApplicationImportUseV1 {
  /**
   * Retain the exact promise returned by the original route import.
   *
   * @param original The unwrapped Promise returned by the fixed route loader.
   * @returns Nothing. The parent observes this Promise without replacing the caller's result.
   * @throws The exact synchronous failure if the original cannot be observed.
   * @throws {TypeError} If this handle already received an outcome.
   */
  observe(original: Promise<unknown>): void;

  /**
   * Retain a synchronous import invocation failure, including `undefined`.
   *
   * @param reason The original thrown value.
   * @returns Nothing. The application drain rejects with the retained failure.
   * @throws {TypeError} If this handle already observed a different outcome.
   */
  fail(reason: unknown): void;
}

type NativeEntryStartupImportRole =
  | "request-input"
  | "plans"
  | "hosting-runtime"
  | "entries-importer"
  | "route"
  | "static-plans"
  | "hosting-static-runtime"
  | "static-data-binding";

interface NativeEntryStartupImports {
  start<T>(role: NativeEntryStartupImportRole, invoke: () => Promise<T>): Promise<T>;
}

interface EntryStartupImportRecord {
  readonly role: NativeEntryStartupImportRole;
  state: "invoking" | "observing" | "fulfilled" | "rejected" | "unacknowledged";
  original?: Promise<unknown>;
  failure?: { readonly reason: unknown };
}

type ConstructionState =
  | "issued"
  | "consumed"
  | "completing"
  | "associated"
  | "unacknowledged"
  | "cancelled";
type DrainState = "pending" | "fulfilled" | "rejected" | "unacknowledged";

interface EntryConstructionRecord {
  readonly parent: NativeModuleParent;
  readonly buildIdentity: string;
  readonly construction: NativeEntryConstruction;
  readonly cleanupFailures: unknown[];
  readonly startupImports: EntryStartupImportRecord[];
  startupImportsClosed: boolean;
  state: ConstructionState;
  constructionFailure?: { readonly reason: unknown };
  entry?: object;
  companion?: NativeEntryOwnerV1;
  beginEntryClose?: NativeEntryOwnerV1["beginClose"];
  entryDrain?: NativeEntryOwnerV1["drain"];
  originalDrain?: unknown;
  closeStarted: boolean;
  closeAttempting: boolean;
  drainState?: DrainState;
}

type EntryImportState = "admitted" | "observing" | "fulfilled" | "rejected" | "unacknowledged";

interface EntryImportRecord {
  readonly parent: NativeModuleParent;
  state: EntryImportState;
  original?: Promise<unknown>;
  outcome?: { readonly reason: unknown };
}

type NativeApplicationImportState =
  | "admitted"
  | "observing"
  | "fulfilled"
  | "rejected"
  | "unacknowledged";

interface NativeApplicationImportRecord {
  readonly parent: NativeModuleParent;
  entry?: object;
  reservation?: PhysicalNativeRequestLifetime;
  execution?: PhysicalNativeExecutionLifetime;
  readonly routeId: string;
  state: NativeApplicationImportState;
  original?: Promise<unknown>;
  outcome?: { readonly reason: unknown };
  fulfillmentObserver?: (namespace: unknown) => void;
  observationFailure?: (reason: unknown) => void;
}

type NativeRequestImportThunk = () => Promise<unknown>;
type NativeRequestImportView = "page" | "not-found";
type NativeHostSealV1 = <T extends object>(value: T) => T;

interface NativeRequestImportWitnessSiteV1 {
  readonly routeId: string;
  readonly view: "page";
  readonly sourceFilename: string;
  readonly sourceDigest: string;
  readonly sourceSpan: { readonly start: number; readonly end: number };
  readonly componentId: string;
  readonly ownerParameterIndex: 0;
  readonly literalSpecifier: string;
  readonly descriptorExport: string;
  readonly carrierIndex: number;
  readonly compositionArtifact: string;
  readonly compositionExport: string;
}

interface NativeRequestImportWitnessV1 {
  readonly version: 1;
  readonly sites: readonly NativeRequestImportWitnessSiteV1[];
}

interface NativeRequestImportAdmissionRecord {
  readonly closureBindings: ClosedClosureBindingsV1;
  readonly witness: NativeRequestImportWitnessV1;
  readonly hostSeal: NativeHostSealV1;
  entry?: object;
  manifest?: RouteManifest;
  loadComposition?: (routeId: string, view?: NativeRequestImportView) => Promise<unknown>;
}

interface NativeRequestImportHostBindingRecord {
  readonly host: object;
  readonly entry: object;
  readonly runtime: NativeModuleRuntimeV1;
  readonly mount: object;
  readonly pathname: string;
}

interface NativeRequestImportIssuedThunkRecord {
  readonly witness: NativeRequestImportWitnessSiteV1;
  readonly namespace: object;
  readonly descriptors: readonly unknown[];
}

interface NativeRequestCompositionLoadRecord {
  readonly routeId: string;
  readonly view: NativeRequestImportView;
  state: "invoking" | "observing" | "fulfilled" | "rejected" | "unacknowledged";
  original?: Promise<unknown>;
  failure?: { readonly reason: unknown };
}

interface NativeRequestImportUseRecord {
  readonly parent: NativeModuleParent;
  readonly entry: object;
  readonly request: Request;
  readonly use: NativeHttpRequestUseV1;
  readonly lifetime: PhysicalNativeRequestLifetime;
  readonly issuedThunks: WeakMap<NativeRequestImportThunk, NativeRequestImportIssuedThunkRecord>;
  hostBinding?: NativeRequestImportHostBindingRecord;
  compositionLoad?: NativeRequestCompositionLoadRecord;
}

interface NativeRequestCompositionLoadUseV1 {
  readonly original: Promise<unknown>;
  assertReady(): void;
}

interface NativeRequestCompositionSessionV1 {
  loadComposition(
    routeId: string,
    view: NativeRequestImportView,
    contextMountPath: string,
  ): NativeRequestCompositionLoadUseV1;
}

type NativeRequestImportUseBindingV1 = (use: NativeHttpRequestUseV1, request: Request) => void;

type NativeRequestImportHostAdmissionV1 = (
  host: object,
  entry: object,
  runtime: NativeModuleRuntimeV1,
  mount: object,
) => NativeRequestImportUseBindingV1;

function requestImportDataFields(
  value: unknown,
  allowed: readonly string[],
  label: string,
  exact = true,
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || requestImportArrayIsArray(value))
    throw new RequestImportTypeError(`${label} must be an own-data record`);

  const keys = requestImportReflectOwnKeys(value);

  if ((exact && keys.length !== allowed.length) || (!exact && keys.length > allowed.length))
    throw new RequestImportTypeError(`${label} has an invalid field set`);

  const fields = requestImportObjectCreate(null) as Record<string, unknown>;

  for (let index = 0; index < keys.length; index++) {
    const key = keys[index];

    if (typeof key !== "string")
      throw new RequestImportTypeError(`${label} contains a symbol field`);

    let permitted = false;

    for (let candidate = 0; candidate < allowed.length; candidate++) {
      if (allowed[candidate] === key) {
        permitted = true;

        break;
      }
    }

    if (!permitted) throw new RequestImportTypeError(`${label} contains an unsupported field`);

    const descriptor = requestImportObjectGetOwnPropertyDescriptor(value, key);

    if (!descriptor || !("value" in descriptor))
      throw new RequestImportTypeError(`${label} contains an accessor field`);

    requestImportObjectDefineProperty(fields, key, {
      value: descriptor.value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }

  return fields;
}

function requestImportArrayValues(value: unknown, label: string): unknown[] {
  if (!requestImportArrayIsArray(value))
    throw new RequestImportTypeError(`${label} must be an array`);

  const keys = requestImportReflectOwnKeys(value);
  const lengthDescriptor = requestImportObjectGetOwnPropertyDescriptor(value, "length");
  const length = lengthDescriptor?.value;

  if (
    !lengthDescriptor ||
    !("value" in lengthDescriptor) ||
    !requestImportNumberIsSafeInteger(length) ||
    length < 0 ||
    keys.length !== length + 1 ||
    keys[length] !== "length"
  )
    throw new RequestImportTypeError(`${label} must be a dense array`);

  const values: unknown[] = [];

  for (let index = 0; index < length; index++) {
    const key = `${index}`;
    const descriptor = requestImportObjectGetOwnPropertyDescriptor(value, key);

    if (
      keys[index] !== key ||
      !descriptor ||
      !("value" in descriptor) ||
      descriptor.enumerable !== true
    )
      throw new RequestImportTypeError(`${label} must contain dense own-data entries`);

    requestImportObjectDefineProperty(values, key, {
      value: descriptor.value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }

  return values;
}

function requestImportString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0)
    throw new RequestImportTypeError(`${label} must be a nonempty string`);

  return value;
}

function requestImportRelativePath(value: string, label: string): void {
  if (value[0] === "/" || (value.length >= 2 && value[1] === ":"))
    throw new RequestImportTypeError(`${label} is not a canonical relative path`);

  let segmentStart = 0;

  for (let index = 0; index <= value.length; index++) {
    if (index < value.length && value[index] !== "/") {
      if (value[index] === "\\" || value[index] === "\0")
        throw new RequestImportTypeError(`${label} is not a canonical relative path`);

      continue;
    }

    const length = index - segmentStart;
    const dot = length === 1 && value[segmentStart] === ".";
    const dotDot = length === 2 && value[segmentStart] === "." && value[segmentStart + 1] === ".";

    if (length === 0 || dot || dotDot)
      throw new RequestImportTypeError(`${label} is not a canonical relative path`);

    segmentStart = index + 1;
  }
}

function requestImportDigest(value: string, label: string): void {
  if (
    value.length !== 71 ||
    value[0] !== "s" ||
    value[1] !== "h" ||
    value[2] !== "a" ||
    value[3] !== "2" ||
    value[4] !== "5" ||
    value[5] !== "6" ||
    value[6] !== "-"
  )
    throw new RequestImportTypeError(`${label} must be a full SHA-256 digest`);

  for (let index = 7; index < value.length; index++) {
    const character = value[index]!;

    if (!((character >= "0" && character <= "9") || (character >= "a" && character <= "f")))
      throw new RequestImportTypeError(`${label} must be a lowercase SHA-256 digest`);
  }
}

function compareNativeRequestImportSites(
  left: NativeRequestImportWitnessSiteV1,
  right: NativeRequestImportWitnessSiteV1,
): number {
  if (left.routeId < right.routeId) return -1;
  if (left.routeId > right.routeId) return 1;
  if (left.view < right.view) return -1;
  if (left.view > right.view) return 1;
  if (left.sourceFilename < right.sourceFilename) return -1;
  if (left.sourceFilename > right.sourceFilename) return 1;

  return (
    left.sourceSpan.start - right.sourceSpan.start || left.sourceSpan.end - right.sourceSpan.end
  );
}

function snapshotNativeRequestImportWitness(value: unknown): NativeRequestImportWitnessV1 {
  const fields = requestImportDataFields(value, ["version", "sites"], "request-import witness");

  if (fields.version !== 1 || !requestImportObjectIsFrozen(value))
    throw new RequestImportTypeError(
      "The request-import witness must be a frozen version-1 record",
    );

  const inputSites = fields.sites;

  if (!requestImportObjectIsFrozen(inputSites))
    throw new RequestImportTypeError("The request-import witness sites must be frozen");

  const siteValues = requestImportArrayValues(inputSites, "request-import witness sites");

  if (siteValues.length === 0)
    throw new RequestImportTypeError("The request-import witness must contain a selected site");

  const sites: NativeRequestImportWitnessSiteV1[] = [];

  for (let index = 0; index < siteValues.length; index++) {
    const label = `request-import witness site ${index}`;
    const row = requestImportDataFields(
      siteValues[index],
      [
        "routeId",
        "view",
        "sourceFilename",
        "sourceDigest",
        "sourceSpan",
        "componentId",
        "ownerParameterIndex",
        "literalSpecifier",
        "descriptorExport",
        "carrierIndex",
        "compositionArtifact",
        "compositionExport",
      ],
      label,
    );

    if (!requestImportObjectIsFrozen(siteValues[index]))
      throw new RequestImportTypeError(`${label} must be frozen`);

    const span = requestImportDataFields(row.sourceSpan, ["start", "end"], `${label} source span`);
    const start = span.start;
    const end = span.end;
    const carrierIndex = row.carrierIndex;

    if (
      row.view !== "page" ||
      row.ownerParameterIndex !== 0 ||
      typeof start !== "number" ||
      !requestImportNumberIsSafeInteger(start) ||
      start < 0 ||
      typeof end !== "number" ||
      !requestImportNumberIsSafeInteger(end) ||
      end <= start ||
      typeof carrierIndex !== "number" ||
      !requestImportNumberIsSafeInteger(carrierIndex) ||
      carrierIndex < 0
    )
      throw new RequestImportTypeError(
        `${label} has an invalid Owner, span, view or carrier index`,
      );

    if (!requestImportObjectIsFrozen(row.sourceSpan))
      throw new RequestImportTypeError(`${label} source span must be frozen`);

    const routeId = requestImportString(row.routeId, `${label} route ID`);
    const sourceFilename = requestImportString(row.sourceFilename, `${label} source filename`);
    const sourceDigest = requestImportString(row.sourceDigest, `${label} source digest`);
    const componentId = requestImportString(row.componentId, `${label} component ID`);
    const literalSpecifier = requestImportString(
      row.literalSpecifier,
      `${label} literal specifier`,
    );
    const descriptorExport = requestImportString(
      row.descriptorExport,
      `${label} descriptor export`,
    );
    const compositionArtifact = requestImportString(
      row.compositionArtifact,
      `${label} composition artifact`,
    );
    const compositionExport = requestImportString(
      row.compositionExport,
      `${label} composition export`,
    );

    requestImportRelativePath(sourceFilename, `${label} source filename`);
    requestImportDigest(sourceDigest, `${label} source digest`);
    requestImportRelativePath(compositionArtifact, `${label} composition artifact`);

    if (compositionExport === "then")
      throw new RequestImportTypeError(`${label} cannot use the composition then export`);

    const site: NativeRequestImportWitnessSiteV1 = requestImportObjectFreeze({
      routeId,
      view: "page",
      sourceFilename,
      sourceDigest,
      sourceSpan: requestImportObjectFreeze({ start, end }),
      componentId,
      ownerParameterIndex: 0,
      literalSpecifier,
      descriptorExport,
      carrierIndex,
      compositionArtifact,
      compositionExport,
    });

    if (index > 0 && compareNativeRequestImportSites(sites[index - 1]!, site) >= 0)
      throw new RequestImportTypeError("Request-import witness sites are not uniquely ordered");

    for (let previous = 0; previous < sites.length; previous++) {
      const earlier = sites[previous]!;
      const sameComposition =
        earlier.compositionArtifact === site.compositionArtifact &&
        earlier.compositionExport === site.compositionExport;
      const sameCarrier = sameComposition && earlier.carrierIndex === site.carrierIndex;

      if (
        sameComposition &&
        (earlier.sourceFilename !== site.sourceFilename ||
          earlier.sourceDigest !== site.sourceDigest ||
          earlier.descriptorExport !== site.descriptorExport)
      )
        throw new RequestImportTypeError("A composition export aliases different descriptors");

      if (
        sameCarrier &&
        (earlier.sourceFilename !== site.sourceFilename ||
          earlier.sourceDigest !== site.sourceDigest ||
          earlier.sourceSpan.start !== site.sourceSpan.start ||
          earlier.sourceSpan.end !== site.sourceSpan.end ||
          earlier.componentId !== site.componentId ||
          earlier.literalSpecifier !== site.literalSpecifier)
      )
        throw new RequestImportTypeError("A carrier index aliases different source sites");
    }

    requestImportObjectDefineProperty(sites, `${index}`, {
      value: site,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }

  return requestImportObjectFreeze({ version: 1, sites: requestImportObjectFreeze(sites) });
}

function requestImportWeakMapRead<Key extends object, Value>(
  map: WeakMap<Key, Value>,
  key: Key,
): Value | undefined {
  return nativeReflectApply(requestImportWeakMapGet, map, [key]) as Value | undefined;
}

function requestImportWeakMapWrite<Key extends object, Value>(
  map: WeakMap<Key, Value>,
  key: Key,
  value: Value,
): void {
  nativeReflectApply(requestImportWeakMapSet, map, [key, value]);
}

function requestImportWeakSetAddValue(set: WeakSet<object>, value: object): void {
  nativeReflectApply(requestImportWeakSetAdd, set, [value]);
}

function requestImportWeakSetDeleteValue(set: WeakSet<object>, value: object): void {
  nativeReflectApply(requestImportWeakSetDelete, set, [value]);
}

function requestImportWeakSetHasValue(set: WeakSet<object>, value: object): boolean {
  return nativeReflectApply(requestImportWeakSetHas, set, [value]) as boolean;
}

function snapshotRequestImportRouteManifest(value: unknown): RouteManifest {
  const rootFields = requestImportDataFields(value, ["root", "routes"], "request manifest");
  const nodeCopies = new NativeRequestImportWeakMap<object, Partial<RouteNode>>();
  const visiting = new NativeRequestImportWeakSet<object>();

  const snapshotSegment = (value: unknown): RouteSegment => {
    const fields = requestImportDataFields(value, ["kind", "value"], "request manifest segment");
    const kind = fields.kind;
    const segmentValue = requestImportString(fields.value, "request manifest segment value");

    if (
      kind !== "static" &&
      kind !== "param" &&
      kind !== "optional" &&
      kind !== "rest" &&
      kind !== "optional-rest"
    )
      throw new RequestImportTypeError("A request manifest segment has an invalid kind");

    return requestImportObjectFreeze({ kind, value: segmentValue });
  };

  const snapshotFiles = (value: unknown): RouteFiles => {
    const fields = requestImportDataFields(
      value,
      ["page", "layout", "loading", "error", "notFound", "route"],
      "request manifest files",
      false,
    );
    const files = requestImportObjectCreate(null) as Record<string, string>;
    const keys = requestImportReflectOwnKeys(fields);

    for (let index = 0; index < keys.length; index++) {
      const key = keys[index];

      if (typeof key !== "string")
        throw new RequestImportTypeError("Request manifest files contain a symbol field");

      const file = requestImportString(fields[key], `request manifest file ${key}`);

      requestImportObjectDefineProperty(files, key, {
        value: file,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }

    return requestImportObjectFreeze(files) as RouteFiles;
  };

  const snapshotNode = (value: unknown): RouteNode => {
    if (value === null || typeof value !== "object" || requestImportArrayIsArray(value))
      throw new RequestImportTypeError("A request manifest route node must be an object");

    const original = value as object;
    const existing = requestImportWeakMapRead(nodeCopies, original);

    if (existing) {
      if (requestImportWeakSetHasValue(visiting, original))
        throw new RequestImportTypeError("A request manifest cannot contain a route cycle");

      // A visiting snapshot is never exposed before its five fields are defined.
      return existing as RouteNode;
    }

    const fields = requestImportDataFields(
      original,
      ["id", "pattern", "segments", "files", "children"],
      "request manifest route node",
    );
    const id = requestImportString(fields.id, "request manifest route ID");
    const pattern = requestImportString(fields.pattern, "request manifest route pattern");
    const segmentValues = requestImportArrayValues(fields.segments, "request manifest segments");
    const childValues = requestImportArrayValues(fields.children, "request manifest children");
    const node = requestImportObjectCreate(null) as Partial<RouteNode>;

    requestImportWeakMapWrite(nodeCopies, original, node);
    requestImportWeakSetAddValue(visiting, original);

    const segments: RouteSegment[] = [];

    for (let index = 0; index < segmentValues.length; index++) {
      requestImportObjectDefineProperty(segments, `${index}`, {
        value: snapshotSegment(segmentValues[index]),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }

    const children: RouteNode[] = [];

    for (let index = 0; index < childValues.length; index++) {
      requestImportObjectDefineProperty(children, `${index}`, {
        value: snapshotNode(childValues[index]),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }

    requestImportObjectDefineProperty(node, "id", {
      value: id,
      enumerable: true,
      writable: true,
      configurable: true,
    });
    requestImportObjectDefineProperty(node, "pattern", {
      value: pattern,
      enumerable: true,
      writable: true,
      configurable: true,
    });
    requestImportObjectDefineProperty(node, "segments", {
      value: requestImportObjectFreeze(segments),
      enumerable: true,
      writable: true,
      configurable: true,
    });
    requestImportObjectDefineProperty(node, "files", {
      value: snapshotFiles(fields.files),
      enumerable: true,
      writable: true,
      configurable: true,
    });
    requestImportObjectDefineProperty(node, "children", {
      value: requestImportObjectFreeze(children),
      enumerable: true,
      writable: true,
      configurable: true,
    });

    requestImportWeakSetDeleteValue(visiting, original);

    return requestImportObjectFreeze(node) as RouteNode;
  };

  const root = snapshotNode(rootFields.root);
  const routeValues = requestImportArrayValues(rootFields.routes, "request manifest routes");
  const routes: RouteNode[] = [];

  for (let index = 0; index < routeValues.length; index++) {
    const route = routeValues[index];

    if (route === null || typeof route !== "object" || requestImportArrayIsArray(route))
      throw new RequestImportTypeError("A request manifest route must be an object");

    const copied = requestImportWeakMapRead(nodeCopies, route);

    if (!copied)
      throw new RequestImportTypeError("A request manifest route is absent from its root tree");

    for (let previous = 0; previous < routes.length; previous++) {
      if (routes[previous] === copied)
        throw new RequestImportTypeError("A request manifest contains a duplicate route");
    }

    requestImportObjectDefineProperty(routes, `${index}`, {
      value: copied,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }

  return requestImportObjectFreeze({
    root,
    routes: requestImportObjectFreeze(routes),
  });
}

function requestImportHostMountPathname(value: unknown): string {
  if (
    value === null ||
    typeof value !== "object" ||
    requestImportArrayIsArray(value) ||
    !requestImportObjectIsFrozen(value)
  )
    throw new RequestImportTypeError("The request-import mount must be frozen data");

  const keys = requestImportReflectOwnKeys(value);

  if (
    keys.length !== 2 ||
    !(
      (keys[0] === "pathname" && keys[1] === "assetPath") ||
      (keys[0] === "assetPath" && keys[1] === "pathname")
    )
  )
    throw new RequestImportTypeError("The request-import mount has an invalid field set");

  const pathnameDescriptor = requestImportObjectGetOwnPropertyDescriptor(value, "pathname");
  const assetPathDescriptor = requestImportObjectGetOwnPropertyDescriptor(value, "assetPath");

  if (
    !pathnameDescriptor ||
    !("value" in pathnameDescriptor) ||
    pathnameDescriptor.enumerable !== true ||
    pathnameDescriptor.writable !== false ||
    pathnameDescriptor.configurable !== false ||
    !assetPathDescriptor ||
    !("value" in assetPathDescriptor) ||
    assetPathDescriptor.enumerable !== true ||
    assetPathDescriptor.writable !== false ||
    assetPathDescriptor.configurable !== false ||
    typeof pathnameDescriptor.value !== "string" ||
    typeof assetPathDescriptor.value !== "string"
  )
    throw new RequestImportTypeError("The request-import mount fields must be immutable data");

  const pathname = pathnameDescriptor.value;
  const expectedAssetPath = `${pathname === "/" ? "" : pathname}/_hesperia`;
  let hasForbiddenCharacter = false;

  for (let index = 0; index < pathname.length; index++) {
    const character = pathname[index];

    if (character === "\\" || character === "\0" || character === "?" || character === "#") {
      hasForbiddenCharacter = true;

      break;
    }
  }

  if (
    pathname[0] !== "/" ||
    (pathname !== "/" && pathname[pathname.length - 1] === "/") ||
    hasForbiddenCharacter ||
    assetPathDescriptor.value !== expectedAssetPath
  )
    throw new RequestImportTypeError("The request-import mount pathname is not canonical");

  return pathname;
}

interface NativeApplicationImportFailureRecord {
  readonly routeId: string;
  readonly outcome: { readonly reason: unknown };
  readonly original?: Promise<unknown>;
}

type RequestSessionOperationState =
  | "invoking"
  | "pending"
  | "fulfilled"
  | "rejected"
  | "unacknowledged";

type ExecutionSourceKind = "request" | "static-build" | "provider-job";
type ExecutionKind =
  | "request"
  | "static-build"
  | "provider-job"
  | "server-operation"
  | "static-render";
type BackendSelection =
  | { readonly kind: "none" }
  | { readonly kind: "configured"; readonly binding: ServerBackendBinding };

const boundServerExecutionKey: unique symbol = Symbol("bound server execution");
const serverScopeKey: unique symbol = Symbol("server execution scope");
const actualExecutionContextKey: unique symbol = Symbol("actual execution context");
const executionUseKey: unique symbol = Symbol("server execution use");
const actualProducerContextKey: unique symbol = Symbol("actual producer context");
const providerCleanupKey: unique symbol = Symbol("provider cleanup token");

export type BoundServerExecution = object & { readonly [boundServerExecutionKey]: never };
export type ServerScopeHandle = object & { readonly [serverScopeKey]: never };

export interface ActualExecutionContext {
  readonly [actualExecutionContextKey]: never;
  readonly binding: ServerBackendBinding | undefined;
  readonly scope: ServerScopeHandle;
  readonly execution: BoundServerExecution;
}

declare const selectedArrivalWitnessKey: unique symbol;
/** @internal Identity of one actual request's prospective static regeneration arrival. */
export type SelectedArrivalWitness = object & { readonly [selectedArrivalWitnessKey]: never };

declare const selectedServingInvocationKey: unique symbol;
type SelectedServingInvocation = object & { readonly [selectedServingInvocationKey]: never };
declare const selectedServingWitnessKey: unique symbol;
type SelectedServingWitness = object & { readonly [selectedServingWitnessKey]: never };
declare const selectedVisitorDispatchKey: unique symbol;
type SelectedVisitorDispatch = object & { readonly [selectedVisitorDispatchKey]: never };

/** @internal Capture the unkeyed identity used by actual static submissions. */
export function captureUnkeyedStaticSubmissionIdentity(): Uint8Array {
  const bytes = new Uint8Array(33);

  bytes[0] = 255;
  globalThis.crypto.getRandomValues(bytes.subarray(1));
  return bytes;
}

function selectedSubmissionKey(
  scopeKey: string,
  revision: string,
  identity: Uint8Array,
): Uint8Array {
  const encoder = new TextEncoder();
  const parts = [
    encoder.encode("hesperia:selected-regeneration:submission:v1"),
    encoder.encode(scopeKey),
    encoder.encode(revision),
    identity,
  ];
  const total = parts.reduce((size, part) => size + 4 + part.byteLength, 0);

  if (!Number.isSafeInteger(total) || parts.some((part) => part.byteLength > 0xffffffff))
    throw new RangeError("Selected submission identity is too large");

  const bytes = new Uint8Array(total);
  const view = new DataView(bytes.buffer);
  let offset = 0;

  for (const part of parts) {
    view.setUint32(offset, part.byteLength);
    offset += 4;
    bytes.set(part, offset);
    offset += part.byteLength;
  }

  return bytes;
}

/** @internal Facts from one live configured request; these values grant no provider authority. */
export interface ActualConfiguredStaticScope {
  readonly configuration: StaticProviderConfiguration;
  readonly dataSecurityKind: "unbound" | "none" | "partition";
}

/** @internal Safe configured V3 identity projection; provider resources stay inside Runtime. */
export interface ActualStaticSelectionScopeV1 {
  readonly kind: "configured";
  readonly scopeKey: string;
  readonly configuration: {
    readonly applicationId: string;
    readonly publicationId: string;
    readonly partitionId: string;
    readonly publicationRevision: string;
  };
  readonly partition: { readonly partitionId: string };
}

interface RequestStaticCacheAssociationRecord {
  readonly association: StaticCacheAssociation | null;
  readonly environment: DataBindingEnvironment | undefined;
}

function staticCacheFields(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("A static-cache association requires own data fields");

  const fields: Record<string, unknown> = Object.create(null);

  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (
      typeof key !== "string" ||
      !allowed.includes(key) ||
      !descriptor ||
      !("value" in descriptor)
    )
      throw new TypeError("A static-cache association contains an unsupported field or accessor");

    Object.defineProperty(fields, key, { value: descriptor.value, enumerable: true });
  }

  return fields;
}

function snapshotStaticCacheAssociation(
  value: StaticCacheAssociation | null,
): StaticCacheAssociation | null {
  if (value === null) return null;

  const fields = staticCacheFields(value, ["application", "security", "scope"]);
  const securityFields = staticCacheFields(fields.security, ["kind", "partition"]);
  let security: DataSecurity;

  if (securityFields.kind === "none" && !Object.hasOwn(securityFields, "partition")) {
    security = Object.freeze({ kind: "none" });
  } else if (
    securityFields.kind === "partition" &&
    Object.hasOwn(securityFields, "partition") &&
    securityFields.partition !== null &&
    typeof securityFields.partition === "object"
  ) {
    security = Object.freeze({
      kind: "partition",
      partition: securityFields.partition as DataSecurityPartition,
    });
  } else {
    throw new TypeError("A static-cache association requires explicit none or partition security");
  }

  const scopeFields = staticCacheFields(fields.scope, [
    "applicationId",
    "publicationId",
    "partitionId",
  ]);

  for (const key of ["applicationId", "publicationId", "partitionId"] as const)
    if (typeof scopeFields[key] !== "string" || scopeFields[key].length === 0)
      throw new TypeError("A static-cache association requires nonempty logical scope identifiers");

  return Object.freeze({
    application: fields.application as DataApplication,
    security,
    scope: Object.freeze({
      applicationId: scopeFields.applicationId as string,
      publicationId: scopeFields.publicationId as string,
      partitionId: scopeFields.partitionId as string,
    }),
  });
}

export interface ServerExecutionContext {
  readonly execution: BoundServerExecution;
  readonly scope: ServerScopeHandle;
  readonly actual: ActualExecutionContext;
  readonly policyContext: ServerPolicyExecutionContext;
  bindHostOwner(owner: Owner<RuntimeServices>): void;
  bindDataIdentity(
    owner: Owner<RuntimeServices>,
    application: DataApplication | undefined,
    security: DataSecurity | undefined,
  ): void;
  beginApplicationImport(entry: object, routeId: string): NativeApplicationImportUseV1;
}

interface NativeExecutionFrameBase {
  readonly parent: NativeModuleParent;
  readonly entry: object;
  readonly custody: object;
  readonly execution: BoundServerExecution;
  readonly scope: ServerScopeHandle;
  readonly actual: ActualExecutionContext;
  readonly producer: ActualProducerContext;
}

type NativeExecutionFrame =
  | (NativeExecutionFrameBase & {
      readonly sourceKind: "request";
      readonly executionKind: "request";
      readonly nativeLifetime: PhysicalNativeRequestLifetime;
      readonly request: Request;
      readonly requestUse: NativeHttpRequestUseV1;
      readonly backend: BackendSelection;
    })
  | (NativeExecutionFrameBase & {
      readonly sourceKind: "static-build";
      readonly executionKind: "static-build";
      readonly nativeLifetime: PhysicalNativeExecutionLifetime;
      readonly backend: { readonly kind: "none" };
    })
  | (NativeExecutionFrameBase & {
      readonly sourceKind: "provider-job";
      readonly executionKind: "static-render";
      readonly nativeLifetime: PhysicalNativeExecutionLifetime;
      readonly backend: { readonly kind: "none" };
    })
  | (NativeExecutionFrameBase & {
      readonly sourceKind: "provider-job";
      readonly executionKind: "provider-job";
      readonly nativeLifetime: PhysicalNativeExecutionLifetime;
      readonly backend: { readonly kind: "configured"; readonly binding: ServerBackendBinding };
    })
  | (NativeExecutionFrameBase & {
      readonly sourceKind: "request" | "provider-job";
      readonly executionKind: "server-operation";
      readonly nativeLifetime: PhysicalNativeExecutionLifetime;
      readonly backend: { readonly kind: "configured"; readonly binding: ServerBackendBinding };
    });

interface ActualProducerContextRecord {
  readonly context: ActualProducerContext;
  readonly execution: BoundServerExecution;
  readonly kind: ExecutionKind;
  readonly frame: NativeExecutionFrame;
  admission: "open" | "closed";
}

type ProviderResourceState = "open" | "cleaning" | "released" | "failed" | "unacknowledged";
type ProviderCommandState =
  | "reserved"
  | "invoking"
  | "pending"
  | "fulfilled"
  | "rejected"
  | "invocation-failed"
  | "unacknowledged";

interface ProviderResourceRecord {
  readonly use: ProviderOperationUseRecord;
  readonly token: ProviderCleanupToken;
  readonly resource: ProviderBodyResource;
  readonly reader: ProviderBodyReader;
  state: ProviderResourceState;
  ownerState: "unhanded" | "starting" | "handed-off";
  handoffConstructionActive: boolean;
  handoffAssigned: boolean;
  readCompletion: "pending" | "eof" | "cancelled" | "unacknowledged";
  consumerOriginal?: Promise<ProviderBodyOutcome>;
  consumerState: "missing" | "pending" | "fulfilled" | "rejected" | "unacknowledged";
  cancelState: "not-started" | "pending" | "fulfilled" | "rejected" | "unacknowledged";
  lockRelease: "not-started" | "released" | "failed";
  lockReleaseAttempting: boolean;
  handoffFailed: boolean;
  cleanupOriginal?: Promise<void>;
  cleanupRequested?: { readonly reason: unknown };
  failure?: { readonly reason: unknown };
  observerFailure?: { readonly reason: unknown };
}

interface ProviderOperationUseRecord {
  readonly parent: NativeModuleParent;
  readonly execution: NativeExecutionRecord;
  readonly actual: ActualExecutionContext;
  readonly handle: ProviderOperationUse<ProviderCommand>;
  readonly command: ProviderCommand;
  readonly commandInput: unknown;
  readonly driver: object;
  readonly physicalWork: PhysicalNativeWork | undefined;
  readonly retired: Promise<void>;
  readonly resolveRetired: () => void;
  readonly rejectRetired: (reason: unknown) => void;
  readonly resources: Set<ProviderResourceRecord>;
  readonly cleanupFailures: unknown[];
  state: ProviderCommandState;
  commandAdmission: "open" | "closed";
  cleanupAdmission: "open" | "closed";
  commandOriginal?: Promise<unknown>;
  commandFulfillment?: { readonly value: unknown };
  invocationFailure?: { readonly reason: unknown };
  observerFailure?: { readonly reason: unknown };
  retirementState: "pending" | "fulfilled" | "rejected" | "unacknowledged";
}

interface NativeServerExecutionRecord {
  readonly parent: NativeModuleParent;
  readonly entry: object;
  readonly custody: object;
  readonly sourceKind: "request" | "static-build" | "provider-job";
  readonly executionKind: "static-build" | "provider-job" | "server-operation" | "static-render";
  readonly scope: ServerScopeHandle;
  readonly actual: ActualExecutionContext;
  readonly policyContext: ServerPolicyExecutionContext;
  readonly backend: BackendSelection;
  readonly associationBinding?: ServerBackendBinding;
  readonly associationParentExecution?: BoundServerExecution;
  readonly dataBinding?: DataBindingBootstrap;
  readonly nativeLifetime: PhysicalNativeExecutionLifetime;
  readonly nativeUse: NativeExecutionProducerUseV1;
  readonly ingressOwnerRequired: boolean;
  readonly uses: Set<ProviderOperationUseRecord>;
  state: "admitted" | "running" | "closing" | "finished" | "unacknowledged";
  admissionClosed: boolean;
  closeStarted: boolean;
  settlementState: "missing" | "pending" | "fulfilled" | "rejected" | "unacknowledged";
  operationRetirementState: "missing" | "pending" | "fulfilled" | "rejected" | "unacknowledged";
  nativeRetirementState: "pending" | "fulfilled" | "rejected" | "unacknowledged";
  producer?: ActualProducerContextRecord;
  frame?: NativeExecutionFrame;
  sessionLifetime?: ServerRenderSessionLifetime;
  operation?: NativeServerExecutionOperation;
  settled?: Promise<unknown>;
  retired?: Promise<void>;
  failure?: { readonly reason: unknown };
  operationRetirementFailure?: { readonly reason: unknown };
  nativeRetirementFailure?: { readonly reason: unknown };
  shutdownFailure?: { readonly reason: unknown };
  observerFailure?: { readonly reason: unknown };
  nativeAdmissionFinished: boolean;
}

interface NativeRequestExecutionRecord {
  readonly parent: NativeModuleParent;
  readonly entry: object;
  readonly custody: object;
  readonly sourceKind: "request";
  readonly executionKind: "request";
  readonly scope: ServerScopeHandle;
  readonly actual: ActualExecutionContext;
  readonly policyContext: ServerRequestExecutionContext;
  readonly backend: BackendSelection;
  readonly nativeLifetime: PhysicalNativeRequestLifetime;
  readonly request: Request;
  readonly requestUse: NativeHttpRequestUseV1;
  readonly carrier: PhysicalNativeRequestLifetime;
  readonly uses: Set<ProviderOperationUseRecord>;
  readonly admittedBeforeClose: boolean;
  emptyResponseStarted?: boolean;
  staticCacheAssociation?: RequestStaticCacheAssociationRecord;
  selectedArrivalAttempted?: boolean;
  selectedArrival?: {
    readonly witness: SelectedArrivalWitness;
    readonly originalObservation: PolicyInstant;
    readonly rawKeyBytes: Uint8Array;
    readonly resources: object;
  };
  producer?: ActualProducerContextRecord;
  frame?: NativeExecutionFrame;
  state: "running" | "closing" | "finished" | "unacknowledged";
  admissionClosed: boolean;
  settled?: Promise<unknown>;
  settlementState?: "pending" | "fulfilled" | "rejected";
  retired?: Promise<void>;
  failure?: { readonly reason: unknown };
  observerFailure?: { readonly reason: unknown };
}

type NativeExecutionRecord = NativeServerExecutionRecord | NativeRequestExecutionRecord;

const entryCapabilities = new WeakMap<object, EntryConstructionRecord>();
const entryConstructions = new WeakMap<NativeEntryConstruction, EntryConstructionRecord>();
const entryAssociations = new WeakMap<object, EntryConstructionRecord>();
const moduleCustodies = new WeakMap<object, NativeModuleParent>();
const boundServerExecutions = new WeakMap<BoundServerExecution, NativeExecutionRecord>();
const serverExecutionScopes = new WeakMap<ServerScopeHandle, NativeExecutionRecord>();
const actualExecutionContexts = new WeakMap<ActualExecutionContext, NativeExecutionRecord>();
const actualProducerContexts = new WeakMap<ActualProducerContext, ActualProducerContextRecord>();
const serverExecutionUseRecords = new WeakMap<ServerExecutionUse, ProviderOperationUseRecord>();
const providerCommandUseViewRecords = new WeakMap<object, ProviderOperationUseRecord>();
const providerInvocationRecords = new WeakMap<object, ProviderOperationUseRecord>();
const providerCleanupTokenRecords = new WeakMap<ProviderCleanupToken, ProviderResourceRecord>();

/** Checked compiler metadata; authority requires its original admitted call and construction. */
export interface CheckedResumeSourceUse {
  /** The source node identifier emitted by the checking pass. */
  readonly id: string;
  /** The enclosing checked component identifier, when present. */
  readonly component?: string;
  /** The checked first-party source operation. */
  readonly kind: "state" | "derived" | "query" | "feed" | "channel" | "graph";
}

type CheckedGraphConstructionUse = CheckedResumeSourceUse & { readonly kind: "graph" };

interface NativeGraphConstruction {
  create<C extends Contract>(
    create: (options: GraphOptions<C>) => Graph<C>,
    options: GraphOptions<C>,
  ): Graph<C>;
}

interface NativeRequestScope {
  run<Result>(store: object, operation: () => Result): Result;
  getStore(): object | undefined;
}

interface RequestSessionOperationRecord {
  readonly requestExecutionContext: ServerRequestExecutionContext;
  readonly actualExecutionContext: ActualExecutionContext;
  state: RequestSessionOperationState;
  original?: Promise<void>;
  failure?: { readonly reason: unknown };
}

interface FailedSessionStart {
  readonly requestExecutionContext?: ServerRequestExecutionContext;
  state: DrainState;
  original?: Promise<void>;
  failure?: { readonly reason: unknown };
}

class NativeModuleParent {
  readonly entryCapability: object;
  readonly moduleCustody: object;
  readonly closePromise: Promise<void>;
  private readonly record: EntryConstructionRecord;
  private readonly httpWork: NativeHttpWorkLedger;
  private readonly nativeWork: PhysicalNativeModuleLifetime;
  private readonly requests = new WeakMap<NativeHttpRequestUseV1, PhysicalNativeRequestLifetime>();
  private readonly requestReservations = new WeakMap<object, NativeRequestImportUseRecord>();
  private readonly executionReservations = new WeakMap<
    BoundServerExecution,
    PhysicalNativeRequestLifetime | PhysicalNativeExecutionLifetime
  >();

  private readonly executionFrames = new WeakMap<object, NativeExecutionFrame>();
  private readonly requestExecutions = new WeakMap<
    ServerRequestExecutionContext,
    NativeRequestExecutionRecord
  >();

  private readonly activeExecutions = new Set<NativeServerExecutionRecord>();
  private readonly activeRequestExecutions = new Set<NativeRequestExecutionRecord>();
  private readonly entryBackendBindings = new WeakMap<object, ServerBackendBinding>();
  private readonly providerInstallationsByEntry = new WeakMap<
    object,
    ConfiguredProviderInstallation
  >();

  private readonly providerBindings = new Set<ServerBackendBinding>();
  private readonly scopedInvalidationProducers = new WeakMap<
    object,
    { readonly binding: ServerBackendBinding; readonly producer: ScopedInvalidationProducer }
  >();

  private readonly entriesWithServingAdmission = new WeakSet<object>();
  private readonly selectedRequestObservations = new WeakMap<
    Request,
    { readonly entry: object; readonly epochMs: number; joined: boolean }
  >();

  private readonly selectedServingInvocations = new WeakMap<
    SelectedServingInvocation,
    {
      readonly context: ActualExecutionContext;
      readonly owner: Owner<RuntimeServices>;
      readonly row: StaticGenerationAdmissionRequestV1;
      readonly rowBytes: Uint8Array;
      readonly arrival: SelectedArrivalWitness | undefined;
      operation?: StaticServingOperationV1;
      witness?: SelectedServingWitness;
    }
  >();

  private readonly selectedServingWitnesses = new WeakMap<
    SelectedServingWitness,
    {
      readonly invocation: SelectedServingInvocation;
      readonly originalObservation: PolicyInstant;
      readonly rawKeyBytes: Uint8Array;
    }
  >();

  private readonly selectedVisitorDispatches = new WeakMap<
    SelectedVisitorDispatch,
    {
      readonly context: ActualExecutionContext;
      readonly owner: Owner<RuntimeServices>;
      readonly request: StaticGenerationAdmissionRequestV1;
      readonly invocation: SelectedServingInvocation;
      readonly witness: SelectedServingWitness;
      readonly comparison: object;
    }
  >();

  private readonly dispatchedSelectedServing = new WeakSet<SelectedServingWitness>();
  private readonly executionFailures: unknown[] = [];
  private readonly failedSessionStarts = new Set<FailedSessionStart>();
  private readonly requestSessionOperations = new Set<RequestSessionOperationRecord>();
  private readonly applicationImports = new Set<NativeApplicationImportRecord>();
  private readonly applicationImportFailures: NativeApplicationImportFailureRecord[] = [];
  private readonly applicationDrain: Promise<void>;
  private requestImportAdmission?: NativeRequestImportAdmissionRecord;
  private requestScope?: NativeRequestScope;
  private nativeWorkState: DrainState = "pending";
  private nativeWorkFailure?: { readonly reason: unknown };
  private nativeAdmissionFinished = false;
  private applicationImportsSealed = false;
  private applicationDrainState: DrainState = "pending";
  private applicationDrainFailure?: { readonly reason: unknown };
  private resolveApplicationDrain!: () => void;
  private rejectApplicationDrain!: (reason: unknown) => void;
  private resolveClose!: () => void;
  private entryImport?: EntryImportRecord;
  private providerResourceShutdown?: { readonly reason: unknown };
  private closing = false;
  private settled = false;
  private rejectClose!: (reason: unknown) => void;

  constructor(readonly buildIdentity: string) {
    this.nativeWork = acquirePhysicalNativeModuleLifetime();
    this.moduleCustody = Object.freeze({});
    moduleCustodies.set(this.moduleCustody, this);

    this.closePromise = new Promise<void>((resolve, reject) => {
      this.resolveClose = resolve;
      this.rejectClose = reject;
    });

    nativeReflectApply(nativePromiseThen, this.closePromise, [undefined, () => undefined]);

    this.applicationDrain = new Promise<void>((resolve, reject) => {
      this.resolveApplicationDrain = resolve;
      this.rejectApplicationDrain = reject;
    });

    nativeReflectApply(nativePromiseThen, this.applicationDrain, [undefined, () => undefined]);

    const construction = Object.freeze({});

    this.entryCapability = Object.freeze({});
    this.record = {
      parent: this,
      buildIdentity,
      construction,
      cleanupFailures: [],
      startupImports: [],
      startupImportsClosed: false,
      state: "issued",
      closeStarted: false,
      closeAttempting: false,
    };
    this.httpWork = new NativeHttpWorkLedger(
      (use) => {
        const reservation = this.requests.get(use);

        this.requests.delete(use);

        try {
          reservation?.releaseUnbound();
        } catch (reason) {
          this.record.cleanupFailures.push(reason);
        }

        this.finishClose();
      },
      (use) => this.assertRequestResponseProductionAdmission(use),
      (use) => this.assertFinalResponseHandoffCurrent(use),
      () => this.finishClose(),
    );

    entryCapabilities.set(this.entryCapability, this.record);
    entryConstructions.set(construction, this.record);

    try {
      nativeReflectApply(nativePromiseThen, this.nativeWork.retired, [
        () => {
          this.nativeWorkState = "fulfilled";

          this.finishClose();
        },
        (reason: unknown) => {
          this.nativeWorkState = "rejected";
          this.nativeWorkFailure = { reason };

          this.finishClose();
        },
      ]);
    } catch (reason) {
      this.nativeWorkState = "unacknowledged";
      this.nativeWorkFailure = { reason };
    }
  }

  private currentExecutionFrame(): NativeExecutionFrame | undefined {
    const current = this.requestScope?.getStore();

    return current === undefined ? undefined : this.executionFrames.get(current);
  }

  private assertRequestResponseProductionAdmission(use: NativeHttpRequestUseV1): void {
    const reservation = this.requests.get(use);
    const frame = this.currentExecutionFrame();

    if (
      !reservation ||
      !frame ||
      frame.executionKind !== "request" ||
      frame.requestUse !== use ||
      frame.nativeLifetime !== reservation ||
      !reservation.allowsModuleConstruction(this.nativeWork)
    )
      throw new TypeError("A response producer requires its exact live request reservation");
  }

  private assertFinalResponseHandoffCurrent(use: NativeHttpRequestUseV1): void {
    const reservation = this.requests.get(use);
    const record = [...this.activeRequestExecutions].find(
      (candidate) => candidate.requestUse === use && candidate.carrier === reservation,
    );

    if (!reservation || !record)
      throw new TypeError("A final response handoff requires its exact active Native request");

    const captured = record.staticCacheAssociation;

    if (captured === undefined) {
      if (record.backend.kind === "configured")
        throw new TypeError(
          "A configured static-serving request has no captured Data association state",
        );

      return;
    }

    const responseHandoffWindowOpen =
      (record.state === "running" && !record.admissionClosed) ||
      (record.state === "closing" &&
        record.admissionClosed &&
        record.settlementState === "fulfilled");

    if (
      this.closing ||
      !responseHandoffWindowOpen ||
      record.sourceKind !== "request" ||
      record.executionKind !== "request" ||
      record.backend.kind !== "configured" ||
      record.actual.binding !== record.backend.binding ||
      this.requestExecutions.get(record.policyContext) !== record ||
      this.entryBackendBindings.get(record.entry) !== record.backend.binding
    )
      throw new TypeError("Static response handoff lost its exact live configured request");

    const owner = readServerRequestExecutionOwner(record.policyContext, reservation);

    if (!owner) throw new TypeError("Static response handoff lost its actual request Owner");
    owner.assertActive();

    const ownerBinding = readServerSourceOwnerBinding(owner);

    if (
      ownerBinding?.kind !== "request" ||
      ownerBinding.context !== record.policyContext ||
      ownerBinding.execution !== record.actual.execution ||
      ownerBinding.parent !== this ||
      ownerBinding.entry !== record.entry ||
      ownerBinding.custody !== record.custody ||
      ownerBinding.reservation !== reservation
    )
      throw new TypeError("Static response handoff Owner differs from its admitted request");

    const authenticated = serverBackendBindingFor(
      record.backend.binding,
      this,
      record.entry,
      record.custody,
    );

    if (
      authenticated.mode !== "cloudflare-worker-read" ||
      authenticated.configuration.resources.provider !== "cloudflare"
    )
      throw new TypeError("Static response handoff lost its exact Cloudflare read installation");

    const current = this.validateStaticCacheAssociation(
      owner,
      authenticated.configuration,
      captured.association,
    );

    if (current !== captured.environment)
      throw new TypeError("The request Data environment changed before platform response handoff");
  }

  acquireGraphConstruction(checkedUse?: CheckedGraphConstructionUse): NativeGraphConstruction {
    const current = this.requestScope?.getStore();
    const frame = this.currentExecutionFrame();

    if (current !== undefined && !frame)
      throw new TypeError(
        "The native construction scope has no request or execution admitted by this module parent",
      );

    const construction = this.nativeWork.acquireGraphConstruction(frame?.nativeLifetime);

    if (checkedUse !== undefined) bindPhysicalGraphConstructionUse(construction, checkedUse);

    return Object.freeze({
      create<C extends Contract>(
        create: (options: GraphOptions<C>) => Graph<C>,
        options: GraphOptions<C>,
      ): Graph<C> {
        return createAdmittedAeoliaGraph(construction, create, options, checkedUse);
      },
    });
  }

  installRequestScope(scope: NativeRequestScope): void {
    if (this.requestScope) throw new TypeError("The native request scope was already admitted");

    if (
      !scope ||
      typeof scope !== "object" ||
      typeof scope.run !== "function" ||
      typeof scope.getStore !== "function"
    )
      throw new TypeError(
        "The native request scope requires its fixed run and getStore operations",
      );

    const run = scope.run;
    const getStore = scope.getStore;

    this.requestScope = Object.freeze({
      run: <Result>(store: object, operation: () => Result): Result =>
        nativeReflectApply(run, scope, [store, operation]),
      getStore: () => nativeReflectApply(getStore, scope, []),
    });
  }

  assertRequestScopeAdmitted(): void {
    if (!this.requestScope)
      throw new TypeError(
        "The native bridge requires its admitted request scope before entry construction",
      );
  }

  beginStaticBuildExecution(
    entry: object,
    dataBinding?: DataBindingBootstrap,
  ): BoundServerExecution {
    this.ownerForEntry(entry);
    this.assertRequestScopeAdmitted();

    return this.issueExecution(entry, dataBinding, "static-build", undefined, "static-build");
  }

  beginStaticRenderExecution(parentContext: ActualExecutionContext): BoundServerExecution {
    const actualRecord =
      typeof parentContext === "object" && parentContext !== null
        ? actualExecutionContexts.get(parentContext)
        : undefined;
    const parent =
      actualRecord === undefined ? undefined : this.executionFor(parentContext.execution);
    const frame = this.currentExecutionFrame();

    if (
      !parent ||
      parent !== actualRecord ||
      parent.actual !== parentContext ||
      parent.sourceKind !== "provider-job" ||
      parent.executionKind !== "provider-job" ||
      parent.backend.kind !== "configured" ||
      parent.actual.binding !== parent.backend.binding ||
      parent.state !== "running" ||
      parent.admissionClosed ||
      !parent.producer ||
      parent.producer.admission !== "open" ||
      !frame ||
      frame !== parent.frame ||
      frame.sourceKind !== "provider-job" ||
      frame.executionKind !== "provider-job" ||
      frame.backend.kind !== "configured" ||
      frame.backend.binding !== parent.backend.binding ||
      frame.actual !== parentContext ||
      frame.execution !== parent.actual.execution ||
      this.executionFrames.get(parent.actual.execution) !== frame ||
      !parent.nativeLifetime.allowsFreshExecution()
    )
      throw new TypeError(
        "A static render requires its exact active configured provider-job context",
      );

    const binding = parent.backend.binding;

    serverBackendBindingFor(binding, this, parent.entry, parent.custody);

    return this.issueExecution(
      parent.entry,
      undefined,
      "static-render",
      undefined,
      "provider-job",
      binding,
      parent.actual.execution,
    );
  }

  acquireExecutionServerRenderSessionLifetime(
    execution: BoundServerExecution,
  ): ServerRenderSessionLifetime {
    const record = this.executionFor(execution);

    if (
      (record.executionKind !== "static-build" && record.executionKind !== "static-render") ||
      record.state !== "admitted" ||
      record.sessionLifetime
    )
      throw new TypeError(
        "A static render execution acquires one Host session before its producer",
      );

    const lifetime = acquireExecutionServerRenderSessionLifetime(record.nativeLifetime);

    record.sessionLifetime = lifetime;

    return lifetime;
  }

  issueConfiguredProviderInstallation(
    entry: object,
    moduleCustody: object,
    configuration: StaticProviderConfiguration,
    driver: ConfiguredProviderDriver,
  ): ConfiguredProviderInstallation {
    return this.issueProviderInstallation(entry, moduleCustody, configuration, driver);
  }

  issueCloudflareWorkerReadProviderInstallation(
    entry: object,
    moduleCustody: object,
    configuration: StaticProviderConfiguration,
    driver: CloudflareWorkerReadProviderDriver,
  ): ConfiguredProviderInstallation {
    if (
      configuration.resources.provider !== "cloudflare" ||
      !Object.isFrozen(configuration) ||
      !Object.isFrozen(configuration.resources) ||
      !Object.isFrozen(driver)
    )
      throw new TypeError(
        "A Cloudflare Worker read binding requires its frozen provider and driver",
      );

    const fields = Object.getOwnPropertyDescriptors(driver);
    const keys = Reflect.ownKeys(fields);
    const admission = fields.staticGenerationAdmission;
    const serving = fields.staticServing;
    const selectedResources = fields.selectedInvocationResources;

    if (
      keys.length !==
        3 +
          (admission === undefined ? 0 : 1) +
          (serving === undefined ? 0 : 1) +
          (selectedResources === undefined ? 0 : 1) ||
      keys.some(
        (key) =>
          key !== "configuration" &&
          key !== "authorityRead" &&
          key !== "payloadRead" &&
          key !== "selectedInvocationResources" &&
          key !== "staticGenerationAdmission" &&
          key !== "staticServing",
      ) ||
      !fields.authorityRead ||
      !("value" in fields.authorityRead) ||
      typeof fields.authorityRead.value !== "function" ||
      !fields.payloadRead ||
      !("value" in fields.payloadRead) ||
      typeof fields.payloadRead.value !== "function" ||
      (admission !== undefined &&
        (!("value" in admission) || typeof admission.value !== "function")) ||
      (selectedResources !== undefined &&
        (!("value" in selectedResources) || typeof selectedResources.value !== "function")) ||
      (serving !== undefined && (!("value" in serving) || typeof serving.value !== "function"))
    )
      throw new TypeError("A Cloudflare Worker read binding requires its exact read commands");

    return this.issueProviderInstallation(
      entry,
      moduleCustody,
      configuration,
      driver,
      "cloudflare-worker-read",
    );
  }

  private issueProviderInstallation(
    entry: object,
    moduleCustody: object,
    configuration: StaticProviderConfiguration,
    driver: object,
    mode: "configured" | "cloudflare-worker-read" = "configured",
  ): ConfiguredProviderInstallation {
    if (moduleCustodies.get(moduleCustody) !== this)
      throw new TypeError("A provider installation requires this parent module custody");

    this.ownerForEntry(entry);

    if (this.entryBackendBindings.has(entry) || this.providerInstallationsByEntry.has(entry))
      throw new TypeError("The native entry already has a configured provider installation");

    const installation =
      mode === "cloudflare-worker-read"
        ? issueCloudflareWorkerReadProviderInstallationRecord(
            this,
            entry,
            moduleCustody,
            configuration,
            driver,
          )
        : issueConfiguredProviderInstallationRecord(
            this,
            entry,
            moduleCustody,
            configuration,
            driver,
          );

    this.providerInstallationsByEntry.set(entry, installation);

    return installation;
  }

  bindConfiguredProvider(
    entry: object,
    moduleCustody: object,
    installation: ConfiguredProviderInstallation,
  ): ServerBackendBinding {
    if (moduleCustodies.get(moduleCustody) !== this)
      throw new TypeError("A provider binding requires this parent module custody");

    this.ownerForEntry(entry);

    if (this.providerInstallationsByEntry.get(entry) !== installation)
      throw new TypeError("The configured provider installation is not this entry original");

    if (this.entryBackendBindings.has(entry))
      throw new TypeError("The native entry already has its configured provider binding");

    const binding = bindConfiguredProviderRecord(this, entry, moduleCustody, installation);

    try {
      serverBackendBindingFor(binding, this, entry, moduleCustody);
      this.entryBackendBindings.set(entry, binding);
      this.providerBindings.add(binding);
    } catch (reason) {
      revokeConfiguredProviderBinding(binding);
      throw reason;
    }

    return binding;
  }

  registerScopedInvalidationProducer(
    entry: object,
    binding: ServerBackendBinding,
    producer: ScopedInvalidationProducer,
  ): void {
    this.ownerForEntry(entry);

    if (
      this.closing ||
      this.entriesWithServingAdmission.has(entry) ||
      this.entryBackendBindings.get(entry) !== binding ||
      this.scopedInvalidationProducers.has(entry) ||
      typeof producer !== "function"
    )
      throw new TypeError(
        "A scoped invalidation producer requires its one configured startup binding",
      );

    serverBackendBindingFor(binding, this, entry, this.moduleCustody);
    this.scopedInvalidationProducers.set(entry, Object.freeze({ binding, producer }));
  }

  beginProviderJobExecution(entry: object, binding: ServerBackendBinding): BoundServerExecution {
    this.ownerForEntry(entry);

    if (this.entryBackendBindings.get(entry) !== binding)
      throw new TypeError("A provider job requires this entry exact configured binding");

    serverBackendBindingFor(binding, this, entry, this.moduleCustody);
    this.entriesWithServingAdmission.add(entry);

    return this.issueExecution(entry, undefined, "provider-job", binding, "provider-job");
  }

  beginCloudflareStaticAdmissionJob(
    entry: object,
    binding: ServerBackendBinding,
    request: Request,
  ): { readonly execution: BoundServerExecution; readonly lifetime: ServerRenderSessionLifetime } {
    this.ownerForEntry(entry);

    if (
      this.entryBackendBindings.get(entry) !== binding ||
      !(request instanceof Request) ||
      request.signal.aborted ||
      request.method !== "POST"
    )
      throw new TypeError("Cloudflare admission requires its exact live configured request");

    const url = new URL(request.url);

    if (url.pathname !== "/__hesperia/static-generation-admission" || url.search !== "")
      throw new TypeError("Cloudflare admission requires its fixed private route");

    const installed = serverBackendBindingFor(binding, this, entry, this.moduleCustody);

    if (
      installed.mode !== "configured" ||
      installed.configuration.resources.provider !== "cloudflare"
    )
      throw new TypeError("Cloudflare admission requires its configured provider");

    this.entriesWithServingAdmission.add(entry);
    const execution = this.issueExecution(
      entry,
      undefined,
      "provider-job",
      binding,
      "provider-job",
      undefined,
      undefined,
      true,
    );
    const record = this.executionFor(execution);

    if (record.executionKind !== "provider-job")
      throw new TypeError("Cloudflare admission requires its exact provider job execution");

    try {
      const lifetime = acquireExecutionServerRenderSessionLifetime(record.nativeLifetime);

      record.sessionLifetime = lifetime;
      return Object.freeze({ execution, lifetime });
    } catch (reason) {
      try {
        this.failExecutionProducerStart(record, reason);
      } catch (cleanupFailure) {
        this.record.cleanupFailures.push(cleanupFailure);
        record.observerFailure ??= { reason: cleanupFailure };
        record.state = "unacknowledged";
      }

      throw reason;
    }
  }

  invokeScopedInvalidation(
    parentExecution: BoundServerExecution,
    input: ScopedInvalidationInput,
  ): ServerProducerOperation {
    const parent = this.executionFor(parentExecution);
    const frame = this.currentExecutionFrame();

    if (
      !frame ||
      frame !== parent.frame ||
      frame.execution !== parentExecution ||
      !parent.producer ||
      parent.producer.admission !== "open" ||
      parent.backend.kind !== "configured"
    )
      throw new TypeError("A scoped invalidation requires its exact active configured execution");

    const fixed = this.scopedInvalidationProducers.get(parent.entry);

    if (
      !fixed ||
      fixed.binding !== parent.backend.binding ||
      this.entryBackendBindings.get(parent.entry) !== fixed.binding
    )
      throw new TypeError("The configured entry has no fixed scoped invalidation producer");

    serverBackendBindingFor(fixed.binding, this, parent.entry, this.moduleCustody);
    const child = this.beginIndependentServerExecution(parentExecution);

    return this.runServerExecution(child, (context) => fixed.producer(context, input));
  }

  beginIndependentServerExecution(parentExecution: BoundServerExecution): BoundServerExecution {
    const parent = this.executionFor(parentExecution);
    const producer = parent.producer;

    if (
      (parent.state !== "running" && parent.state !== "admitted") ||
      parent.admissionClosed ||
      !producer ||
      producer.admission !== "open" ||
      parent.backend.kind !== "configured" ||
      (parent.sourceKind !== "request" && parent.sourceKind !== "provider-job")
    )
      throw new TypeError("An independent execution requires its live configured parent execution");

    if (parent.executionKind === "request")
      assertServerRequestExecutionReady(parent.policyContext, parent.nativeLifetime);

    const physicalOpen =
      parent.executionKind === "request"
        ? parent.nativeLifetime.allowsModuleConstruction(this.nativeWork)
        : parent.nativeLifetime.allowsFreshExecution();

    if (!physicalOpen)
      throw new TypeError("An independent execution requires its live physical parent reservation");

    const dataBinding = "dataBinding" in parent ? parent.dataBinding : undefined;

    return this.issueExecution(
      parent.entry,
      dataBinding,
      "server-operation",
      parent.backend.binding,
      parent.sourceKind,
    );
  }

  runServerExecution<Result extends NativeServerExecutionOperation>(
    execution: BoundServerExecution,
    producer: (context: ServerExecutionContext) => Result,
  ): Result {
    const record = this.executionFor(execution);

    if (
      record.executionKind === "request" ||
      record.state !== "admitted" ||
      record.admissionClosed ||
      record.operation ||
      ((record.executionKind === "static-build" ||
        record.executionKind === "static-render" ||
        record.ingressOwnerRequired) &&
        !record.sessionLifetime) ||
      !record.nativeLifetime.allowsFreshExecution()
    )
      throw new TypeError("A native execution requires its admitted producer before start");

    if (typeof producer !== "function")
      throw new TypeError("A native execution requires its fixed producer");

    const context = this.serverExecutionContext(record);
    const producerContext = Object.freeze(Object.create(null)) as ActualProducerContext;
    const frame = this.createExecutionFrame(record, producerContext);
    const producerRecord: ActualProducerContextRecord = {
      context: producerContext,
      execution,
      kind: record.executionKind,
      frame,
      admission: "open",
    };

    record.producer = producerRecord;
    record.frame = frame;
    actualProducerContexts.set(producerContext, producerRecord);
    this.executionFrames.set(execution, frame);
    record.state = "running";
    record.settlementState = "pending";
    record.operationRetirementState = "pending";

    let operation: Result;

    try {
      operation = this.requestScope!.run(execution, () => producer(context));
    } catch (reason) {
      record.failure = { reason };
      producerRecord.admission = "closed";
      this.executionFrames.delete(execution);

      if (record.executionKind === "static-build" || record.executionKind === "static-render") {
        record.nativeUse.failInvocation(reason);
        record.settlementState = "rejected";
        this.retireFailedExecutionStart(record, reason);
      } else {
        try {
          this.failExecutionProducerStart(record, reason);
        } catch (cleanupFailure) {
          this.record.cleanupFailures.push(cleanupFailure);
          record.observerFailure ??= { reason: cleanupFailure };
          record.state = "unacknowledged";
        }
      }

      throw reason;
    }

    let result: unknown;
    let settled: unknown;
    let retired: unknown;

    try {
      if (operation === null || typeof operation !== "object")
        throw new TypeError("A native execution producer requires its original operation record");

      const fields = Object.getOwnPropertyDescriptors(operation);
      const names = Reflect.ownKeys(fields);

      if (
        names.length !== 3 ||
        names.some((name) => name !== "result" && name !== "settled" && name !== "retired") ||
        !fields.result ||
        !("value" in fields.result) ||
        !fields.settled ||
        !("value" in fields.settled) ||
        !fields.retired ||
        !("value" in fields.retired)
      )
        throw new TypeError(
          "A native execution operation requires its exact three original promises",
        );

      result = fields.result.value;
      settled = fields.settled.value;
      retired = fields.retired.value;

      if (
        !(result instanceof NativePromise) ||
        !(settled instanceof NativePromise) ||
        !(retired instanceof NativePromise)
      )
        throw new TypeError("A native execution operation requires genuine original Promises");
    } catch (reason) {
      record.observerFailure = { reason };
      producerRecord.admission = "closed";
      record.nativeUse.failObservation(reason);
      record.settlementState = "unacknowledged";
      record.operationRetirementState = "unacknowledged";
      record.state = "unacknowledged";

      return operation;
    }

    const originals: NativeExecutionProducerOriginalsV1 = Object.freeze({
      result: result as Promise<unknown>,
      settled: settled as Promise<unknown>,
      retired: retired as Promise<void>,
    });

    try {
      record.nativeUse.observe(originals);
    } catch (reason) {
      record.observerFailure = { reason };
      producerRecord.admission = "closed";
      record.settlementState = "unacknowledged";
      record.operationRetirementState = "unacknowledged";
      record.state = "unacknowledged";

      return operation;
    }

    record.operation = operation;
    record.settled = settled as Promise<unknown>;
    record.retired = retired as Promise<void>;

    try {
      nativeReflectApply(nativePromiseThen, record.retired, [
        () => {
          record.operationRetirementState = "fulfilled";
          this.finishExecutionIfObserved(record);
        },
        (reason: unknown) => {
          record.operationRetirementState = "rejected";
          record.operationRetirementFailure = { reason };
          this.finishExecutionIfObserved(record);
        },
      ]);
    } catch (reason) {
      record.observerFailure = { reason };
      record.operationRetirementState = "unacknowledged";
      record.state = "unacknowledged";

      return operation;
    }

    try {
      nativeReflectApply(nativePromiseThen, record.settled, [
        () => this.finishExecutionProducer(record, "fulfilled"),
        (_reason: unknown) => this.finishExecutionProducer(record, "rejected"),
      ]);
    } catch (reason) {
      record.observerFailure = { reason };
      record.settlementState = "unacknowledged";
      record.state = "unacknowledged";
    }

    return operation;
  }

  observeSelectedRequest(
    entry: object,
    request: Request,
  ): { readonly release: () => void } | undefined {
    this.ownerForEntry(entry);

    if (this.closing || this.selectedRequestObservations.has(request))
      throw new TypeError("A selected request observation requires its original live Request");

    try {
      const epochMs = Date.now();

      if (!Number.isSafeInteger(epochMs) || epochMs < 0) return undefined;
      const captured = { entry, epochMs, joined: false };

      this.selectedRequestObservations.set(request, captured);
      return Object.freeze({
        release: () => {
          if (this.selectedRequestObservations.get(request) === captured)
            this.selectedRequestObservations.delete(request);
        },
      });
    } catch {
      return undefined;
    }
  }

  issueVisitorSelectedArrival(
    context: ActualExecutionContext,
    request: Request,
  ): SelectedArrivalWitness | undefined {
    const record = actualExecutionContexts.get(context);

    if (
      !record ||
      record.parent !== this ||
      record.executionKind !== "request" ||
      record.actual !== context ||
      record.request !== request ||
      request.signal.aborted ||
      record.backend.kind !== "configured" ||
      context.binding !== record.backend.binding ||
      this.requests.get(record.requestUse) !== record.carrier ||
      !record.nativeLifetime.allowsModuleConstruction(this.nativeWork) ||
      this.requestExecutions.get(record.policyContext) !== record ||
      this.entryBackendBindings.get(record.entry) !== record.backend.binding ||
      record.selectedArrivalAttempted
    )
      throw new TypeError("A selected arrival requires its exact live request execution");

    this.assertProviderProducerFrame(context, record);
    this.httpWork.assertRequestUse(record.entry, request, record.requestUse);
    assertServerRequestExecutionContext(record.policyContext, record.carrier);
    const authenticated = serverBackendBindingFor(
      record.backend.binding,
      this,
      record.entry,
      record.custody,
    );

    if (
      authenticated.mode !== "cloudflare-worker-read" ||
      authenticated.configuration.resources.provider !== "cloudflare"
    )
      throw new TypeError("A selected arrival requires the installed Cloudflare request binding");

    record.selectedArrivalAttempted = true;
    const driver = authenticated.driver as CloudflareWorkerReadProviderDriver;
    const observation = this.selectedRequestObservations.get(request);

    if (
      typeof driver.selectedInvocationResources !== "function" ||
      !observation ||
      observation.entry !== record.entry ||
      observation.joined
    )
      return undefined;

    try {
      const originalObservation: PolicyInstant = Object.freeze({
        epochMs: observation.epochMs,
        observationId: "selected-arrival/" + globalThis.crypto.randomUUID(),
      });
      const identity = captureUnkeyedStaticSubmissionIdentity();
      const scopeKey = staticAuthorityPolicy.deriveConfiguredScopeKey(authenticated.configuration);
      const rawKeyBytes = selectedSubmissionKey(
        scopeKey,
        authenticated.configuration.publicationRevision,
        identity,
      );
      const resources = nativeReflectApply(
        driver.selectedInvocationResources,
        driver,
        [],
      ) as unknown;

      if (typeof resources !== "object" || resources === null || !Object.isFrozen(resources))
        return undefined;

      const witness = Object.freeze(Object.create(null)) as SelectedArrivalWitness;

      observation.joined = true;
      record.selectedArrival = {
        witness,
        originalObservation,
        rawKeyBytes,
        resources,
      };
      return witness;
    } catch {
      return undefined;
    }
  }

  bindVisitorSelectedServing(
    context: ActualExecutionContext,
    owner: Owner<RuntimeServices>,
    request: StaticGenerationAdmissionRequestV1,
    invocation: SelectedServingInvocation,
  ): SelectedServingWitness | undefined {
    const serving = this.selectedServingInvocations.get(invocation);
    const { record } = this.staticRequestAssociationConfiguration(context, owner);

    this.assertCurrentRequestStaticCacheAssociation(context, owner);
    const arrival = record.selectedArrival;

    if (
      !serving ||
      serving.context !== context ||
      serving.owner !== owner ||
      serving.row !== request ||
      !serving.operation ||
      !arrival ||
      serving.arrival !== arrival.witness ||
      record.request.signal.aborted
    )
      return undefined;

    if (record.backend.kind !== "configured") return undefined;
    const authenticated = serverBackendBindingFor(
      record.backend.binding,
      this,
      record.entry,
      record.custody,
    );

    if (authenticated.mode !== "cloudflare-worker-read") return undefined;
    const driver = authenticated.driver as CloudflareWorkerReadProviderDriver;

    if (
      typeof driver.selectedInvocationResources !== "function" ||
      nativeReflectApply(driver.selectedInvocationResources, driver, []) !== arrival.resources
    )
      return undefined;

    const row = staticAuthorityPayloadCodec.readStaticGenerationAdmissionRequestV1(request);

    if (!row) return undefined;
    const bytes = staticAuthorityPayloadCodec.canonicalBytes(row);

    if (
      bytes.length !== serving.rowBytes.length ||
      bytes.some((value, index) => value !== serving.rowBytes[index])
    )
      return undefined;

    if (serving.witness) return serving.witness;
    const witness = Object.freeze(Object.create(null)) as SelectedServingWitness;

    this.selectedServingWitnesses.set(witness, {
      invocation,
      originalObservation: arrival.originalObservation,
      rawKeyBytes: arrival.rawKeyBytes.slice(),
    });
    serving.witness = witness;
    return witness;
  }

  invokeCloudflareVisitorAdmission(
    context: ActualExecutionContext,
    owner: Owner<RuntimeServices>,
    request: StaticGenerationAdmissionRequestV1,
    invocation: SelectedServingInvocation,
    witness: SelectedServingWitness,
    comparison: object,
  ): StaticGenerationAdmissionOperationV1 {
    const selected = this.selectedServingWitnesses.get(witness);

    if (
      !selected ||
      selected.invocation !== invocation ||
      this.dispatchedSelectedServing.has(witness) ||
      this.bindVisitorSelectedServing(context, owner, request, invocation) !== witness
    )
      throw new TypeError("Static visitor admission lost its original serving witness");

    const { record, configuration } = this.staticRequestAssociationConfiguration(context, owner);

    this.assertProviderProducerFrame(context, record);

    if (record.backend.kind !== "configured")
      throw new TypeError("Static visitor admission has no binding");

    const authenticated = serverBackendBindingFor(
      record.backend.binding,
      this,
      record.entry,
      record.custody,
    );

    if (
      authenticated.mode !== "cloudflare-worker-read" ||
      authenticated.configuration !== configuration
    )
      throw new TypeError("Static visitor admission lost its installed driver");

    const driver = authenticated.driver as CloudflareWorkerReadProviderDriver;
    const member = driver.staticGenerationAdmission;

    if (typeof member !== "function")
      throw new TypeError("Static visitor admission is unavailable");

    const dispatch = Object.freeze(Object.create(null)) as SelectedVisitorDispatch;

    this.selectedVisitorDispatches.set(dispatch, {
      context,
      owner,
      request,
      invocation,
      witness,
      comparison,
    });
    this.dispatchedSelectedServing.add(witness);
    let operation: StaticGenerationAdmissionOperationV1;

    try {
      operation = nativeReflectApply(member, driver, [
        context,
        dispatch,
      ]) as StaticGenerationAdmissionOperationV1;
    } catch (reason) {
      this.selectedVisitorDispatches.delete(dispatch);
      throw reason;
    }

    if (
      !operation ||
      !(operation.result instanceof Promise) ||
      !(operation.settled instanceof Promise) ||
      !(operation.retired instanceof Promise)
    ) {
      this.selectedVisitorDispatches.delete(dispatch);
      throw new TypeError("The installed visitor admission returned no original operation");
    }

    void operation.retired.then(
      () => this.selectedVisitorDispatches.delete(dispatch),
      () => this.selectedVisitorDispatches.delete(dispatch),
    );
    return operation;
  }

  readCloudflareVisitorDispatch(
    context: ActualExecutionContext,
    dispatch: SelectedVisitorDispatch,
  ):
    | {
        readonly owner: Owner<RuntimeServices>;
        readonly request: StaticGenerationAdmissionRequestV1;
        readonly originalObservation: PolicyInstant;
        readonly rawKeyBytes: Uint8Array;
        readonly comparison: object;
      }
    | undefined {
    const source = this.selectedVisitorDispatches.get(dispatch);

    if (
      !source ||
      source.context !== context ||
      this.bindVisitorSelectedServing(context, source.owner, source.request, source.invocation) !==
        source.witness
    )
      return undefined;

    const selected = this.selectedServingWitnesses.get(source.witness);
    const { record } = this.staticRequestAssociationConfiguration(context, source.owner);

    this.assertProviderProducerFrame(context, record);
    if (!selected || selected.invocation !== source.invocation) return undefined;
    return {
      owner: source.owner,
      request: source.request,
      originalObservation: selected.originalObservation,
      rawKeyBytes: selected.rawKeyBytes.slice(),
      comparison: source.comparison,
    };
  }

  serveStaticRequest(
    context: ActualExecutionContext,
    owner: Owner<RuntimeServices>,
    method: "GET" | "HEAD",
    request: StaticGenerationAdmissionRequestV1,
    arrival: SelectedArrivalWitness | undefined,
  ): StaticServingOperationV1 {
    const normalized = staticAuthorityPayloadCodec.readStaticGenerationAdmissionRequestV1(request);

    if (!normalized || (method !== "GET" && method !== "HEAD"))
      throw new TypeError(
        "Static serving requires a canonical selected row and GET or HEAD method",
      );

    const { record, configuration } = this.staticRequestAssociationConfiguration(context, owner);

    this.assertCurrentRequestStaticCacheAssociation(context, owner);

    if (record.selectedArrival?.witness !== arrival || record.request.signal.aborted)
      throw new TypeError("Static serving requires the original live selected arrival");

    if (record.backend.kind !== "configured")
      throw new TypeError("Static serving has no configured request binding");

    const authenticated = serverBackendBindingFor(
      record.backend.binding,
      this,
      record.entry,
      record.custody,
    );

    if (
      authenticated.mode !== "cloudflare-worker-read" ||
      authenticated.configuration !== configuration ||
      authenticated.configuration.resources.provider !== "cloudflare"
    )
      throw new TypeError("Static serving requires this request's Cloudflare read binding");

    const driver = authenticated.driver as CloudflareWorkerReadProviderDriver;

    if (
      arrival !== undefined &&
      (typeof driver.selectedInvocationResources !== "function" ||
        nativeReflectApply(driver.selectedInvocationResources, driver, []) !==
          record.selectedArrival?.resources)
    )
      throw new TypeError("Static serving lost its original platform invocation resources");

    const serve = driver.staticServing;

    if (typeof serve !== "function")
      throw new TypeError("The actual Worker entry has no installed static serving adapter");

    const invocation = Object.freeze(Object.create(null)) as SelectedServingInvocation;
    const serving = {
      context,
      owner,
      row: request,
      rowBytes: staticAuthorityPayloadCodec.canonicalBytes(normalized),
      arrival,
      operation: undefined as StaticServingOperationV1 | undefined,
      witness: undefined as SelectedServingWitness | undefined,
    };

    this.selectedServingInvocations.set(invocation, serving);
    let operation: StaticServingOperationV1 | undefined;

    try {
      operation = nativeReflectApply(serve, driver, [
        context,
        owner,
        method,
        request,
        invocation,
      ]) as StaticServingOperationV1 | undefined;
    } catch (reason) {
      this.selectedServingInvocations.delete(invocation);
      throw reason;
    }

    if (
      !operation ||
      typeof operation !== "object" ||
      !(operation.result instanceof Promise) ||
      !(operation.settled instanceof Promise) ||
      !(operation.retired instanceof Promise)
    ) {
      this.selectedServingInvocations.delete(invocation);
      throw new TypeError(
        "The installed Worker adapter returned no owned static serving operation",
      );
    }

    serving.operation = operation;
    void operation.retired.then(
      () => this.selectedServingInvocations.delete(invocation),
      () => this.selectedServingInvocations.delete(invocation),
    );
    return operation;
  }

  actualExecutionContextFor(execution: BoundServerExecution): ActualExecutionContext {
    return this.executionFor(execution).actual;
  }

  assertCurrentProviderJobExecution(
    context: ActualExecutionContext,
    entry: object,
    configuration?: StaticProviderConfiguration,
    owner?: Owner<RuntimeServices>,
  ): void {
    const record = this.executionFor(context.execution);

    if (
      record.actual !== context ||
      record.entry !== entry ||
      record.sourceKind !== "provider-job" ||
      record.executionKind !== "provider-job" ||
      record.state !== "running" ||
      record.closeStarted ||
      record.nativeAdmissionFinished ||
      record.backend.kind !== "configured" ||
      context.binding === undefined ||
      record.backend.binding !== context.binding ||
      context.scope !== record.scope ||
      this.entryBackendBindings.get(entry) !== context.binding ||
      !record.nativeLifetime.allowsFreshExecution()
    )
      throw new TypeError("Coordination IO requires its exact active provider job");

    this.assertProviderProducerFrame(context, record);
    const frame = record.frame;
    const producer = record.producer;

    if (
      !frame ||
      !producer ||
      frame.parent !== this ||
      frame.entry !== entry ||
      frame.custody !== record.custody ||
      frame.scope !== record.scope ||
      frame.nativeLifetime !== record.nativeLifetime ||
      frame.sourceKind !== "provider-job" ||
      frame.executionKind !== "provider-job" ||
      frame.backend.kind !== "configured" ||
      frame.backend.binding !== context.binding ||
      frame.producer !== producer.context ||
      producer.frame !== frame ||
      producer.execution !== context.execution ||
      producer.kind !== "provider-job" ||
      actualProducerContexts.get(producer.context) !== producer
    )
      throw new TypeError("Coordination IO lost its original provider-job frame");

    const authenticated = serverBackendBindingFor(context.binding, this, entry, record.custody);

    if (configuration !== undefined && authenticated.configuration !== configuration)
      throw new TypeError("Coordination IO requires its exact installed provider configuration");

    if (owner !== undefined) {
      if (!record.ingressOwnerRequired)
        throw new TypeError("A non-ingress job cannot borrow an ingress Owner");

      owner.assertActive();
      assertServerExecutionOwner(record.policyContext, record.nativeLifetime, owner);
    }
  }

  closeExecutionAdmission(execution: BoundServerExecution): void {
    const record = this.executionFor(execution);

    if (record.executionKind === "request") {
      this.closeRequestExecutionAdmission(record);
      return;
    }

    if (record.admissionClosed) return;

    if (record.producer) record.producer.admission = "closed";
    record.admissionClosed = true;
    record.nativeLifetime.closeAdmission();

    if (record.state === "admitted" || record.state === "running") record.state = "closing";
  }

  beginExecutionClose(execution: BoundServerExecution): void {
    const record = this.executionFor(execution);

    if (record.executionKind === "request")
      throw new TypeError("A request execution closes through its actual Host lifetime");

    if (!record.admissionClosed)
      throw new TypeError("Native execution admission closes before its physical child");

    if (record.closeStarted) return;

    record.closeStarted = true;

    try {
      record.nativeLifetime.beginClose();
    } catch (reason) {
      record.observerFailure ??= { reason };
      record.state = "unacknowledged";

      throw reason;
    }
  }

  finishExecutionAdmission(execution: BoundServerExecution): Promise<void> {
    const record = this.executionFor(execution);

    if (record.executionKind === "request")
      throw new TypeError("A request execution admission is owned by its HTTP lifetime");

    if (!record.closeStarted)
      throw new TypeError("Native execution admission finishes only after its child close begins");

    if (record.nativeAdmissionFinished) return record.nativeLifetime.retired;

    record.nativeAdmissionFinished = true;

    try {
      nativeReflectApply(nativePromiseThen, record.nativeLifetime.retired, [
        () => {
          record.nativeRetirementState = "fulfilled";
          this.finishExecutionIfObserved(record);
        },
        (reason: unknown) => {
          record.nativeRetirementState = "rejected";
          record.nativeRetirementFailure = { reason };
          this.finishExecutionIfObserved(record);
        },
      ]);
    } catch (reason) {
      record.observerFailure = { reason };
      record.nativeRetirementState = "unacknowledged";
      record.state = "unacknowledged";

      throw reason;
    }

    try {
      record.nativeLifetime.finishAdmission();
    } catch (reason) {
      record.observerFailure ??= { reason };
      record.nativeRetirementState = "unacknowledged";
      record.state = "unacknowledged";

      throw reason;
    }

    return record.nativeLifetime.retired;
  }

  private issueExecution(
    entry: object,
    dataBinding: DataBindingBootstrap | undefined,
    executionKind: "static-build" | "provider-job" | "server-operation" | "static-render",
    binding: ServerBackendBinding | undefined,
    sourceKind: ExecutionSourceKind,
    associationBinding?: ServerBackendBinding,
    associationParentExecution?: BoundServerExecution,
    ingressOwnerRequired = false,
  ): BoundServerExecution {
    if (
      ingressOwnerRequired &&
      (executionKind !== "provider-job" ||
        sourceKind !== "provider-job" ||
        binding === undefined ||
        dataBinding !== undefined)
    )
      throw new TypeError("Only the fixed Cloudflare ingress can defer its native binding");

    if (this.closing) throw new TypeError("The native module parent is closing");

    this.ownerForEntry(entry);
    this.assertRequestScopeAdmitted();

    if (
      (executionKind === "static-build" &&
        (sourceKind !== "static-build" || binding !== undefined)) ||
      (executionKind === "provider-job" && sourceKind !== "provider-job") ||
      (executionKind === "server-operation" &&
        sourceKind !== "request" &&
        sourceKind !== "provider-job") ||
      (executionKind === "static-render" &&
        (sourceKind !== "provider-job" ||
          binding !== undefined ||
          associationBinding === undefined ||
          associationParentExecution === undefined ||
          dataBinding !== undefined)) ||
      (executionKind !== "static-build" &&
        executionKind !== "static-render" &&
        binding === undefined) ||
      (executionKind !== "static-render" &&
        (associationBinding !== undefined || associationParentExecution !== undefined)) ||
      (binding !== undefined && this.entryBackendBindings.get(entry) !== binding)
    )
      throw new TypeError("The native execution source has no matching configured entry binding");

    const backend: BackendSelection =
      binding === undefined ? { kind: "none" } : { kind: "configured", binding };

    if (binding !== undefined) serverBackendBindingFor(binding, this, entry, this.moduleCustody);

    if (associationBinding !== undefined) {
      if (
        this.entryBackendBindings.get(entry) !== associationBinding ||
        associationParentExecution === undefined
      )
        throw new TypeError("A static render requires its parent's configured entry binding");

      serverBackendBindingFor(associationBinding, this, entry, this.moduleCustody);
    }

    const execution = Object.freeze(Object.create(null)) as BoundServerExecution;
    const scope = Object.freeze(Object.create(null)) as ServerScopeHandle;
    const nativeLifetime = this.nativeWork.reserveExecutionChild(execution);
    let nativeUse: NativeExecutionProducerUseV1 | undefined;
    let nonRenderBound = false;

    try {
      nativeUse = this.httpWork.beginExecutionProducer(
        execution,
        nativeLifetime,
        executionKind !== "static-build" && executionKind !== "static-render",
      );

      if (
        executionKind !== "static-build" &&
        executionKind !== "static-render" &&
        !ingressOwnerRequired
      ) {
        nativeLifetime.bind();
        nonRenderBound = true;
      }

      const policyContext = issueServerExecutionContext(
        this,
        entry,
        this.moduleCustody,
        nativeLifetime,
        dataBinding,
        execution,
        executionKind === "static-render" ? "deferred-static-render" : "fixed",
      );
      const actual = Object.freeze({
        binding,
        scope,
        execution,
      }) as ActualExecutionContext;
      const record: NativeServerExecutionRecord = {
        parent: this,
        entry,
        custody: this.moduleCustody,
        sourceKind,
        executionKind,
        scope,
        actual,
        policyContext,
        backend,
        ...(associationBinding === undefined ? {} : { associationBinding }),
        ...(associationParentExecution === undefined ? {} : { associationParentExecution }),
        ...(dataBinding === undefined ? {} : { dataBinding }),
        nativeLifetime,
        nativeUse: nativeUse!,
        ingressOwnerRequired,
        uses: new Set(),
        state: "admitted",
        admissionClosed: false,
        closeStarted: false,
        settlementState: "missing",
        operationRetirementState: "missing",
        nativeRetirementState: "pending",
        nativeAdmissionFinished: false,
      };

      boundServerExecutions.set(execution, record);
      serverExecutionScopes.set(scope, record);
      actualExecutionContexts.set(actual, record);
      this.executionReservations.set(execution, nativeLifetime);
      this.activeExecutions.add(record);

      return execution;
    } catch (reason) {
      try {
        if (nonRenderBound) {
          nativeLifetime.closeAdmission();
          nativeLifetime.beginClose();
          nativeLifetime.finishAdmission();
        } else nativeLifetime.releaseUnbound();
      } catch {
        // Preserve the original issuance failure.
      }

      if (nativeUse) {
        try {
          nativeUse.failInvocation(reason);
          nativeUse.complete();
        } catch {
          // Preserve the original issuance failure.
        }
      }

      throw reason;
    }
  }

  private executionFor(execution: BoundServerExecution): NativeExecutionRecord {
    const record =
      typeof execution === "object" && execution !== null
        ? boundServerExecutions.get(execution)
        : undefined;

    if (
      !record ||
      record.parent !== this ||
      record.custody !== this.moduleCustody ||
      this.executionReservations.get(execution) !== record.nativeLifetime ||
      serverExecutionScopes.get(record.scope) !== record ||
      actualExecutionContexts.get(record.actual) !== record
    )
      throw new TypeError("The native execution belongs to another module parent");

    this.ownerForEntry(record.entry);

    if (record.executionKind === "request") {
      if (
        this.requestExecutions.get(record.policyContext) !== record ||
        this.requestReservations.get(record.carrier)?.lifetime !== record.nativeLifetime
      )
        throw new TypeError(
          "The native request execution has no exact admitted request reservation",
        );
    } else if (record.nativeLifetime.ownerKey !== execution) {
      throw new TypeError("The native execution has no matching physical child reservation");
    }

    if (record.state === "finished" || record.state === "unacknowledged")
      throw new TypeError("The native execution is no longer admitted");

    return record;
  }

  private createExecutionFrame(
    record: NativeServerExecutionRecord,
    producer: ActualProducerContext,
  ): NativeExecutionFrame {
    const common = {
      parent: this,
      entry: record.entry,
      custody: record.custody,
      execution: record.actual.execution,
      scope: record.scope,
      actual: record.actual,
      producer,
    };

    if (record.executionKind === "static-build") {
      if (record.backend.kind !== "none" || record.sourceKind !== "static-build")
        throw new TypeError("A static execution requires its explicit no-backend frame");

      return Object.freeze({
        ...common,
        sourceKind: "static-build",
        executionKind: "static-build",
        nativeLifetime: record.nativeLifetime,
        backend: { kind: "none" as const },
      });
    }

    if (record.executionKind === "static-render") {
      if (
        record.backend.kind !== "none" ||
        record.sourceKind !== "provider-job" ||
        record.associationBinding === undefined ||
        record.associationParentExecution === undefined
      )
        throw new TypeError("A static render requires its same-entry configured association");

      return Object.freeze({
        ...common,
        sourceKind: "provider-job",
        executionKind: "static-render",
        nativeLifetime: record.nativeLifetime,
        backend: { kind: "none" as const },
      });
    }

    if (record.backend.kind !== "configured")
      throw new TypeError(
        "A configured producer frame requires its authenticated provider binding",
      );

    if (record.executionKind === "provider-job" && record.sourceKind === "provider-job")
      return Object.freeze({
        ...common,
        sourceKind: "provider-job",
        executionKind: "provider-job",
        nativeLifetime: record.nativeLifetime,
        backend: record.backend,
      });

    if (
      record.executionKind === "server-operation" &&
      (record.sourceKind === "request" || record.sourceKind === "provider-job")
    )
      return Object.freeze({
        ...common,
        sourceKind: record.sourceKind,
        executionKind: "server-operation",
        nativeLifetime: record.nativeLifetime,
        backend: record.backend,
      });

    throw new TypeError("A native execution has an unsupported source and producer pairing");
  }

  private serverExecutionContext(record: NativeServerExecutionRecord): ServerExecutionContext {
    const execution = record.actual.execution;
    const context: ServerExecutionContext = Object.freeze({
      execution,
      scope: record.scope,
      actual: record.actual,
      policyContext: record.policyContext,
      bindHostOwner: (owner: Owner<RuntimeServices>) =>
        bindServerExecutionOwner(record.policyContext, record.nativeLifetime, owner),
      bindDataIdentity: (
        owner: Owner<RuntimeServices>,
        application: DataApplication | undefined,
        security: DataSecurity | undefined,
      ) => {
        if ((application === undefined) !== (security === undefined))
          throw new TypeError("A server execution Data identity requires its complete actual pair");

        const identity =
          application === undefined || security === undefined
            ? undefined
            : { application, security };

        bindServerExecutionDataIdentity(
          record.policyContext,
          record.nativeLifetime,
          owner,
          record.dataBinding,
          identity,
        );
      },
      beginApplicationImport: (entry: object, routeId: string) =>
        this.beginNativeApplicationImport(entry, routeId),
    });

    return context;
  }

  runWithServerScope<Result>(execution: BoundServerExecution, callback: () => Result): Result {
    const record = this.executionFor(execution);
    const producer = record.producer;
    const frame = record.frame;

    if (
      !producer ||
      producer.admission !== "open" ||
      !frame ||
      frame.execution !== execution ||
      frame.actual !== record.actual ||
      this.executionFrames.get(record.executionKind === "request" ? record.carrier : execution) !==
        frame
    )
      throw new TypeError("A server scope requires its exact active execution producer");

    if (typeof callback !== "function")
      throw new TypeError("A server scope requires its fixed callback");

    const carrier = record.executionKind === "request" ? record.carrier : execution;

    return this.requestScope!.run(carrier, callback);
  }

  private finishExecutionProducer(
    record: NativeServerExecutionRecord,
    outcome: "fulfilled" | "rejected",
  ): void {
    if (record.state === "unacknowledged") return;

    record.settlementState = outcome;
    if (record.producer) record.producer.admission = "closed";

    try {
      this.closeExecutionAdmission(record.actual.execution);
      this.beginExecutionClose(record.actual.execution);
      void this.finishExecutionAdmission(record.actual.execution).catch(() => undefined);
      this.finishExecutionIfObserved(record);
    } catch (reason) {
      record.observerFailure ??= { reason };
      record.state = "unacknowledged";
    }
  }

  private failExecutionProducerStart(record: NativeServerExecutionRecord, reason: unknown): void {
    const failures: unknown[] = [];

    try {
      const failure = record.nativeUse.failInvocation(reason);

      if (failure) failures.push(failure.reason);
    } catch (cleanupFailure) {
      failures.push(cleanupFailure);
    }

    record.settlementState = "rejected";

    try {
      this.retireFailedExecutionStart(record, reason);
    } catch (cleanupFailure) {
      failures.push(cleanupFailure);
    }

    if (failures.length > 0) {
      this.record.cleanupFailures.push(...failures);
      record.observerFailure ??= { reason: failures[0] };
      record.state = "unacknowledged";
    }
  }

  private retireFailedExecutionStart(record: NativeServerExecutionRecord, reason: unknown): void {
    record.state = "closing";
    record.operationRetirementState = "pending";

    if (!record.sessionLifetime) {
      record.operationRetirementState = "fulfilled";
    } else {
      let original: Promise<void>;

      try {
        original = record.sessionLifetime.retire(reason);
      } catch (cleanupFailure) {
        record.observerFailure ??= { reason: cleanupFailure };
        record.operationRetirementState = "unacknowledged";
        record.state = "unacknowledged";
        return;
      }

      record.retired = original;

      try {
        nativeReflectApply(nativePromiseThen, original, [
          () => {
            record.operationRetirementState = "fulfilled";
            this.finishExecutionIfObserved(record);
          },
          (cleanupFailure: unknown) => {
            record.operationRetirementState = "rejected";
            record.operationRetirementFailure = { reason: cleanupFailure };
            this.finishExecutionIfObserved(record);
          },
        ]);
      } catch (cleanupFailure) {
        record.observerFailure ??= { reason: cleanupFailure };
        record.operationRetirementState = "unacknowledged";
        record.state = "unacknowledged";
        return;
      }
    }

    try {
      this.closeExecutionAdmission(record.actual.execution);
      this.beginExecutionClose(record.actual.execution);
      void this.finishExecutionAdmission(record.actual.execution).catch(() => undefined);
      this.finishExecutionIfObserved(record);
    } catch (cleanupFailure) {
      record.observerFailure ??= { reason: cleanupFailure };
      record.state = "unacknowledged";
    }
  }

  private finishExecutionIfObserved(record: NativeServerExecutionRecord): void {
    if (record.state === "finished") return;

    if (
      record.settlementState === "pending" ||
      record.settlementState === "missing" ||
      record.settlementState === "unacknowledged" ||
      record.operationRetirementState === "pending" ||
      record.operationRetirementState === "missing" ||
      record.operationRetirementState === "unacknowledged" ||
      record.nativeRetirementState === "pending" ||
      record.nativeRetirementState === "unacknowledged" ||
      record.observerFailure ||
      record.uses.size > 0
    )
      return;

    const failures: unknown[] = [];
    const operationFailure = record.operationRetirementFailure;
    const nativeFailure = record.nativeRetirementFailure;

    if (record.operationRetirementState === "rejected" && operationFailure)
      failures.push(operationFailure.reason);

    if (
      record.nativeRetirementState === "rejected" &&
      nativeFailure &&
      (!operationFailure || nativeFailure.reason !== operationFailure.reason)
    )
      failures.push(nativeFailure.reason);

    if (
      record.shutdownFailure &&
      !failures.some((reason) => reason === record.shutdownFailure!.reason)
    )
      failures.push(record.shutdownFailure.reason);

    if (failures.length > 0) this.executionFailures.push(...failures);

    try {
      record.nativeUse.complete();
    } catch (reason) {
      record.observerFailure = { reason };
      record.state = "unacknowledged";

      return;
    }

    record.state = "finished";

    if (record.producer) {
      record.producer.admission = "closed";
      actualProducerContexts.delete(record.producer.context);
    }

    record.uses.clear();
    this.executionFrames.delete(record.actual.execution);
    boundServerExecutions.delete(record.actual.execution);
    serverExecutionScopes.delete(record.scope);
    actualExecutionContexts.delete(record.actual);
    this.executionReservations.delete(record.actual.execution);
    releaseServerExecutionContext(record.policyContext);
    this.activeExecutions.delete(record);
    this.finishClose();
  }

  private closeRequestExecutionAdmission(record: NativeRequestExecutionRecord): void {
    if (record.admissionClosed) return;

    record.admissionClosed = true;
    if (record.producer) record.producer.admission = "closed";
    if (record.state === "running") record.state = "closing";
  }

  private releaseRequestExecutionRecord(record: NativeRequestExecutionRecord): void {
    if (record.state === "finished") return;

    if (record.uses.size > 0) {
      record.state = "unacknowledged";
      record.observerFailure ??= {
        reason: new TypeError("A request execution retired before its provider command uses"),
      };
      this.closeRequestExecutionAdmission(record);
      return;
    }

    this.closeRequestExecutionAdmission(record);
    record.state = "finished";
    record.uses.clear();
    this.executionFrames.delete(record.carrier);
    actualProducerContexts.delete(record.producer!.context);
    boundServerExecutions.delete(record.actual.execution);
    serverExecutionScopes.delete(record.scope);
    actualExecutionContexts.delete(record.actual);
    this.executionReservations.delete(record.actual.execution);
    this.requestExecutions.delete(record.policyContext);
    this.activeRequestExecutions.delete(record);
    releaseServerRequestExecutionContext(record.policyContext);
  }

  private requestCompositionSession(
    entry: object,
    request: Request,
    use: NativeHttpRequestUseV1,
    lifetime: PhysicalNativeRequestLifetime,
  ): NativeRequestCompositionSessionV1 | undefined {
    const admission = this.requestImportAdmission;

    if (!admission) return undefined;

    const reservation = requestImportWeakMapRead(this.requestReservations, lifetime);
    const binding = reservation?.hostBinding;

    if (!binding) return undefined;

    if (
      admission.entry !== entry ||
      !admission.manifest ||
      !admission.loadComposition ||
      !reservation ||
      reservation.entry !== entry ||
      reservation.request !== request ||
      reservation.use !== use ||
      reservation.lifetime !== lifetime ||
      binding.entry !== entry ||
      this.requests.get(use) !== lifetime
    )
      throw new TypeError("The Native composition has no exact Host-bound request use");

    this.httpWork.assertRequestUse(entry, request, use);

    if (
      !RequestImportURL ||
      !requestImportRequestUrlGetter ||
      !requestImportUrlPathname?.get ||
      !requestImportUrlPathname.set
    )
      throw new TypeError("The Native composition cannot read its original request URL");

    const originalUrl = nativeReflectApply(requestImportRequestUrlGetter, request, []);

    if (typeof originalUrl !== "string")
      throw new TypeError("The Native composition request has no original URL");

    const url = new RequestImportURL(originalUrl);
    const pathname = nativeReflectApply(requestImportUrlPathname.get, url, []) as string;
    const prefix = binding.pathname === "/" ? "" : binding.pathname;
    const hasPrefix =
      nativeReflectApply(requestImportStringSlice, pathname, [0, prefix.length + 1]) ===
      prefix + "/";

    if (prefix && pathname !== prefix && !hasPrefix) return undefined;

    const relativePath =
      nativeReflectApply(requestImportStringSlice, pathname, [prefix.length]) || "/";

    nativeReflectApply(requestImportUrlPathname.set, url, [relativePath]);

    const page = matchNativeRequestRoute(admission.manifest, url);

    if (!page) return undefined;

    const routeId = page.leaf.id;
    const rows: NativeRequestImportWitnessSiteV1[] = [];

    for (let index = 0; index < admission.witness.sites.length; index++) {
      const row = admission.witness.sites[index]!;

      if (row.view === "page" && row.routeId === routeId)
        requestImportObjectDefineProperty(rows, `${rows.length}`, {
          value: row,
          enumerable: true,
          writable: true,
          configurable: true,
        });
    }

    if (rows.length === 0) return undefined;

    return requestImportObjectFreeze({
      loadComposition: (
        requestedRouteId: string,
        view: NativeRequestImportView,
        contextMountPath: string,
      ): NativeRequestCompositionLoadUseV1 => {
        if (
          requestedRouteId !== routeId ||
          view !== "page" ||
          contextMountPath !== binding.pathname ||
          this.requestImportAdmission !== admission ||
          reservation.hostBinding !== binding ||
          reservation.compositionLoad !== undefined ||
          !lifetime.allowsModuleConstruction(this.nativeWork) ||
          this.applicationImportsSealed
        )
          throw new TypeError("The Native composition does not match its selected request");

        this.httpWork.assertRequestUse(entry, request, use);

        const load: NativeRequestCompositionLoadRecord = {
          routeId,
          view,
          state: "invoking",
        };
        const importRecord: NativeApplicationImportRecord = {
          parent: this,
          entry,
          reservation: lifetime,
          routeId,
          state: "admitted",
          fulfillmentObserver: (namespace) => {
            try {
              this.issueRequestImportThunks(reservation, namespace, rows);
              load.state = "fulfilled";
            } catch (reason) {
              load.state = "unacknowledged";
              load.failure = { reason };
              throw reason;
            }
          },
          observationFailure: (reason) => {
            load.state = "unacknowledged";
            load.failure = { reason };
          },
        };

        reservation.compositionLoad = load;
        this.applicationImports.add(importRecord);

        let original: Promise<unknown>;

        try {
          original = nativeReflectApply(admission.loadComposition!, undefined, [
            routeId,
            view,
          ]) as Promise<unknown>;
        } catch (reason) {
          load.state = "unacknowledged";
          load.failure = { reason };

          try {
            this.failNativeApplicationImport(importRecord, reason);
          } catch (failure) {
            throw new AggregateError(
              [reason, failure],
              "The Native composition import and failure retention failed",
              { cause: reason },
            );
          }

          throw reason;
        }

        if (!nativePromiseBrand || !nativePromiseBrand(original)) {
          const reason = new TypeError(
            "The fixed Native composition loader did not return its original Promise",
          );

          load.state = "unacknowledged";
          load.failure = { reason };
          this.failNativeApplicationImport(importRecord, reason);
          throw reason;
        }

        load.original = original;
        load.state = "observing";

        try {
          this.observeNativeApplicationImport(importRecord, original);
        } catch (reason) {
          load.state = "unacknowledged";
          load.failure = { reason };
        }

        return requestImportObjectFreeze({
          original,
          assertReady: () => {
            if (load.failure) throw load.failure.reason;

            if (load.state !== "fulfilled")
              throw new TypeError("The original Native composition has no completed issuance");
          },
        });
      },
    });
  }

  private issueRequestImportThunks(
    reservation: NativeRequestImportUseRecord,
    namespace: unknown,
    rows: readonly NativeRequestImportWitnessSiteV1[],
  ): void {
    if (namespace === null || typeof namespace !== "object")
      throw new TypeError("The original Native composition has no module namespace");

    if (
      reservation.parent !== this ||
      !reservation.hostBinding ||
      !reservation.lifetime.allowsModuleConstruction(this.nativeWork) ||
      this.requests.get(reservation.use) !== reservation.lifetime
    )
      throw new TypeError("The Native composition lost its admitted request reservation");

    this.httpWork.assertRequestUse(reservation.entry, reservation.request, reservation.use);

    for (let index = 0; index < rows.length; index++) {
      const row = rows[index]!;
      const exported = requestImportObjectGetOwnPropertyDescriptor(
        namespace,
        row.compositionExport,
      );

      if (!exported || !("value" in exported) || !requestImportArrayIsArray(exported.value))
        throw new TypeError("The original Native composition has no direct descriptor export");

      const descriptors = exported.value as readonly unknown[];
      const thunks = readNativeRequestImportCarrier(descriptors);
      const thunk = thunks[row.carrierIndex];

      if (typeof thunk !== "function" || requestImportWeakMapRead(reservation.issuedThunks, thunk))
        throw new TypeError("The Native composition did not issue one unique selected thunk");

      requestImportWeakMapWrite(reservation.issuedThunks, thunk, {
        witness: row,
        namespace,
        descriptors,
      });
    }
  }

  runRequestSessionLifetime<Result extends { readonly retired: Promise<void> }>(
    custody: object,
    entry: object,
    request: Request,
    use: NativeHttpRequestUseV1,
    operation: (
      lifetime: ServerRenderSessionLifetime,
      requestExecutionContext: ServerRequestExecutionContext,
      actualExecutionContext: ActualExecutionContext,
      requestComposition?: NativeRequestCompositionSessionV1,
    ) => Result,
  ): Result {
    if (moduleCustodies.get(custody) !== this)
      throw new TypeError("A native session requires its exact module custody");

    this.assertRequestScopeAdmitted();

    if (typeof operation !== "function")
      throw new TypeError("The native request session requires its fixed operation");

    this.ownerForEntry(entry);
    this.httpWork.claimSessionConstruction(entry, request, use);

    const reservation = this.requests.get(use);

    if (!reservation)
      throw new TypeError("The exact native request has no reserved session lifetime");

    let lifetime: ServerRenderSessionLifetime;

    try {
      lifetime = acquireAdmittedServerRenderSessionLifetime(reservation);
    } catch (reason) {
      this.record.cleanupFailures.push(reason);
      throw reason;
    }

    const execution = Object.freeze(Object.create(null)) as BoundServerExecution;
    let requestExecutionContext: ServerRequestExecutionContext;

    try {
      requestExecutionContext = issueServerRequestExecutionContext(
        this,
        entry,
        custody,
        request,
        use,
        reservation,
        execution,
      );
    } catch (reason) {
      this.retireFailedSessionStart(lifetime);
      throw reason;
    }

    let actualExecutionContext: ActualExecutionContext;
    let requestRecord: NativeRequestExecutionRecord;

    try {
      const binding = this.entryBackendBindings.get(entry);

      if (binding !== undefined) serverBackendBindingFor(binding, this, entry, custody);

      const scope = Object.freeze(Object.create(null)) as ServerScopeHandle;
      const backend: BackendSelection =
        binding === undefined ? { kind: "none" } : { kind: "configured", binding };

      actualExecutionContext = Object.freeze({
        binding,
        scope,
        execution,
      }) as ActualExecutionContext;
      const producerContext = Object.freeze(Object.create(null)) as ActualProducerContext;
      const frame: NativeExecutionFrame = Object.freeze({
        parent: this,
        entry,
        custody,
        execution,
        scope,
        actual: actualExecutionContext,
        producer: producerContext,
        sourceKind: "request",
        executionKind: "request",
        nativeLifetime: reservation,
        request,
        requestUse: use,
        backend,
      });
      const producerRecord: ActualProducerContextRecord = {
        context: producerContext,
        execution,
        kind: "request",
        frame,
        admission: "open",
      };

      requestRecord = {
        parent: this,
        entry,
        custody,
        sourceKind: "request",
        executionKind: "request",
        scope,
        actual: actualExecutionContext,
        policyContext: requestExecutionContext,
        backend,
        nativeLifetime: reservation,
        request,
        requestUse: use,
        carrier: reservation,
        admittedBeforeClose: !this.closing,
        uses: new Set(),
        producer: producerRecord,
        frame,
        state: "running",
        admissionClosed: false,
      };

      boundServerExecutions.set(execution, requestRecord);
      serverExecutionScopes.set(scope, requestRecord);
      actualExecutionContexts.set(actualExecutionContext, requestRecord);
      actualProducerContexts.set(producerContext, producerRecord);
      this.executionReservations.set(execution, reservation);
      this.executionFrames.set(reservation, frame);
      this.requestExecutions.set(requestExecutionContext, requestRecord);
      this.activeRequestExecutions.add(requestRecord);
    } catch (reason) {
      releaseServerRequestExecutionContext(requestExecutionContext);
      this.retireFailedSessionStart(lifetime);
      throw reason;
    }

    const sessionOperation: RequestSessionOperationRecord = {
      requestExecutionContext,
      actualExecutionContext,
      state: "invoking",
    };

    this.requestSessionOperations.add(sessionOperation);

    let result: Result;

    try {
      result = this.requestScope!.run(reservation, () => {
        const requestComposition = this.requestCompositionSession(entry, request, use, reservation);

        return requestComposition === undefined
          ? operation(lifetime, requestExecutionContext, actualExecutionContext)
          : operation(
              lifetime,
              requestExecutionContext,
              actualExecutionContext,
              requestComposition,
            );
      });
    } catch (reason) {
      sessionOperation.state = "rejected";
      this.requestSessionOperations.delete(sessionOperation);
      this.closeRequestExecutionAdmission(requestRecord);
      this.retireFailedSessionStart(lifetime, requestExecutionContext);
      throw reason;
    }

    sessionOperation.state = "pending";

    let original: Promise<void>;
    let settled: Promise<unknown> | undefined;

    try {
      if (result === null || typeof result !== "object")
        throw new TypeError(
          "The native request session result requires its original operation record",
        );

      const fields = Object.getOwnPropertyDescriptors(result);
      const names = Reflect.ownKeys(fields);
      const retiredField = fields.retired;

      if (
        !retiredField ||
        !("value" in retiredField) ||
        !(retiredField.value instanceof NativePromise)
      )
        throw new TypeError(
          "The native request session result requires its original retirement Promise",
        );

      original = retiredField.value as Promise<void>;

      if (requestRecord.backend.kind === "configured") {
        if (
          names.length !== 3 ||
          names.some((name) => name !== "result" && name !== "settled" && name !== "retired") ||
          !fields.result ||
          !("value" in fields.result) ||
          !fields.settled ||
          !("value" in fields.settled) ||
          !(fields.result.value instanceof NativePromise) ||
          !(fields.settled.value instanceof NativePromise)
        )
          throw new TypeError(
            "A configured request producer requires its original result, settled, and retired Promises",
          );

        settled = fields.settled.value as Promise<unknown>;
        requestRecord.settlementState = "pending";
      }
    } catch (reason) {
      sessionOperation.state = "unacknowledged";
      sessionOperation.failure = { reason };
      this.closeRequestExecutionAdmission(requestRecord);
      this.finishClose();
      throw reason;
    }

    sessionOperation.original = original;
    requestRecord.retired = original;

    if (settled !== undefined) {
      requestRecord.settled = settled;

      try {
        nativeReflectApply(nativePromiseThen, settled, [
          () => {
            requestRecord.settlementState = "fulfilled";
            this.closeRequestExecutionAdmission(requestRecord);
          },
          () => {
            requestRecord.settlementState = "rejected";
            this.closeRequestExecutionAdmission(requestRecord);
          },
        ]);
      } catch (reason) {
        requestRecord.settlementState = "rejected";
        requestRecord.observerFailure = { reason };
        requestRecord.state = "unacknowledged";
        this.closeRequestExecutionAdmission(requestRecord);
        sessionOperation.state = "unacknowledged";
        sessionOperation.failure = { reason };
      }
    }

    try {
      nativeReflectApply(nativePromiseThen, original, [
        () => {
          sessionOperation.state = "fulfilled";
          sessionOperation.original = undefined;
          this.releaseRequestExecutionRecord(requestRecord);
          this.requestSessionOperations.delete(sessionOperation);
          this.finishClose();
        },
        (_reason: unknown) => {
          sessionOperation.state = "rejected";
          sessionOperation.original = undefined;
          this.releaseRequestExecutionRecord(requestRecord);
          this.requestSessionOperations.delete(sessionOperation);
          this.finishClose();
        },
      ]);
    } catch (reason) {
      sessionOperation.state = "unacknowledged";
      sessionOperation.failure ??= { reason };
      requestRecord.observerFailure ??= { reason };
      this.closeRequestExecutionAdmission(requestRecord);
      this.finishClose();
      return result;
    }

    return result;
  }

  assertCheckedSourceOwnerBinding(
    owner: Owner<RuntimeServices>,
    binding: ServerSourceOwnerBinding,
  ): NativeExecutionRecord {
    if (readServerSourceOwnerBinding(owner) !== binding)
      throw new TypeError("A checked source requires its actual Owner policy association");

    const record = this.executionFor(binding.execution);

    if (
      this.closing ||
      binding.parent !== this ||
      binding.entry !== record.entry ||
      binding.custody !== record.custody ||
      binding.reservation !== record.nativeLifetime ||
      binding.context !== record.policyContext ||
      (binding.kind === "request") !== (record.executionKind === "request")
    )
      throw new TypeError("A checked source requires its exact admitted native execution");

    this.assertProviderProducerFrame(record.actual, record);

    return record;
  }

  // Host close fences provider calls immediately. The original request can still
  // finish its source-free response while its own physical child remains open.
  assertEmptyResponseCapture(
    owner: Owner<RuntimeServices>,
    binding: RequestSourceBinding,
  ): NativeRequestExecutionRecord {
    owner.assertActive();

    if (
      readOwnerCleanupDisposition(owner).state !== "not-started" ||
      !physicalOwnerAdmissionOpen(owner) ||
      readServerSourceOwnerBinding(owner) !== binding ||
      physicalNativeRequestForOwner(owner) !== binding.reservation ||
      physicalNativeExecutionForOwner(owner) !== undefined ||
      readServerRequestExecutionOwner(binding.context, binding.reservation) !== owner
    )
      throw new TypeError("A response capture requires its original live Host Owner");

    const record = this.executionFor(binding.execution);
    const frame = this.currentExecutionFrame();

    if (
      record.executionKind !== "request" ||
      !record.admittedBeforeClose ||
      !record.retired ||
      record.observerFailure ||
      record.failure ||
      !requestSignal ||
      !signalAborted ||
      nativeReflectApply(
        signalAborted,
        nativeReflectApply(requestSignal, record.request, []),
        [],
      ) ||
      (record.backend.kind === "configured" && record.settlementState !== "pending") ||
      !this.activeRequestExecutions.has(record) ||
      binding.parent !== this ||
      binding.entry !== record.entry ||
      binding.custody !== record.custody ||
      binding.context !== record.policyContext ||
      binding.reservation !== record.nativeLifetime ||
      frame?.executionKind !== "request" ||
      frame !== record.frame ||
      frame.actual !== record.actual ||
      frame.request !== record.request ||
      frame.requestUse !== record.requestUse ||
      record.producer?.frame !== frame ||
      record.state !== (this.closing ? "closing" : "running") ||
      record.admissionClosed !== this.closing ||
      record.producer.admission !== (this.closing ? "closed" : "open")
    )
      throw new TypeError("A response capture requires its original pending request frame");

    this.httpWork.assertRequestUse(record.entry, record.request, record.requestUse);
    this.assertRequestResponseProductionAdmission(record.requestUse);

    return record;
  }

  private assertProviderProducerFrame(
    context: ActualExecutionContext,
    record: NativeExecutionRecord,
  ): void {
    const producer = record.producer;
    const frame = record.frame;
    const carrier = record.executionKind === "request" ? record.carrier : record.actual.execution;

    if (
      this.closing ||
      actualExecutionContexts.get(context) !== record ||
      record.actual !== context ||
      !producer ||
      producer.admission !== "open" ||
      record.admissionClosed ||
      (record.state !== "running" && record.state !== "admitted") ||
      !frame ||
      frame.execution !== context.execution ||
      frame.actual !== context ||
      this.executionFrames.get(carrier) !== frame ||
      this.requestScope?.getStore() !== carrier
    )
      throw new TypeError("A provider command requires its exact active producer frame");
  }

  matchesProviderInvocationFrame(use: ProviderOperationUseRecord): boolean {
    try {
      this.assertProviderProducerFrame(use.actual, use.execution);
      return true;
    } catch {
      return false;
    }
  }

  matchesServingBuild(context: ActualExecutionContext, buildIdentity: string): boolean {
    try {
      const record = this.executionFor(context.execution);

      if (
        record.actual !== context ||
        record.executionKind !== "request" ||
        record.backend.kind !== "configured" ||
        context.binding === undefined ||
        record.backend.binding !== context.binding ||
        this.buildIdentity !== buildIdentity
      )
        return false;

      this.assertProviderProducerFrame(context, record);
      assertServerRequestExecutionReady(record.policyContext, record.nativeLifetime);
      serverBackendBindingFor(context.binding, this, record.entry, record.custody);
      return true;
    } catch {
      return false;
    }
  }

  matchesProviderJobBuild(context: ActualExecutionContext, buildIdentity: string): boolean {
    try {
      const record = this.executionFor(context.execution);

      if (
        record.actual !== context ||
        record.executionKind !== "provider-job" ||
        record.sourceKind !== "provider-job" ||
        record.state !== "running" ||
        record.backend.kind !== "configured" ||
        context.binding === undefined ||
        record.backend.binding !== context.binding ||
        this.entryBackendBindings.get(record.entry) !== context.binding ||
        !record.nativeLifetime.allowsFreshExecution() ||
        this.buildIdentity !== buildIdentity
      )
        return false;

      this.assertProviderProducerFrame(context, record);
      const frame = record.frame;

      if (
        !frame ||
        frame.sourceKind !== "provider-job" ||
        frame.executionKind !== "provider-job" ||
        frame.backend.kind !== "configured" ||
        frame.backend.binding !== context.binding
      )
        return false;

      serverBackendBindingFor(context.binding, this, record.entry, record.custody);
      return true;
    } catch {
      return false;
    }
  }

  configuredStaticScopeFor(context: ActualExecutionContext): ActualConfiguredStaticScope | null {
    try {
      const record = this.executionFor(context.execution);

      if (
        record.actual !== context ||
        record.executionKind !== "request" ||
        record.backend.kind !== "configured" ||
        context.binding === undefined ||
        record.backend.binding !== context.binding
      )
        return null;

      this.assertProviderProducerFrame(context, record);
      const dataSecurityKind = readServerRequestDataSecurityKind(
        record.policyContext,
        record.nativeLifetime,
      );
      const authenticated = serverBackendBindingFor(
        context.binding,
        this,
        record.entry,
        record.custody,
      );

      if (
        !Object.isFrozen(authenticated.configuration) ||
        !Object.isFrozen(authenticated.configuration.resources)
      )
        return null;

      return Object.freeze({ configuration: authenticated.configuration, dataSecurityKind });
    } catch {
      return null;
    }
  }

  captureStaticCacheAssociation(
    context: ActualExecutionContext,
    owner: Owner<RuntimeServices>,
    association: StaticCacheAssociation | null,
  ): DataBindingEnvironment | undefined {
    const capturedAssociation = snapshotStaticCacheAssociation(association);
    const configuration = this.staticRenderAssociationConfiguration(context, owner);
    const identity = readServerSourceOwnerDataIdentity(owner);
    const environment = currentDataBindingEnvironmentOrNone(owner.context);

    if (environment === undefined) {
      if (identity.kind !== "unbound" || capturedAssociation !== null)
        throw new TypeError("An unbound static render cannot claim a Data cache association");

      return undefined;
    }

    if (identity.kind !== "bound")
      throw new TypeError("A bound static render requires its actual Data identity");

    const identitySecurity =
      identity.security.kind === "none" ? undefined : identity.security.partition;

    if (
      identity.application !== environment.application ||
      identitySecurity !== environment.security
    )
      throw new TypeError("The current Data environment differs from the render Owner identity");

    if (capturedAssociation === null)
      throw new TypeError("A bound static render requires its explicit cache association");

    const associationSecurity =
      capturedAssociation.security.kind === "none"
        ? undefined
        : capturedAssociation.security.partition;

    if (
      capturedAssociation.application !== environment.application ||
      associationSecurity !== environment.security ||
      capturedAssociation.scope.applicationId !== configuration.applicationId ||
      capturedAssociation.scope.publicationId !== configuration.publicationId ||
      capturedAssociation.scope.partitionId !== configuration.partitionId
    )
      throw new TypeError(
        "The static-cache association differs from its actual Data or provider scope",
      );

    return environment;
  }

  assertCurrentStaticCacheAssociation(
    context: ActualExecutionContext,
    owner: Owner<RuntimeServices>,
    association: StaticCacheAssociation | null,
    captured: DataBindingEnvironment | undefined,
  ): void {
    const current = this.captureStaticCacheAssociation(context, owner, association);

    if (current !== captured)
      throw new TypeError(
        "The static render Data environment changed during its asynchronous work",
      );
  }

  staticCacheScopeFor(context: ActualExecutionContext): StaticCacheScope {
    const { configuration } = this.staticRenderProviderConfiguration(context);

    return Object.freeze({
      applicationId: configuration.applicationId,
      publicationId: configuration.publicationId,
      partitionId: configuration.partitionId,
    });
  }

  staticSelectionScopeFor(context: ActualExecutionContext): ActualStaticSelectionScopeV1 {
    const { configuration } = this.staticRenderProviderConfiguration(context);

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

  captureRequestStaticCacheAssociation(
    context: ActualExecutionContext,
    owner: Owner<RuntimeServices>,
    association: StaticCacheAssociation | null,
  ): DataBindingEnvironment | undefined {
    const capturedAssociation = snapshotStaticCacheAssociation(association);
    const { record, configuration } = this.staticRequestAssociationConfiguration(context, owner);

    if (record.staticCacheAssociation !== undefined)
      throw new TypeError("A request Owner captures one static-cache association");

    const environment = this.validateStaticCacheAssociation(
      owner,
      configuration,
      capturedAssociation,
    );

    record.staticCacheAssociation = Object.freeze({
      association: capturedAssociation,
      environment,
    });

    return environment;
  }

  assertCurrentRequestStaticCacheAssociation(
    context: ActualExecutionContext,
    owner: Owner<RuntimeServices>,
  ): void {
    const { record, configuration } = this.staticRequestAssociationConfiguration(context, owner);
    const captured = record.staticCacheAssociation;

    if (!captured) throw new TypeError("A request Owner has no captured static-cache association");

    const current = this.validateStaticCacheAssociation(owner, configuration, captured.association);

    if (current !== captured.environment)
      throw new TypeError(
        "The current request Data environment differs from its captured association",
      );
  }

  admitStaticGeneration(
    context: ActualExecutionContext,
    owner: Owner<RuntimeServices>,
    request: StaticGenerationAdmissionRequestV1,
  ): StaticGenerationAdmissionOperationV1 {
    const normalized = staticAuthorityPayloadCodec.readStaticGenerationAdmissionRequestV1(request);

    if (!normalized)
      throw new TypeError("Static generation admission requires a canonical selected-row request");

    this.staticRequestAssociationConfiguration(context, owner);
    this.assertCurrentRequestStaticCacheAssociation(context, owner);
    return {
      result: Promise.resolve({ kind: "unavailable" }),
      settled: Promise.resolve(),
      retired: Promise.resolve(),
    };
  }

  private validateStaticCacheAssociation(
    owner: Owner<RuntimeServices>,
    configuration: StaticProviderConfiguration,
    association: StaticCacheAssociation | null,
  ): DataBindingEnvironment | undefined {
    const identity = readServerSourceOwnerDataIdentity(owner);
    const environment = currentDataBindingEnvironmentOrNone(owner.context);

    if (environment === undefined) {
      if (identity.kind !== "unbound" || association !== null)
        throw new TypeError("An unbound request cannot claim a Data cache association");

      return undefined;
    }

    if (identity.kind !== "bound")
      throw new TypeError("A bound request requires its actual Data identity");

    const identitySecurity =
      identity.security.kind === "none" ? undefined : identity.security.partition;

    if (
      identity.application !== environment.application ||
      identitySecurity !== environment.security
    )
      throw new TypeError("The current request Data environment differs from its Owner identity");

    if (association === null)
      throw new TypeError("A bound static-cache request requires its explicit Data association");

    const associationSecurity =
      association.security.kind === "none" ? undefined : association.security.partition;

    if (
      association.application !== environment.application ||
      associationSecurity !== environment.security ||
      association.scope.applicationId !== configuration.applicationId ||
      association.scope.publicationId !== configuration.publicationId ||
      association.scope.partitionId !== configuration.partitionId
    )
      throw new TypeError(
        "The request static-cache association differs from its actual Data or provider scope",
      );

    return environment;
  }

  private staticRequestAssociationConfiguration(
    context: ActualExecutionContext,
    owner: Owner<RuntimeServices>,
  ): {
    readonly record: NativeRequestExecutionRecord;
    readonly configuration: StaticProviderConfiguration;
  } {
    const record =
      typeof context === "object" && context !== null
        ? actualExecutionContexts.get(context)
        : undefined;
    const ownerBinding = readServerSourceOwnerBinding(owner);

    if (
      !record ||
      record.actual !== context ||
      record.executionKind !== "request" ||
      record.sourceKind !== "request" ||
      record.state !== "running" ||
      record.admissionClosed ||
      record.backend.kind !== "configured" ||
      context.binding !== record.backend.binding ||
      this.requestExecutions.get(record.policyContext) !== record ||
      this.requests.get(record.requestUse) !== record.carrier ||
      this.entryBackendBindings.get(record.entry) !== record.backend.binding ||
      ownerBinding?.kind !== "request" ||
      ownerBinding.context !== record.policyContext ||
      ownerBinding.execution !== record.actual.execution ||
      ownerBinding.parent !== this ||
      ownerBinding.entry !== record.entry ||
      ownerBinding.custody !== record.custody ||
      ownerBinding.reservation !== record.carrier
    )
      throw new TypeError("A static-cache request requires its exact live Native request Owner");

    owner.assertActive();
    this.assertProviderProducerFrame(context, record);
    assertServerRequestExecutionReady(record.policyContext, record.carrier);

    const authenticated = serverBackendBindingFor(
      record.backend.binding,
      this,
      record.entry,
      record.custody,
    );

    if (
      authenticated.mode !== "cloudflare-worker-read" ||
      authenticated.configuration.resources.provider !== "cloudflare" ||
      !Object.isFrozen(authenticated.configuration) ||
      !Object.isFrozen(authenticated.configuration.resources)
    )
      throw new TypeError(
        "A static-cache request requires its installed read-only Cloudflare binding",
      );

    return { record, configuration: authenticated.configuration };
  }

  private staticRenderAssociationConfiguration(
    context: ActualExecutionContext,
    owner: Owner<RuntimeServices>,
  ): StaticProviderConfiguration {
    const { record, configuration } = this.staticRenderProviderConfiguration(context);

    owner.assertActive();

    const ownerBinding = readServerSourceOwnerBinding(owner);

    if (
      !ownerBinding ||
      ownerBinding.kind !== "execution" ||
      ownerBinding.context !== record.policyContext ||
      ownerBinding.execution !== context.execution ||
      ownerBinding.parent !== this ||
      ownerBinding.entry !== record.entry ||
      ownerBinding.custody !== record.custody ||
      ownerBinding.reservation !== record.nativeLifetime
    )
      throw new TypeError("The static render Owner does not match its exact Native execution");

    return configuration;
  }

  private staticRenderProviderConfiguration(context: ActualExecutionContext): {
    readonly record: NativeServerExecutionRecord;
    readonly configuration: StaticProviderConfiguration;
  } {
    const contextRecord =
      typeof context === "object" && context !== null
        ? actualExecutionContexts.get(context)
        : undefined;
    const record = contextRecord === undefined ? undefined : this.executionFor(context.execution);
    const currentFrame = this.currentExecutionFrame();

    if (
      !record ||
      contextRecord !== record ||
      record.actual !== context ||
      record.executionKind !== "static-render" ||
      record.sourceKind !== "provider-job" ||
      record.backend.kind !== "none" ||
      record.associationBinding === undefined ||
      record.associationParentExecution === undefined ||
      record.state !== "running" ||
      record.admissionClosed ||
      !record.producer ||
      record.producer.admission !== "open" ||
      record.frame?.actual !== context ||
      currentFrame !== record.frame ||
      this.executionFrames.get(context.execution) !== record.frame
    )
      throw new TypeError("A static-cache check requires its exact active render producer scope");

    const parent = this.executionFor(record.associationParentExecution);

    if (
      parent.executionKind !== "provider-job" ||
      parent.sourceKind !== "provider-job" ||
      parent.entry !== record.entry ||
      parent.custody !== record.custody ||
      parent.backend.kind !== "configured" ||
      parent.actual.binding !== parent.backend.binding ||
      parent.backend.binding !== record.associationBinding ||
      parent.state !== "running" ||
      parent.admissionClosed ||
      !parent.producer ||
      parent.producer.admission !== "open" ||
      parent.frame === undefined ||
      parent.frame.sourceKind !== "provider-job" ||
      parent.frame.executionKind !== "provider-job" ||
      parent.frame.backend.kind !== "configured" ||
      parent.frame.backend.binding !== record.associationBinding ||
      this.executionFrames.get(record.associationParentExecution) !== parent.frame ||
      this.entryBackendBindings.get(record.entry) !== record.associationBinding
    )
      throw new TypeError("The configured provider parent no longer owns this static render");

    const authenticated = serverBackendBindingFor(
      record.associationBinding,
      this,
      record.entry,
      record.custody,
    );

    if (
      !Object.isFrozen(authenticated.configuration) ||
      !Object.isFrozen(authenticated.configuration.resources)
    )
      throw new TypeError(
        "The static render provider configuration is not an immutable installation",
      );

    return { record, configuration: authenticated.configuration };
  }

  private providerOperationIsOpen(record: ProviderOperationUseRecord): boolean {
    return (
      record.commandAdmission === "open" &&
      (record.state === "reserved" || record.state === "invoking" || record.state === "pending")
    );
  }

  private providerResourceFor(
    use: ProviderOperationUseRecord,
    token: ProviderCleanupToken,
  ): ProviderResourceRecord {
    const resource =
      typeof token === "object" && token !== null
        ? providerCleanupTokenRecords.get(token)
        : undefined;

    if (!resource || resource.use !== use)
      throw new TypeError("A provider cleanup token belongs to another command use");

    return resource;
  }

  private ownProviderResource(
    use: ProviderOperationUseRecord,
    resource: ProviderBodyResource,
  ): ProviderCleanupToken {
    if (!this.providerOperationIsOpen(use))
      throw new TypeError(
        "A provider command cannot admit another resource after its original settles",
      );

    if (resource === null || typeof resource !== "object")
      throw new TypeError("A provider body resource requires its actual reader");

    const fields = Object.getOwnPropertyDescriptors(resource);
    const names = Reflect.ownKeys(fields);
    const kind = fields.kind;
    const reader = fields.reader;

    if (
      names.length !== 2 ||
      names.some((name) => name !== "kind" && name !== "reader") ||
      !kind ||
      !("value" in kind) ||
      (kind.value !== "artifact-upload-body-stream" &&
        kind.value !== "provider-response-body-stream") ||
      !reader ||
      !("value" in reader) ||
      reader.value === null ||
      typeof reader.value !== "object"
    )
      throw new TypeError(
        "A provider body resource requires one supported kind and its actual reader",
      );

    const token = Object.freeze(Object.create(null)) as ProviderCleanupToken;
    const record: ProviderResourceRecord = {
      use,
      token,
      resource,
      reader: reader.value as ProviderBodyReader,
      state: "open",
      ownerState: "unhanded",
      handoffConstructionActive: false,
      handoffAssigned: false,
      readCompletion: "pending",
      consumerState: "missing",
      cancelState: "not-started",
      lockRelease: "not-started",
      lockReleaseAttempting: false,
      handoffFailed: false,
    };

    providerCleanupTokenRecords.set(token, record);
    use.resources.add(record);

    if (this.providerResourceShutdown) {
      record.cleanupRequested ??= this.providerResourceShutdown;

      try {
        this.cleanupProviderResource(use, token, this.providerResourceShutdown.reason);
      } catch {
        // The resource retains its exact cleanup failure.
      }
    }

    return token;
  }

  private startProviderResource(
    use: ProviderOperationUseRecord,
    token: ProviderCleanupToken,
  ): ProviderBodyReader {
    if (!this.providerOperationIsOpen(use))
      throw new TypeError("A provider resource cannot start after its command admission closes");

    const resource = this.providerResourceFor(use, token);

    if (
      resource.state !== "open" ||
      resource.ownerState !== "unhanded" ||
      resource.handoffConstructionActive ||
      resource.handoffAssigned ||
      resource.handoffFailed ||
      resource.cancelState !== "not-started" ||
      resource.lockRelease !== "not-started"
    )
      throw new TypeError("A provider resource consumer starts exactly once");

    resource.ownerState = "starting";
    resource.handoffConstructionActive = true;

    return resource.reader;
  }

  private handoffProviderResource(
    use: ProviderOperationUseRecord,
    token: ProviderCleanupToken,
    consumerOriginal: Promise<ProviderBodyOutcome>,
  ): void {
    const resource = this.providerResourceFor(use, token);

    if (
      resource.ownerState !== "starting" ||
      !resource.handoffConstructionActive ||
      resource.handoffAssigned ||
      resource.handoffFailed ||
      resource.consumerState !== "missing" ||
      resource.lockRelease !== "not-started"
    )
      throw new TypeError("A provider resource handoff requires its active consumer construction");

    if (!(consumerOriginal instanceof NativePromise))
      throw new TypeError(
        "A provider resource handoff requires its exact original consumer Promise",
      );

    resource.consumerOriginal = consumerOriginal;
    resource.consumerState = "pending";
    resource.handoffAssigned = true;
    resource.handoffConstructionActive = false;
    resource.ownerState = "handed-off";

    try {
      nativeReflectApply(nativePromiseThen, consumerOriginal, [
        (outcome: ProviderBodyOutcome) => {
          if (
            outcome === null ||
            typeof outcome !== "object" ||
            (outcome.kind !== "eof" && outcome.kind !== "cancelled")
          ) {
            const reason = new TypeError(
              "A provider body consumer must report actual EOF or cancellation",
            );

            resource.consumerState = "rejected";
            resource.readCompletion = "unacknowledged";
            resource.failure ??= { reason };
            use.cleanupFailures.push(reason);
          } else {
            resource.consumerState = "fulfilled";
            resource.readCompletion = outcome.kind;
          }

          this.finishProviderResourceWhenReady(resource);
        },
        (reason: unknown) => {
          resource.consumerState = "rejected";
          resource.readCompletion = "unacknowledged";
          resource.failure ??= { reason };
          use.cleanupFailures.push(reason);
          this.finishProviderResourceWhenReady(resource);
        },
      ]);
    } catch (reason) {
      resource.observerFailure = { reason };
      resource.consumerState = "unacknowledged";
      resource.readCompletion = "unacknowledged";
      resource.state = "unacknowledged";
      use.observerFailure ??= { reason };
      use.state = "unacknowledged";
      this.closeProviderCommandAdmission(use);
      this.finishProviderOperationRetirement(use);
      throw reason;
    }

    if (resource.cleanupRequested) {
      try {
        this.startProviderResourceCancellation(resource, resource.cleanupRequested.reason);
      } catch {
        // Cancellation failure is retained on the resource record.
      }
    }
  }

  private failProviderResourceHandoff(
    use: ProviderOperationUseRecord,
    token: ProviderCleanupToken,
    reason: unknown,
  ): void {
    const resource = this.providerResourceFor(use, token);

    if (
      resource.ownerState !== "starting" ||
      !resource.handoffConstructionActive ||
      resource.handoffAssigned ||
      resource.handoffFailed ||
      resource.consumerState !== "missing"
    )
      throw new TypeError("A failed provider handoff cannot replace an assigned consumer Promise");

    resource.handoffFailed = true;
    resource.handoffConstructionActive = false;
    resource.ownerState = "unhanded";
    resource.failure ??= { reason };
    resource.cleanupRequested ??= { reason };

    try {
      this.startProviderResourceCancellation(resource, resource.cleanupRequested.reason);
    } catch {
      // The cancellation failure is retained separately from the invocation cause.
    }

    this.finishProviderResourceWhenReady(resource);
  }

  private cleanupProviderResource(
    use: ProviderOperationUseRecord,
    token: ProviderCleanupToken,
    reason?: unknown,
  ): Promise<void> | undefined {
    const resource = this.providerResourceFor(use, token);

    if (
      resource.state === "released" ||
      resource.lockReleaseAttempting ||
      resource.lockRelease !== "not-started"
    )
      return resource.cleanupOriginal;

    resource.cleanupRequested ??= { reason };

    return this.startProviderResourceCancellation(resource, resource.cleanupRequested.reason);
  }

  private startProviderResourceCancellation(
    resource: ProviderResourceRecord,
    reason?: unknown,
  ): Promise<void> | undefined {
    resource.cleanupRequested ??= { reason };

    if (
      resource.cancelState !== "not-started" ||
      resource.lockReleaseAttempting ||
      resource.lockRelease !== "not-started"
    )
      return resource.cleanupOriginal;

    if (resource.ownerState === "starting" && resource.handoffConstructionActive) {
      resource.state = resource.state === "unacknowledged" ? "unacknowledged" : "cleaning";
      return resource.cleanupOriginal;
    }

    resource.state = resource.state === "unacknowledged" ? "unacknowledged" : "cleaning";
    resource.cancelState = "pending";
    let cancel: unknown;

    try {
      cancel = nativeReflectGet(resource.reader, "cancel", resource.reader);
    } catch (cause) {
      this.failProviderResourceCancellation(resource, cause, "unacknowledged");
      throw cause;
    }

    if (typeof cancel !== "function") {
      const cause = new TypeError("A provider body reader requires its actual cancel method");

      this.failProviderResourceCancellation(resource, cause, "unacknowledged");
      throw cause;
    }

    let cancelOriginal: unknown;

    try {
      cancelOriginal = nativeReflectApply(cancel, resource.reader, [
        resource.cleanupRequested.reason,
      ]);
    } catch (cause) {
      this.failProviderResourceCancellation(resource, cause, "rejected");
      throw cause;
    }

    if (!(cancelOriginal instanceof NativePromise)) {
      const cause = new TypeError("A provider body reader cancel requires its original Promise");

      this.failProviderResourceCancellation(resource, cause, "unacknowledged");
      throw cause;
    }

    resource.cleanupOriginal = cancelOriginal as Promise<void>;

    try {
      nativeReflectApply(nativePromiseThen, cancelOriginal, [
        () => {
          resource.cancelState = "fulfilled";

          if (resource.ownerState !== "handed-off" && !resource.handoffConstructionActive)
            resource.readCompletion = "cancelled";

          this.finishProviderResourceWhenReady(resource);
        },
        (cause: unknown) => {
          resource.cancelState = "rejected";
          resource.failure ??= { reason: cause };
          resource.use.cleanupFailures.push(cause);

          if (resource.ownerState !== "handed-off" && !resource.handoffConstructionActive)
            resource.readCompletion = "unacknowledged";

          if (resource.state !== "unacknowledged") resource.state = "failed";
          this.finishProviderResourceWhenReady(resource);
        },
      ]);
    } catch (cause) {
      resource.cancelState = "unacknowledged";
      resource.state = "unacknowledged";
      resource.observerFailure = { reason: cause };
      resource.failure ??= { reason: cause };
      resource.use.observerFailure ??= { reason: cause };
      resource.use.state = "unacknowledged";
      this.finishProviderOperationRetirement(resource.use);
      throw cause;
    }

    return resource.cleanupOriginal;
  }

  private failProviderResourceCancellation(
    resource: ProviderResourceRecord,
    reason: unknown,
    state: "rejected" | "unacknowledged",
  ): void {
    resource.cancelState = state;
    resource.failure ??= { reason };
    if (state === "rejected") resource.use.cleanupFailures.push(reason);

    if (resource.ownerState !== "handed-off" && !resource.handoffConstructionActive)
      resource.readCompletion = "unacknowledged";

    resource.state =
      state === "unacknowledged" || resource.state === "unacknowledged"
        ? "unacknowledged"
        : "failed";
    this.finishProviderResourceWhenReady(resource);
  }

  private finishProviderResourceWhenReady(resource: ProviderResourceRecord): void {
    if (
      resource.observerFailure ||
      resource.handoffConstructionActive ||
      resource.ownerState === "starting" ||
      resource.consumerState === "pending" ||
      resource.consumerState === "unacknowledged" ||
      resource.cancelState === "pending" ||
      resource.cancelState === "unacknowledged" ||
      resource.lockReleaseAttempting
    )
      return;

    if (
      resource.ownerState === "handed-off" &&
      (!resource.handoffAssigned || resource.consumerState === "missing")
    )
      return;

    if (resource.ownerState === "unhanded" && resource.cancelState === "not-started") return;

    if (resource.lockRelease !== "not-started") {
      this.finishProviderOperationRetirement(resource.use);
      return;
    }

    resource.lockReleaseAttempting = true;

    try {
      const releaseLock = nativeReflectGet(resource.reader, "releaseLock", resource.reader);

      if (typeof releaseLock !== "function")
        throw new TypeError("A provider body reader requires its actual releaseLock method");

      nativeReflectApply(releaseLock, resource.reader, []);
      resource.lockRelease = "released";
      resource.state =
        resource.failure ||
        resource.cancelState === "rejected" ||
        resource.consumerState === "rejected"
          ? "failed"
          : "released";
    } catch (reason) {
      resource.lockRelease = "failed";
      resource.state = "failed";
      resource.failure ??= { reason };
      resource.use.cleanupFailures.push(reason);
    } finally {
      resource.lockReleaseAttempting = false;
    }

    this.finishProviderOperationRetirement(resource.use);
  }

  private latchExecutionProviderResourceCleanup(record: NativeExecutionRecord): void {
    const request = this.providerResourceShutdown;

    if (!request) return;

    for (const use of record.uses) {
      for (const resource of use.resources) resource.cleanupRequested ??= request;
    }
  }

  private requestExecutionProviderResourceCleanup(record: NativeExecutionRecord): void {
    const request = this.providerResourceShutdown;

    if (!request) return;

    for (const use of record.uses) {
      for (const resource of use.resources) {
        try {
          this.cleanupProviderResource(use, resource.token, request.reason);
        } catch {
          // The resource retains its exact cleanup failure.
        }
      }
    }
  }

  private closeProviderCommandAdmission(use: ProviderOperationUseRecord): void {
    if (use.commandAdmission === "closed") return;

    use.commandAdmission = "closed";
    use.cleanupAdmission = "closed";

    for (const resource of use.resources) {
      try {
        this.cleanupProviderResource(use, resource.token);
      } catch {
        // The exact cleanup failure is already retained by the resource record.
      }
    }

    this.finishProviderOperationRetirement(use);
  }

  private finishProviderOperationRetirement(use: ProviderOperationUseRecord): void {
    if (use.retirementState !== "pending" || use.observerFailure) return;

    if (
      use.state === "reserved" ||
      use.state === "invoking" ||
      use.state === "pending" ||
      use.state === "unacknowledged"
    )
      return;

    for (const resource of use.resources) {
      if (
        resource.observerFailure ||
        resource.handoffConstructionActive ||
        resource.ownerState === "starting" ||
        resource.cancelState === "pending" ||
        resource.cancelState === "unacknowledged" ||
        resource.consumerState === "pending" ||
        resource.consumerState === "unacknowledged" ||
        resource.lockReleaseAttempting ||
        resource.lockRelease === "not-started" ||
        (resource.ownerState === "unhanded" && resource.cancelState === "not-started") ||
        (resource.ownerState === "handed-off" &&
          (!resource.handoffAssigned || resource.consumerState === "missing"))
      )
        return;
    }

    use.retirementState = use.cleanupFailures.length === 0 ? "fulfilled" : "rejected";

    if (use.cleanupFailures.length === 0) use.resolveRetired();
    else if (use.cleanupFailures.length === 1) use.rejectRetired(use.cleanupFailures[0]);
    else
      use.rejectRetired(new AggregateError(use.cleanupFailures, "Provider command cleanup failed"));

    use.execution.uses.delete(use);
  }

  private providerCommandUseView<K extends ProviderCommand>(
    use: ProviderOperationUseRecord,
  ): ProviderCommandUseView<K> {
    let view: ProviderCommandUseView<K>;

    view = Object.freeze({
      command: use.command as K,
      retired: use.retired,
      cleanupResource: (
        token: ProviderCleanupToken,
        reason?: unknown,
      ): Promise<void> | undefined => {
        if (providerCommandUseViewRecords.get(view) !== use)
          throw new TypeError("The provider command-use view has no matching Runtime record");

        return this.cleanupProviderResource(use, token, reason);
      },
    });

    providerCommandUseViewRecords.set(view, use);

    return view;
  }

  private providerDriverUse<K extends ProviderCommand>(
    use: ProviderOperationUseRecord,
    context: ActualExecutionContext,
    view: ProviderCommandUseView<K>,
  ): ProviderDriverUse<K> {
    return Object.freeze({
      context,
      commandUse: view,
      ownResource: (resource: ProviderBodyResource) => this.ownProviderResource(use, resource),
      startResource: (token: ProviderCleanupToken) => this.startProviderResource(use, token),
      resourceCancellationRequested: (token: ProviderCleanupToken) => {
        const resource = this.providerResourceFor(use, token);

        return resource.cleanupRequested !== undefined || resource.cancelState !== "not-started";
      },
      resourceHandoffPending: (token: ProviderCleanupToken) => {
        const resource = this.providerResourceFor(use, token);

        return (
          resource.ownerState === "starting" &&
          resource.handoffConstructionActive &&
          !resource.handoffAssigned &&
          !resource.handoffFailed
        );
      },
      handoffResource: (token: ProviderCleanupToken, original: Promise<ProviderBodyOutcome>) =>
        this.handoffProviderResource(use, token, original),
      failResourceHandoff: (token: ProviderCleanupToken, reason: unknown) =>
        this.failProviderResourceHandoff(use, token, reason),
    });
  }

  invokeProviderOperation<K extends ProviderCommand>(
    context: ActualExecutionContext,
    command: K,
    input: ProviderInput<K>,
  ): OwnedProviderInvocation<K> {
    if (typeof command !== "string" || !providerCommandNames.has(command))
      throw new TypeError("A provider command must be one of the fixed Runtime operations");

    const execution = this.executionFor(context.execution);

    if (
      execution.actual !== context ||
      context.binding === undefined ||
      execution.backend.kind !== "configured"
    )
      throw new TypeError("A provider operation requires its exact configured execution context");

    if (execution.backend.binding !== context.binding)
      throw new TypeError("A provider operation cannot substitute its configured binding");

    this.assertProviderProducerFrame(context, execution);

    if (execution.executionKind === "request")
      assertServerRequestExecutionReady(execution.policyContext, execution.nativeLifetime);

    const authenticated = serverBackendBindingFor(
      context.binding,
      this,
      execution.entry,
      execution.custody,
    );
    const driver = authenticated.driver;
    const physicalWork = acquirePhysicalNativeExecutionWork(execution.nativeLifetime, true);
    let resolveRetired!: () => void;
    let rejectRetired!: (reason: unknown) => void;
    const providerRetired = new NativePromise<void>((resolve, reject) => {
      resolveRetired = resolve;
      rejectRetired = reject;
    });

    nativeReflectApply(nativePromiseThen, providerRetired, [undefined, () => undefined]);
    let useRecordForHandle!: ProviderOperationUseRecord;
    const handle = Object.freeze({
      command,
      retired: providerRetired,
      cleanupResource: (token: ProviderCleanupToken, reason?: unknown): Promise<void> | undefined =>
        this.cleanupProviderResource(useRecordForHandle, token, reason),
      closeCleanupAdmission: () => this.closeProviderCommandAdmission(useRecordForHandle),
    }) as ProviderOperationUse<K>;
    const use: ProviderOperationUseRecord = {
      parent: this,
      execution,
      actual: context,
      handle,
      command,
      commandInput: input,
      driver,
      physicalWork,
      retired: providerRetired,
      resolveRetired,
      rejectRetired,
      resources: new Set(),
      cleanupFailures: [],
      state: "reserved",
      commandAdmission: "open",
      cleanupAdmission: "open",
      retirementState: "pending",
    };

    useRecordForHandle = use;

    execution.uses.add(use);
    serverExecutionUseRecords.set(handle, use);

    try {
      retainPhysicalNativeWork(physicalWork, providerRetired);
    } catch (reason) {
      use.state = "unacknowledged";
      use.observerFailure = { reason };
      use.commandAdmission = "closed";
      use.cleanupAdmission = "closed";
      throw reason;
    }

    const useView = this.providerCommandUseView<K>(use);
    const driverUse = this.providerDriverUse(use, context, useView);
    let method: unknown;

    try {
      method = nativeReflectGet(driver, command, driver);
    } catch (reason) {
      this.failProviderCommandInvocation(use, reason);
      throw reason;
    }

    try {
      this.assertProviderProducerFrame(context, execution);
    } catch (reason) {
      this.failProviderCommandInvocation(use, reason);
      throw reason;
    }

    if (typeof method !== "function") {
      const reason = new TypeError("The configured provider command is not callable");

      this.failProviderCommandInvocation(use, reason);
      throw reason;
    }

    use.state = "invoking";
    let original: unknown;

    try {
      original = nativeReflectApply(method, driver, [input, driverUse]);
    } catch (reason) {
      this.failProviderCommandInvocation(use, reason);
      throw reason;
    }

    if (!(original instanceof NativePromise)) {
      const reason = new TypeError(
        "The configured provider command must return its original Promise",
      );

      use.state = "unacknowledged";
      use.observerFailure = { reason };
      this.closeProviderCommandAdmission(use);
      throw reason;
    }

    use.commandOriginal = original as Promise<unknown>;
    use.state = "pending";

    try {
      nativeReflectApply(nativePromiseThen, original, [
        (value: unknown) => {
          use.commandFulfillment = { value };
          use.state = "fulfilled";
          this.closeProviderCommandAdmission(use);
        },
        (_reason: unknown) => {
          use.state = "rejected";
          this.closeProviderCommandAdmission(use);
        },
      ]);
    } catch (reason) {
      use.state = "unacknowledged";
      use.observerFailure = { reason };
      this.closeProviderCommandAdmission(use);
    }

    const invocation = Object.freeze({
      command,
      result: original as Promise<ProviderValue<K>>,
      retired: providerRetired,
      use: useView,
    });

    providerInvocationRecords.set(invocation, use);
    return invocation;
  }

  private failProviderCommandInvocation(use: ProviderOperationUseRecord, reason: unknown): void {
    if (use.state === "unacknowledged") return;

    use.invocationFailure = { reason };
    use.state = "invocation-failed";
    this.closeProviderCommandAdmission(use);
  }

  beginNativeApplicationImport(entry: object, routeId: string): NativeApplicationImportUseV1 {
    const record = this.acquireNativeApplicationImport(entry, routeId);

    return Object.freeze({
      observe: (original: Promise<unknown>) =>
        this.observeNativeApplicationImport(record, original),
      fail: (reason: unknown) => this.failNativeApplicationImport(record, reason),
    });
  }

  private acquireNativeApplicationImport(
    entry: object,
    routeId: string,
  ): NativeApplicationImportRecord {
    this.ownerForEntry(entry);

    if (typeof routeId !== "string" || !routeId)
      throw new TypeError("A native application import requires its actual route identity");

    const frame = this.currentExecutionFrame();

    if (
      !frame ||
      frame.entry !== entry ||
      !frame.nativeLifetime.allowsModuleConstruction(this.nativeWork)
    )
      throw new TypeError(
        "A native application import requires its exact live request or execution reservation",
      );

    if (this.applicationImportsSealed)
      throw new TypeError("Native application imports are sealed for this module parent");

    const requestReservation = frame.executionKind === "request" ? frame.nativeLifetime : undefined;
    const executionReservation =
      frame.executionKind === "request" ? undefined : frame.nativeLifetime;
    const record: NativeApplicationImportRecord = {
      parent: this,
      entry,
      ...(requestReservation === undefined ? {} : { reservation: requestReservation }),
      ...(executionReservation === undefined ? {} : { execution: executionReservation }),
      routeId,
      state: "admitted",
    };

    this.applicationImports.add(record);

    return record;
  }

  drainNativeApplication(entry: object): Promise<void> {
    this.ownerForEntry(entry);

    return this.applicationDrain;
  }

  private observeNativeApplicationImport(
    record: NativeApplicationImportRecord,
    original: Promise<unknown>,
  ): void {
    if (
      record.parent !== this ||
      !this.applicationImports.has(record) ||
      record.state !== "admitted"
    )
      throw new TypeError("The native application import observation was already used");

    const entry = record.entry;

    if (!entry || (!record.reservation && !record.execution))
      throw new TypeError(
        "The native application import lost its admitted entry or execution provenance",
      );

    this.ownerForEntry(entry);

    record.state = "observing";
    record.original = original;

    if (record.fulfillmentObserver === undefined) {
      try {
        nativeReflectApply(nativePromiseThen, original, [
          () => {
            record.state = "fulfilled";
            record.original = undefined;
            record.entry = undefined;
            record.reservation = undefined;
            record.execution = undefined;
            this.applicationImports.delete(record);
            this.settleApplicationDrain();
            this.finishClose();
          },
          (reason: unknown) => {
            this.retainNativeApplicationImportFailure(record, "rejected", reason);
            this.settleApplicationDrain();
            this.finishClose();
          },
        ]);
      } catch (reason) {
        this.retainNativeApplicationImportFailure(
          record,
          "unacknowledged",
          reason,
          record.original,
        );
        this.settleApplicationDrain();
        this.finishClose();
        throw reason;
      }

      return;
    }

    const retainObserverFailure = (reason: unknown): void => {
      record.fulfillmentObserver = undefined;

      try {
        record.observationFailure?.(reason);
      } catch {
        // A failure-reporting callback cannot replace the original import result.
      }

      record.observationFailure = undefined;

      try {
        this.retainNativeApplicationImportFailure(record, "unacknowledged", reason, original);
      } catch (retentionFailure) {
        record.state = "unacknowledged";
        record.outcome ??= { reason: retentionFailure };
        this.record.cleanupFailures.push(retentionFailure);
      }

      try {
        this.settleApplicationDrain();
      } catch (settlementFailure) {
        record.state = "unacknowledged";
        record.outcome ??= { reason: settlementFailure };
        this.record.cleanupFailures.push(settlementFailure);
      }

      try {
        this.finishClose();
      } catch (closeFailure) {
        record.state = "unacknowledged";
        record.outcome ??= { reason: closeFailure };
        this.record.cleanupFailures.push(closeFailure);
      }
    };

    try {
      nativeReflectApply(nativePromiseThen, original, [
        (namespace: unknown) => {
          try {
            record.fulfillmentObserver?.(namespace);
            record.fulfillmentObserver = undefined;
            record.state = "fulfilled";
            record.original = undefined;
            record.entry = undefined;
            record.reservation = undefined;
            record.execution = undefined;
            this.applicationImports.delete(record);
            this.settleApplicationDrain();
            this.finishClose();
            record.observationFailure = undefined;
          } catch (reason) {
            retainObserverFailure(reason);
          }
        },
        (reason: unknown) => {
          try {
            this.retainNativeApplicationImportFailure(record, "rejected", reason);
            this.settleApplicationDrain();
            this.finishClose();
          } catch (observerFailure) {
            record.state = "unacknowledged";
            record.outcome ??= { reason: observerFailure };

            try {
              this.finishClose();
            } catch {
              // A failed rejection observer remains on the parent's unresolved import record.
            }
          }
        },
      ]);
    } catch (reason) {
      this.retainNativeApplicationImportFailure(record, "unacknowledged", reason, record.original);
      this.settleApplicationDrain();
      this.finishClose();

      throw reason;
    }
  }

  private failNativeApplicationImport(
    record: NativeApplicationImportRecord,
    reason: unknown,
  ): void {
    if (record.parent !== this)
      throw new TypeError("Only this module parent can fail its application import");

    if (
      record.state === "unacknowledged" &&
      record.outcome &&
      Object.is(record.outcome.reason, reason)
    )
      return;

    if (
      !this.applicationImports.has(record) ||
      !record.entry ||
      (!record.reservation && !record.execution)
    )
      throw new TypeError("Only this module parent can fail its active application import");

    this.ownerForEntry(record.entry);

    if (record.state !== "admitted")
      throw new TypeError("Only an unobserved native application import can fail synchronously");

    this.retainNativeApplicationImportFailure(record, "unacknowledged", reason);
    this.settleApplicationDrain();
    this.finishClose();
  }

  private retainNativeApplicationImportFailure(
    record: NativeApplicationImportRecord,
    state: "rejected" | "unacknowledged",
    reason: unknown,
    original?: Promise<unknown>,
  ): void {
    const outcome = { reason };

    record.state = state;
    record.outcome = outcome;
    this.applicationImportFailures.push({
      routeId: record.routeId,
      outcome,
      ...(original === undefined ? {} : { original }),
    });
    record.original = undefined;
    record.entry = undefined;
    record.reservation = undefined;
    record.execution = undefined;
    this.applicationImports.delete(record);
  }

  private settleApplicationDrain(): void {
    if (!this.applicationImportsSealed || this.applicationDrainState !== "pending") return;

    for (const record of this.applicationImports) {
      if (record.state !== "admitted") continue;

      this.retainNativeApplicationImportFailure(
        record,
        "unacknowledged",
        new Error(`The native route import ${record.routeId} supplied no original Promise outcome`),
      );
    }

    if (
      [...this.applicationImports].some(
        (record) => record.state === "admitted" || record.state === "observing",
      )
    )
      return;

    const failures = this.applicationImportFailures.map(({ outcome }) => outcome.reason);

    if (failures.length) {
      const failure =
        failures.length === 1
          ? failures[0]
          : new AggregateError(failures, "Native application imports did not complete cleanly");

      this.applicationDrainState = "rejected";
      this.applicationDrainFailure = { reason: failure };
      this.rejectApplicationDrain(failure);
    } else {
      this.applicationDrainState = "fulfilled";
      this.resolveApplicationDrain();
    }
  }

  private sealApplicationImports(): void {
    if (this.applicationImportsSealed) return;

    this.applicationImportsSealed = true;
    this.settleApplicationDrain();
  }

  private retireFailedSessionStart(
    lifetime: ServerRenderSessionLifetime,
    requestExecutionContext?: ServerRequestExecutionContext,
  ): void {
    const record: FailedSessionStart = {
      ...(requestExecutionContext ? { requestExecutionContext } : {}),
      state: "pending",
    };
    const requestRecord =
      requestExecutionContext === undefined
        ? undefined
        : this.requestExecutions.get(requestExecutionContext);

    this.failedSessionStarts.add(record);

    try {
      const original = lifetime.retire();

      record.original = original;
      nativeReflectApply(nativePromiseThen, original, [
        () => {
          record.state = "fulfilled";

          if (requestRecord) this.releaseRequestExecutionRecord(requestRecord);
          else if (requestExecutionContext)
            releaseServerRequestExecutionContext(requestExecutionContext);

          this.failedSessionStarts.delete(record);
          this.finishClose();
        },
        (reason: unknown) => {
          record.state = "rejected";

          if (requestRecord) this.releaseRequestExecutionRecord(requestRecord);
          else if (requestExecutionContext)
            releaseServerRequestExecutionContext(requestExecutionContext);

          this.record.cleanupFailures.push(reason);
          this.failedSessionStarts.delete(record);
          this.finishClose();
        },
      ]);
    } catch (reason) {
      record.state = "unacknowledged";
      record.failure = { reason };
    }

    this.finishClose();
  }

  consumeEntryCapability(capability: object): NativeEntryConstruction {
    const record = entryCapabilities.get(capability);

    if (
      !record ||
      record.parent !== this ||
      record.buildIdentity !== this.buildIdentity ||
      record.state !== "issued"
    )
      throw new TypeError(
        "The native entry capability does not belong to this unused module construction",
      );

    // Issuance admitted this construction before close; consuming it may finish afterward.
    record.state = "consumed";

    return record.construction;
  }

  retireUnusedEntryCapability(capability: object): boolean {
    if (capability === null || typeof capability !== "object") return false;

    const record = entryCapabilities.get(capability);

    if (
      !record ||
      record !== this.record ||
      record.parent !== this ||
      record.buildIdentity !== this.buildIdentity ||
      record.state !== "issued" ||
      this.settled ||
      this.entryImport !== undefined ||
      this.httpWork.hasPending ||
      this.activeExecutions.size !== 0 ||
      this.activeRequestExecutions.size !== 0 ||
      this.providerBindings.size !== 0 ||
      this.applicationImports.size !== 0 ||
      record.startupImports.some(
        (item) => item.state === "invoking" || item.state === "observing",
      ) ||
      [...this.failedSessionStarts].some((start) => start.state === "pending") ||
      [...this.requestSessionOperations].some(
        (operation) => operation.state === "invoking" || operation.state === "pending",
      ) ||
      this.nativeWork.resources.size !== 0 ||
      this.nativeWork.originals.size !== 0
    )
      return false;

    record.state = "cancelled";
    entryCapabilities.delete(capability);

    if (this.closing) this.finishClose();
    else this.beginClose();

    return true;
  }

  consumeEntryBridgeCapability(capability: object): NativeEntryConstruction {
    try {
      return this.consumeEntryCapability(capability);
    } catch (reason) {
      this.failUnconsumedEntryConstruction(reason);
      this.finishClose();

      throw reason;
    }
  }

  beginEntryImport(): NativeEntryImportUseV1 {
    if (this.closing || this.entryImport)
      throw new TypeError("The native module entry import is closed or was already admitted");

    const record: EntryImportRecord = { parent: this, state: "admitted" };

    this.entryImport = record;

    return Object.freeze({
      observe: (original: Promise<unknown>) => this.observeEntryImport(record, original),
      fail: (reason: unknown) => this.failEntryImport(record, reason),
    });
  }

  assertEntryBridgeAdmission(): void {
    if (this.closing || this.entryImport || this.record.state !== "issued")
      throw new TypeError("Closure bindings must be admitted before the native entry import");
  }

  failEntryBridgeAdmission(reason: unknown): void {
    if (this.record.state === "issued" && !this.entryImport) {
      this.record.constructionFailure ??= { reason };
      this.record.state = "unacknowledged";
    } else this.record.cleanupFailures.push(reason);

    this.finishClose();
  }

  entryStartupImports(construction: NativeEntryConstruction): NativeEntryStartupImports {
    const owner = this.record;

    if (owner.construction !== construction || owner.state !== "consumed")
      throw new TypeError("Startup imports require the exact consumed entry construction");

    return Object.freeze({
      start: <T>(role: NativeEntryStartupImportRole, invoke: () => Promise<T>): Promise<T> => {
        if (
          (role !== "request-input" &&
            role !== "plans" &&
            role !== "hosting-runtime" &&
            role !== "entries-importer" &&
            role !== "route" &&
            role !== "static-plans" &&
            role !== "hosting-static-runtime" &&
            role !== "static-data-binding") ||
          typeof invoke !== "function" ||
          owner.state !== "consumed" ||
          owner.startupImportsClosed ||
          owner.startupImports.some((item) => item.role === role)
        )
          throw new TypeError("The entry startup import is not admitted");

        const record: EntryStartupImportRecord = { role, state: "invoking" };

        owner.startupImports.push(record);
        let original: Promise<T>;

        try {
          original = nativeReflectApply(invoke, undefined, []);
        } catch (reason) {
          record.state = "unacknowledged";
          record.failure = { reason };
          owner.startupImportsClosed = true;
          this.finishClose();
          throw reason;
        }

        record.original = original;
        record.state = "observing";

        try {
          nativeReflectApply(nativePromiseThen, original, [
            () => {
              record.state = "fulfilled";
              this.finishClose();
            },
            (reason: unknown) => {
              record.state = "rejected";
              record.failure = { reason };
              owner.startupImportsClosed = true;
              this.finishClose();
            },
          ]);
        } catch (reason) {
          record.state = "unacknowledged";
          record.failure = { reason };
          this.finishClose();
        }

        return original;
      },
    });
  }

  sealEntryStartupImports(construction: NativeEntryConstruction): void {
    const owner = this.record;

    if (owner.construction !== construction || owner.state !== "consumed")
      throw new TypeError("Startup imports require the exact consumed entry construction");

    owner.startupImportsClosed = true;
    const failed = owner.startupImports.find((item) => item.failure !== undefined);

    if (failed?.failure) throw failed.failure.reason;

    if (owner.startupImports.some((item) => item.state !== "fulfilled"))
      throw new TypeError("The native entry startup imports are not complete");
  }

  private observeEntryImport(record: EntryImportRecord, original: Promise<unknown>): void {
    if (record.parent !== this || this.entryImport !== record || record.state !== "admitted")
      throw new TypeError("The native module entry import observation was already used");

    record.state = "observing";
    record.original = original;

    try {
      nativeReflectApply(nativePromiseThen, original, [
        () => {
          record.state = "fulfilled";
          this.finishClose();
        },
        (reason: unknown) => {
          record.state = "rejected";
          record.outcome = { reason };
          this.failUnconsumedEntryConstruction(reason);
          this.finishClose();
        },
      ]);
    } catch (reason) {
      record.state = "unacknowledged";
      record.outcome = { reason };
      this.record.cleanupFailures.push(reason);
      this.failUnconsumedEntryConstruction(reason);
      this.finishClose();
      throw reason;
    }
  }

  private failEntryImport(record: EntryImportRecord, reason: unknown): void {
    if (record.parent !== this || this.entryImport !== record)
      throw new TypeError("Only an unobserved native module entry import can fail synchronously");

    if (record.state === "unacknowledged" && record.outcome?.reason === reason) return;

    if (record.state !== "admitted")
      throw new TypeError("Only an unobserved native module entry import can fail synchronously");

    record.state = "unacknowledged";
    record.outcome = { reason };
    this.record.cleanupFailures.push(reason);
    this.failUnconsumedEntryConstruction(reason);
    this.finishClose();
  }

  private failUnconsumedEntryConstruction(reason: unknown): void {
    if (this.record.state !== "issued") return;

    this.record.state = "unacknowledged";
    this.record.constructionFailure = { reason };
  }

  completeEntryConstruction<Entry extends object>(
    construction: NativeEntryConstruction,
    entry: Entry,
    companion: NativeEntryOwnerV1<Entry>,
  ): void {
    const record = this.constructionFor(construction);

    if (record.state !== "consumed")
      throw new TypeError("The native entry construction cannot be completed again");

    record.state = "completing";
    record.entry = entry;
    record.companion = companion;

    try {
      const fields = Object.getOwnPropertyDescriptors(companion);
      const names = Reflect.ownKeys(fields);
      const expected = ["version", "entry", "buildIdentity", "beginClose", "drain"];
      const entryBuild = Object.getOwnPropertyDescriptor(entry, "buildIdentity");

      if (
        !Object.isFrozen(entry) ||
        !Object.isFrozen(companion) ||
        names.length !== expected.length ||
        names.some((name) => !expected.includes(String(name))) ||
        expected.some((name) => !fields[name] || !("value" in fields[name])) ||
        fields.version!.value !== 1 ||
        fields.entry!.value !== entry ||
        fields.buildIdentity!.value !== this.buildIdentity ||
        !entryBuild ||
        !("value" in entryBuild) ||
        entryBuild.value !== this.buildIdentity ||
        typeof fields.beginClose!.value !== "function" ||
        typeof fields.drain!.value !== "function" ||
        entryAssociations.has(entry)
      )
        throw new TypeError(
          "The native entry and its exact companion do not match this module construction",
        );

      if (record.state !== "completing")
        throw new TypeError("The native entry construction failed during companion association");

      record.beginEntryClose = fields.beginClose!.value as NativeEntryOwnerV1["beginClose"];
      record.entryDrain = fields.drain!.value as NativeEntryOwnerV1["drain"];

      entryAssociations.set(entry, record);

      record.state = "associated";
    } catch (reason) {
      this.failEntryConstruction(construction, reason);

      throw reason;
    }

    if (this.closing) this.closeEntry();
  }

  failEntryConstruction(construction: NativeEntryConstruction, reason: unknown): void {
    const record = this.constructionFor(construction);

    if (record.state === "unacknowledged") return;

    if (record.state !== "consumed" && record.state !== "completing")
      throw new TypeError("Only a retained partial native entry construction can fail");

    record.startupImportsClosed = true;
    record.state = "unacknowledged";
    record.constructionFailure = { reason };

    this.finishClose();
  }

  acquireHttpRequestUse(
    entry: object,
    request: Request,
    mode: "native-delivery" | "platform-handoff" = "native-delivery",
  ): NativeHttpRequestUseV1 {
    this.ownerForEntry(entry);
    this.entriesWithServingAdmission.add(entry);

    return this.reserveRequestLifetime(entry, request, this.httpWork.acquire(entry, request, mode));
  }

  acquireUnacknowledgedHttpRequestUse(entry: object, request: Request): NativeHttpRequestUseV1 {
    this.ownerForEntry(entry);
    this.entriesWithServingAdmission.add(entry);

    return this.reserveRequestLifetime(
      entry,
      request,
      this.httpWork.acquireUnacknowledged(entry, request),
    );
  }

  private reserveRequestLifetime(
    entry: object,
    request: Request,
    use: NativeHttpRequestUseV1,
  ): NativeHttpRequestUseV1 {
    let reservation: PhysicalNativeRequestLifetime | undefined;

    try {
      reservation = this.nativeWork.acquireRequestLifetime();

      this.httpWork.bindRequestScopeRetirement(entry, request, use, reservation.retired);

      const requestImportUse: NativeRequestImportUseRecord = {
        parent: this,
        entry,
        request,
        use,
        lifetime: reservation,
        issuedThunks: new NativeRequestImportWeakMap(),
      };

      this.requests.set(use, reservation);
      requestImportWeakMapWrite(this.requestReservations, reservation, requestImportUse);

      return use;
    } catch (reason) {
      this.record.cleanupFailures.push(reason);

      try {
        use.failDispatch(reason);
      } catch (cleanupFailure) {
        this.record.cleanupFailures.push(cleanupFailure);
      }

      if (reservation !== undefined) {
        try {
          reservation.releaseUnbound();
        } catch (cleanupFailure) {
          this.record.cleanupFailures.push(cleanupFailure);
        }
      }

      throw reason;
    }
  }

  claimHttpRequestUse(entry: object, request: Request): NativeHttpRequestUseV1 {
    this.ownerForEntry(entry);

    return this.httpWork.claim(entry, request);
  }

  admitRequestImports(
    bindings: ClosedClosureBindingsV1,
    witness: unknown,
    hostSeal: NativeHostSealV1,
    actualRuntime: NativeModuleRuntimeV1,
  ): NativeRequestImportHostAdmissionV1 {
    if (this.requestImportAdmission || typeof hostSeal !== "function")
      throw new TypeError("Native request-import admission requires one fixed Host sealer");

    const admission: NativeRequestImportAdmissionRecord = {
      closureBindings: bindings,
      witness: snapshotNativeRequestImportWitness(witness),
      hostSeal,
    };

    this.requestImportAdmission = admission;

    return (host, entry, runtime, mount) => {
      if (
        this.requestImportAdmission !== admission ||
        admission.entry !== entry ||
        runtime !== actualRuntime ||
        typeof host !== "object" ||
        host === null ||
        this.closing
      )
        throw new TypeError("The Native Host does not belong to this request-import admission");

      this.ownerForEntry(entry);

      const pathname = requestImportHostMountPathname(mount);
      const binding: NativeRequestImportHostBindingRecord = requestImportObjectFreeze({
        host,
        entry,
        runtime,
        mount,
        pathname,
      });

      return (use, request) => {
        const lifetime = this.requests.get(use);
        const reservation = lifetime
          ? requestImportWeakMapRead(this.requestReservations, lifetime)
          : undefined;

        if (
          this.requestImportAdmission !== admission ||
          !reservation ||
          reservation.parent !== this ||
          reservation.entry !== entry ||
          reservation.request !== request ||
          reservation.use !== use ||
          reservation.lifetime !== lifetime ||
          reservation.hostBinding !== undefined
        )
          throw new TypeError("The Native Host has no matching original request reservation");

        this.httpWork.assertRequestUse(entry, request, use, true);
        reservation.hostBinding = binding;
      };
    };
  }

  captureRequestImportInput(input: unknown): NativeHostSealV1 | undefined {
    const admission = this.requestImportAdmission;

    if (!admission) return undefined;

    if (input === null || typeof input !== "object")
      throw new TypeError("The Native request entry has no captured input");

    const manifest = requestImportObjectGetOwnPropertyDescriptor(input, "manifest");
    const load = requestImportObjectGetOwnPropertyDescriptor(input, "loadComposition");

    if (
      !manifest ||
      !("value" in manifest) ||
      !load ||
      !("value" in load) ||
      typeof load.value !== "function"
    )
      throw new TypeError("The Native request entry has no fixed manifest and composition loader");

    admission.manifest = snapshotRequestImportRouteManifest(manifest.value);
    admission.loadComposition = load.value;
    return admission.hostSeal;
  }

  completeRequestImportEntry(entry: object): void {
    const admission = this.requestImportAdmission;

    if (!admission) return;

    if (admission.entry !== undefined || !admission.manifest || !admission.loadComposition)
      throw new TypeError("The Native request-import entry lost its fixed input");

    this.ownerForEntry(entry);
    admission.entry = entry;
  }

  isNativeRequestImportOwner(
    owner: Owner<RuntimeServices>,
    thunk: NativeRequestImportThunk,
  ): boolean {
    const disposition = readOwnerCleanupDisposition(owner);
    const lifetime = physicalNativeRequestForOwner(owner);
    const execution = physicalNativeExecutionForOwner(owner);

    if (!lifetime && !execution) return false;

    const reservation = lifetime
      ? requestImportWeakMapRead(this.requestReservations, lifetime)
      : undefined;

    if (
      !lifetime ||
      execution !== undefined ||
      disposition.state !== "not-started" ||
      !physicalOwnerAdmissionOpen(owner) ||
      !lifetime.allowsModuleConstruction(this.nativeWork) ||
      !reservation ||
      reservation.parent !== this ||
      reservation.lifetime !== lifetime ||
      this.requests.get(reservation.use) !== lifetime ||
      reservation.compositionLoad?.state !== "fulfilled" ||
      !requestImportWeakMapRead(reservation.issuedThunks, thunk)
    )
      throw new TypeError("The Native request import has no issued live Owner and thunk");

    this.httpWork.assertRequestUse(reservation.entry, reservation.request, reservation.use);
    return true;
  }

  requestOwnedModuleImport(
    owner: Owner<RuntimeServices>,
    thunk: NativeRequestImportThunk,
  ): Promise<unknown> {
    if (!this.isNativeRequestImportOwner(owner, thunk))
      throw new TypeError("The Native request import requires its issued request Owner");

    const lifetime = physicalNativeRequestForOwner(owner);

    if (!lifetime) throw new TypeError("The Native request import lost its physical lifetime");

    const ticket = acquirePhysicalNativeExecutionWork(lifetime);

    beginPhysicalNativeWork(ticket);

    let original: Promise<unknown>;

    try {
      original = nativeReflectApply(thunk, undefined, []) as Promise<unknown>;
    } catch (reason) {
      try {
        failPhysicalNativeWork(ticket, reason);
      } catch (failure) {
        throw new AggregateError(
          [reason, failure],
          "The Native import and failure retention failed",
          {
            cause: reason,
          },
        );
      }

      throw reason;
    }

    if (!nativePromiseBrand || !nativePromiseBrand(original)) {
      const reason = new TypeError("The issued Native import did not return its original Promise");

      failPhysicalNativeWork(ticket, reason);
      throw reason;
    }

    try {
      retainPhysicalNativeWork(ticket, original);
    } catch (reason) {
      try {
        recordPhysicalNativeWorkCleanupFailure(ticket, reason);
      } catch {
        // Preserve the original import Promise when retirement observation fails.
      }
    }

    try {
      retainPhysicalServerModuleImport(owner, original);
    } catch (reason) {
      try {
        recordPhysicalNativeWorkCleanupFailure(ticket, reason);
      } catch {
        // Preserve the original import Promise when retirement observation fails.
      }
    }

    return original;
  }

  ownerForEntry<Entry extends object>(entry: Entry): NativeEntryOwnerV1<Entry> {
    const record = entryAssociations.get(entry);

    if (
      !record ||
      record.parent !== this ||
      record.buildIdentity !== this.buildIdentity ||
      record.state !== "associated" ||
      record.entry !== entry ||
      !record.companion
    )
      throw new TypeError("The native entry has no companion associated with this module parent");

    return record.companion as NativeEntryOwnerV1<Entry>;
  }

  beginClose(): void {
    if (this.closing) return;

    const cancellation = new Error("The native module parent is closing");

    this.providerResourceShutdown ??= { reason: cancellation };
    this.closing = true;

    const executions = [...this.activeExecutions];
    const requests = [...this.activeRequestExecutions];

    for (const execution of executions) {
      if (
        execution.state === "admitted" &&
        execution.executionKind !== "static-build" &&
        execution.executionKind !== "static-render" &&
        !execution.producer &&
        !execution.operation
      ) {
        try {
          execution.failure = { reason: cancellation };
          this.failExecutionProducerStart(execution, cancellation);
        } catch (reason) {
          execution.observerFailure ??= { reason };
          execution.state = "unacknowledged";
        }

        continue;
      }

      if (
        execution.state !== "admitted" &&
        execution.state !== "running" &&
        execution.state !== "closing"
      )
        continue;

      try {
        this.closeExecutionAdmission(execution.actual.execution);
      } catch (reason) {
        execution.shutdownFailure = { reason };
        execution.state = "closing";
      }
    }

    for (const request of requests) {
      try {
        this.closeRequestExecutionAdmission(request);
      } catch (reason) {
        request.observerFailure ??= { reason };
        request.state = "unacknowledged";
      }
    }

    for (const execution of executions) this.latchExecutionProviderResourceCleanup(execution);
    for (const request of requests) this.latchExecutionProviderResourceCleanup(request);

    this.httpWork.beginClose();

    for (const execution of executions) this.requestExecutionProviderResourceCleanup(execution);
    for (const request of requests) this.requestExecutionProviderResourceCleanup(request);

    try {
      this.nativeWork.beginClose();
    } catch (reason) {
      this.record.cleanupFailures.push(reason);
    }

    for (const execution of executions) {
      if (
        execution.state !== "admitted" &&
        execution.state !== "running" &&
        execution.state !== "closing"
      )
        continue;

      if (execution.sessionLifetime) {
        try {
          execution.sessionLifetime.dispose(cancellation);
        } catch (reason) {
          execution.shutdownFailure ??= { reason };
        }
      }

      try {
        this.beginExecutionClose(execution.actual.execution);
        void this.finishExecutionAdmission(execution.actual.execution).catch(() => undefined);
        this.finishExecutionIfObserved(execution);
      } catch (reason) {
        execution.shutdownFailure ??= { reason };
      }
    }

    for (const binding of this.providerBindings) revokeConfiguredProviderBinding(binding);
    this.providerBindings.clear();

    if (this.record.state === "associated") this.closeEntry();
    else this.finishClose();
  }

  private constructionFor(construction: NativeEntryConstruction): EntryConstructionRecord {
    const record = entryConstructions.get(construction);

    if (!record || record.parent !== this || record.buildIdentity !== this.buildIdentity)
      throw new TypeError("The native entry construction belongs to another module parent");

    return record;
  }

  private closeEntry(): void {
    const record = this.record;

    if (record.closeStarted) return;

    record.closeStarted = true;
    record.closeAttempting = true;
    record.drainState = "pending";

    try {
      nativeReflectApply(record.beginEntryClose!, record.companion, []);
    } catch (reason) {
      record.cleanupFailures.push(reason);
    }

    try {
      const originalDrain: unknown = nativeReflectApply(record.entryDrain!, record.companion, []);

      record.originalDrain = originalDrain;

      // Observe the actual Promise once; do not assimilate an authored thenable or retry tracking.
      nativeReflectApply(nativePromiseThen, originalDrain, [
        () => {
          record.drainState = "fulfilled";

          this.finishClose();
        },
        (reason: unknown) => {
          record.cleanupFailures.push(reason);
          record.drainState = "rejected";

          this.finishClose();
        },
      ]);
    } catch (reason) {
      record.cleanupFailures.push(reason);
      record.drainState = "unacknowledged";
    }

    record.closeAttempting = false;

    this.finishClose();
  }

  private finishClose(): void {
    const record = this.record;

    if (
      !this.closing ||
      this.settled ||
      record.closeAttempting ||
      this.httpWork.hasPending ||
      this.activeExecutions.size > 0 ||
      this.activeRequestExecutions.size > 0 ||
      this.entryImport?.state === "admitted" ||
      this.entryImport?.state === "observing" ||
      record.startupImports.some(
        (item) => item.state === "invoking" || item.state === "observing",
      ) ||
      [...this.failedSessionStarts].some((start) => start.state === "pending") ||
      [...this.requestSessionOperations].some(
        (operation) => operation.state === "invoking" || operation.state === "pending",
      ) ||
      record.state === "issued" ||
      record.state === "consumed" ||
      record.state === "completing"
    )
      return;

    // Seal before waiting for the entry drain because it joins this same application promise.
    this.sealApplicationImports();

    if (this.applicationDrainState === "pending") return;

    if (record.state === "associated" && (!record.closeStarted || record.drainState === "pending"))
      return;

    if (!this.nativeAdmissionFinished) {
      this.nativeAdmissionFinished = true;

      try {
        this.nativeWork.finishAdmission();
      } catch (reason) {
        this.nativeWorkState = "unacknowledged";
        this.nativeWorkFailure ??= { reason };
      }
    }

    if (this.nativeWorkState === "pending") return;

    this.settled = true;

    const failures = [
      ...record.cleanupFailures,
      ...this.httpWork.retainedFailures,
      ...this.executionFailures,
    ];

    if (record.constructionFailure)
      failures.unshift(
        new Error("Native entry construction is unacknowledged", {
          cause: record.constructionFailure.reason,
        }),
      );

    for (const item of record.startupImports)
      if (item.failure)
        failures.push(
          new Error(`Native startup import ${item.role} is ${item.state}`, {
            cause: item.failure.reason,
          }),
        );

    if (this.entryImport?.state === "rejected" && this.entryImport.outcome)
      failures.push(this.entryImport.outcome.reason);

    if (record.state !== "associated" && this.applicationDrainFailure)
      failures.push(this.applicationDrainFailure.reason);

    if (this.nativeWorkFailure) failures.push(this.nativeWorkFailure.reason);

    for (const start of this.failedSessionStarts)
      if (start.failure) failures.push(start.failure.reason);

    for (const operation of this.requestSessionOperations)
      if (operation.state === "unacknowledged" && operation.failure)
        failures.push(operation.failure.reason);

    if (failures.length === 1) this.rejectClose(failures[0]);
    else if (failures.length > 1)
      this.rejectClose(new AggregateError(failures, "Native module retirement is incomplete"));
    else this.resolveClose();
  }
}

/**
 * @internal Allocate one private physical module parent.
 * The fixed Tooling bridge must synchronously call this before authored entry evaluation,
 * retain the returned view, and supply its exact capability to the generated constructor.
 *
 * @param buildIdentity The trusted nonempty identity captured by that bridge.
 * @returns A frozen runtime view isolated from every other factory call, including calls with the
 * same build identity.
 * @throws {TypeError} If `buildIdentity` is not a nonempty string.
 *
 * The factory cannot enforce its caller ordering.
 *
 * `drain` reports asynchronous close failure through its returned promise. This source joins the
 * original entry import, route imports, successful and failed request-session retirement, admitted
 * request response/body work, and registered native Graph, BindingContext, and operation joins.
 * Missing completion for admitted owned work keeps the result pending or incomplete.
 */
export function createNativeModuleRuntime(buildIdentity: string): NativeModuleRuntimeV1 {
  return createNativeModuleRuntimeState(buildIdentity).nativeRuntime;
}

/**
 * @internal Reserve one actual route-module import under its associated entry and live request.
 * Call this immediately before invoking the original dynamic import. The fixed caller must pass
 * the exact module custody, entry, and route identity retained by the native bridge.
 *
 * @param custody The opaque custody issued to this module's exact entry.
 * @param entry The actual associated server entry.
 * @param routeId The nonempty identity of the route being imported.
 * @returns A one-use handle for observing the original import Promise or retaining its synchronous
 * invocation failure.
 * @throws {TypeError} If custody, entry, route identity, or the active request reservation is not
 * the exact live association, or if application imports were already sealed.
 */
export function beginNativeApplicationImport(
  custody: object,
  entry: object,
  routeId: string,
): NativeApplicationImportUseV1 {
  const parent = moduleCustodies.get(custody);

  if (!parent) throw new TypeError("A native application import requires its exact module custody");

  return parent.beginNativeApplicationImport(entry, routeId);
}

/**
 * @internal Return the cached application-import drain owned by the exact native module parent.
 * The Hosting entry calls this from its own close path so the entry remains the reporting channel
 * for shared application import failures.
 *
 * @param custody The opaque custody issued to this module's exact entry.
 * @param entry The actual associated server entry.
 * @returns The same Promise for every call through this parent. It settles after parent close seals
 * application admission and every admitted original import reaches an observed outcome.
 * @throws {TypeError} If custody or entry is not the exact association.
 */
export function drainNativeApplication(custody: object, entry: object): Promise<void> {
  const parent = moduleCustodies.get(custody);

  if (!parent) throw new TypeError("A native application drain requires its exact module custody");

  return parent.drainNativeApplication(entry);
}

function createNativeModuleRuntimeState(buildIdentity: string): {
  readonly parent: NativeModuleParent;
  readonly nativeRuntime: NativeModuleRuntimeV1;
} {
  if (typeof buildIdentity !== "string" || !buildIdentity)
    throw new TypeError("A native module owner requires its trusted build identity");

  const parent = new NativeModuleParent(buildIdentity);

  const nativeRuntime: NativeModuleRuntimeV1 = Object.freeze({
    buildIdentity,
    entryCapability: parent.entryCapability,
    consumeEntryCapability: (capability: object) => parent.consumeEntryCapability(capability),
    retireUnusedEntryCapability: (capability: object) =>
      parent.retireUnusedEntryCapability(capability),
    completeEntryConstruction<Entry extends object>(
      construction: NativeEntryConstruction,
      entry: Entry,
      companion: NativeEntryOwnerV1<Entry>,
    ) {
      parent.completeEntryConstruction(construction, entry, companion);
    },
    failEntryConstruction: (construction: NativeEntryConstruction, reason: unknown) =>
      parent.failEntryConstruction(construction, reason),
    beginEntryImport: () => parent.beginEntryImport(),
    acquireHttpRequestUse: (
      entry: object,
      request: Request,
      mode: "native-delivery" | "platform-handoff" = "native-delivery",
    ) => parent.acquireHttpRequestUse(entry, request, mode),
    acquireUnacknowledgedHttpRequestUse: (entry: object, request: Request) =>
      parent.acquireUnacknowledgedHttpRequestUse(entry, request),
    claimHttpRequestUse: (entry: object, request: Request) =>
      parent.claimHttpRequestUse(entry, request),
    beginStaticBuildExecution: (entry: object, dataBinding?: DataBindingBootstrap) =>
      parent.beginStaticBuildExecution(entry, dataBinding),
    beginStaticRenderExecution: (context: ActualExecutionContext) =>
      parent.beginStaticRenderExecution(context),
    acquireExecutionServerRenderSessionLifetime: (execution: BoundServerExecution) =>
      parent.acquireExecutionServerRenderSessionLifetime(execution),
    beginIndependentServerExecution: (execution: BoundServerExecution) =>
      parent.beginIndependentServerExecution(execution),
    issueConfiguredProviderInstallation: (
      entry: object,
      moduleCustody: object,
      configuration: StaticProviderConfiguration,
      driver: ConfiguredProviderDriver,
    ) => parent.issueConfiguredProviderInstallation(entry, moduleCustody, configuration, driver),
    issueCloudflareWorkerReadProviderInstallation: (
      entry: object,
      moduleCustody: object,
      configuration: StaticProviderConfiguration,
      driver: CloudflareWorkerReadProviderDriver,
    ) =>
      parent.issueCloudflareWorkerReadProviderInstallation(
        entry,
        moduleCustody,
        configuration,
        driver,
      ),
    bindConfiguredProvider: (
      entry: object,
      moduleCustody: object,
      installation: ConfiguredProviderInstallation,
    ) => parent.bindConfiguredProvider(entry, moduleCustody, installation),
    registerScopedInvalidationProducer: (
      entry: object,
      binding: ServerBackendBinding,
      producer: ScopedInvalidationProducer,
    ) => parent.registerScopedInvalidationProducer(entry, binding, producer),
    beginProviderJobExecution: (entry: object, binding: ServerBackendBinding) =>
      parent.beginProviderJobExecution(entry, binding),
    beginCloudflareStaticAdmissionJob: (
      entry: object,
      binding: ServerBackendBinding,
      request: Request,
    ) => parent.beginCloudflareStaticAdmissionJob(entry, binding, request),
    invokeProviderOperation: <K extends ProviderCommand>(
      context: ActualExecutionContext,
      command: K,
      input: ProviderInput<K>,
    ) => parent.invokeProviderOperation(context, command, input),
    runServerExecution: <Result extends NativeServerExecutionOperation>(
      execution: BoundServerExecution,
      producer: (context: ServerExecutionContext) => Result,
    ): Result => parent.runServerExecution(execution, producer),
    actualExecutionContextFor: (execution: BoundServerExecution) =>
      parent.actualExecutionContextFor(execution),
    assertCurrentProviderJobExecution: (
      context: ActualExecutionContext,
      entry: object,
      configuration?: StaticProviderConfiguration,
      owner?: Owner<RuntimeServices>,
    ) => parent.assertCurrentProviderJobExecution(context, entry, configuration, owner),
    captureStaticCacheAssociation: (
      context: ActualExecutionContext,
      owner: Owner<RuntimeServices>,
      association: StaticCacheAssociation | null,
    ) => parent.captureStaticCacheAssociation(context, owner, association),
    assertCurrentStaticCacheAssociation: (
      context: ActualExecutionContext,
      owner: Owner<RuntimeServices>,
      association: StaticCacheAssociation | null,
      captured: DataBindingEnvironment | undefined,
    ) => parent.assertCurrentStaticCacheAssociation(context, owner, association, captured),
    staticCacheScopeFor: (context: ActualExecutionContext) => parent.staticCacheScopeFor(context),
    staticSelectionScopeFor: (context: ActualExecutionContext) =>
      parent.staticSelectionScopeFor(context),
    captureRequestStaticCacheAssociation: (
      context: ActualExecutionContext,
      owner: Owner<RuntimeServices>,
      association: StaticCacheAssociation | null,
    ) => parent.captureRequestStaticCacheAssociation(context, owner, association),
    assertCurrentRequestStaticCacheAssociation: (
      context: ActualExecutionContext,
      owner: Owner<RuntimeServices>,
    ) => parent.assertCurrentRequestStaticCacheAssociation(context, owner),
    admitStaticGeneration: (
      context: ActualExecutionContext,
      owner: Owner<RuntimeServices>,
      request: StaticGenerationAdmissionRequestV1,
    ) => parent.admitStaticGeneration(context, owner, request),
    issueVisitorSelectedArrival: (context: ActualExecutionContext, request: Request) =>
      parent.issueVisitorSelectedArrival(context, request),
    bindVisitorSelectedServing: (
      context: ActualExecutionContext,
      owner: Owner<RuntimeServices>,
      request: StaticGenerationAdmissionRequestV1,
      invocation: SelectedServingInvocation,
    ) => parent.bindVisitorSelectedServing(context, owner, request, invocation),
    invokeCloudflareVisitorAdmission: (
      context: ActualExecutionContext,
      owner: Owner<RuntimeServices>,
      request: StaticGenerationAdmissionRequestV1,
      invocation: SelectedServingInvocation,
      witness: SelectedServingWitness,
      comparison: object,
    ) =>
      parent.invokeCloudflareVisitorAdmission(
        context,
        owner,
        request,
        invocation,
        witness,
        comparison,
      ),
    readCloudflareVisitorDispatch: (
      context: ActualExecutionContext,
      dispatch: SelectedVisitorDispatch,
    ) => parent.readCloudflareVisitorDispatch(context, dispatch),
    serveStaticRequest: (
      context: ActualExecutionContext,
      owner: Owner<RuntimeServices>,
      method: "GET" | "HEAD",
      request: StaticGenerationAdmissionRequestV1,
      arrival: SelectedArrivalWitness | undefined,
    ) => parent.serveStaticRequest(context, owner, method, request, arrival),
    closeExecutionAdmission: (execution: BoundServerExecution) =>
      parent.closeExecutionAdmission(execution),
    beginExecutionClose: (execution: BoundServerExecution) => parent.beginExecutionClose(execution),
    finishExecutionAdmission: (execution: BoundServerExecution) =>
      parent.finishExecutionAdmission(execution),
    beginClose: () => parent.beginClose(),
    drain: () => parent.closePromise,
    ownerForEntry<Entry extends object>(entry: Entry): NativeEntryOwnerV1<Entry> {
      return parent.ownerForEntry(entry);
    },
  });

  return { parent, nativeRuntime };
}

interface NativeModuleEntryBridge {
  readonly nativeRuntime: NativeModuleRuntimeV1;
  readonly entryCapability: object;
  readonly moduleCustody: object;
  observeSelectedRequest(
    entry: object,
    request: Request,
  ): { readonly release: () => void } | undefined;
  admitRequestScope(createScope: () => NativeRequestScope): void;
  admitClosureBindings(value: unknown): void;
  admitClosureBindings(
    value: unknown,
    witness: unknown,
    hostSeal: NativeHostSealV1,
  ): NativeRequestImportHostAdmissionV1;
  failEntryBootstrap(reason: unknown): void;
  acquireGraphConstruction(checkedUse?: CheckedGraphConstructionUse): NativeGraphConstruction;
  isNativeRequestImportOwner(
    owner: Owner<RuntimeServices>,
    thunk: NativeRequestImportThunk,
  ): boolean;
  requestOwnedModuleImport(
    owner: Owner<RuntimeServices>,
    thunk: NativeRequestImportThunk,
  ): Promise<unknown>;
  runRequestSessionLifetime<Result extends { readonly retired: Promise<void> }>(
    moduleCustody: object,
    entry: object,
    request: Request,
    use: NativeHttpRequestUseV1,
    operation: (
      lifetime: ServerRenderSessionLifetime,
      requestExecutionContext: ServerRequestExecutionContext,
      actualExecutionContext: ActualExecutionContext,
      requestComposition?: NativeRequestCompositionSessionV1,
    ) => Result,
  ): Result;
  createEntry<Input, Entry extends object>(
    createInput: (startupImports: NativeEntryStartupImports) => Promise<Input>,
    capability: object,
    constructEntry: (
      input: Input,
      closureBindings: ClosedClosureBindingsV1,
      hostSeal?: NativeHostSealV1,
    ) => Promise<{ readonly entry: Entry; readonly companion: NativeEntryOwnerV1<Entry> }>,
  ): Promise<Entry>;
  ownerForEntry<Entry extends object>(entry: Entry): NativeEntryOwnerV1<Entry>;
}

/** @internal Direct leaf only: the authenticated compiled bridge retains this exact facade. */
export function createNativeModuleEntryBridge(buildIdentity: string): NativeModuleEntryBridge {
  const { parent, nativeRuntime } = createNativeModuleRuntimeState(buildIdentity);
  let scopeAdmissionAttempted = false;
  let admissionAttempted = false;
  let admitted: ClosedClosureBindingsV1 | undefined;
  let admissionFailure: { readonly reason: unknown } | undefined;

  const retainAdmissionFailure = (reason: unknown): unknown => {
    if (!admissionFailure) {
      admissionFailure = { reason };
      parent.failEntryBridgeAdmission(reason);
    }

    return admissionFailure.reason;
  };

  const requireAdmittedBindings = (): ClosedClosureBindingsV1 => {
    if (admissionFailure) throw admissionFailure.reason;

    parent.assertRequestScopeAdmitted();

    if (!admitted)
      throw new TypeError(
        "The native entry requires admitted closure bindings before its input loader",
      );

    return admitted;
  };

  function admitClosureBindings(value: unknown): void;
  function admitClosureBindings(
    value: unknown,
    witness: unknown,
    hostSeal: NativeHostSealV1,
  ): NativeRequestImportHostAdmissionV1;
  function admitClosureBindings(
    value: unknown,
    ...privateArguments: [] | [unknown, NativeHostSealV1]
  ): NativeRequestImportHostAdmissionV1 | void {
    if (admissionAttempted)
      throw retainAdmissionFailure(
        new TypeError("The native closure binding admission is one-use"),
      );

    admissionAttempted = true;

    try {
      if (admissionFailure) throw admissionFailure.reason;

      parent.assertEntryBridgeAdmission();
      parent.assertRequestScopeAdmitted();

      const bindings = readClosedClosureBindingsV1(value);

      if (!bindings || bindings.buildIdentity !== buildIdentity)
        throw new TypeError("The native bridge has no matching closed target bindings");

      if (privateArguments.length === 0) {
        admitted = bindings;
        return;
      }

      const [witness, hostSeal] = privateArguments;

      if (privateArguments.length !== 2 || typeof hostSeal !== "function")
        throw new TypeError("The native request-import admission requires its fixed Host sealer");

      const admission = parent.admitRequestImports(bindings, witness, hostSeal, nativeRuntime);

      admitted = bindings;
      return admission;
    } catch (reason) {
      throw retainAdmissionFailure(reason);
    }
  }

  return Object.freeze({
    nativeRuntime,
    entryCapability: nativeRuntime.entryCapability,
    moduleCustody: parent.moduleCustody,
    observeSelectedRequest: (entry: object, request: Request) =>
      parent.observeSelectedRequest(entry, request),
    admitRequestScope(createScope: () => NativeRequestScope) {
      if (scopeAdmissionAttempted)
        throw retainAdmissionFailure(
          new TypeError("The native request scope admission is one-use"),
        );

      scopeAdmissionAttempted = true;

      try {
        if (admissionFailure) throw admissionFailure.reason;

        parent.assertEntryBridgeAdmission();

        if (typeof createScope !== "function")
          throw new TypeError("The native request scope requires its fixed constructor");

        const scope = createScope();

        parent.assertEntryBridgeAdmission();
        parent.installRequestScope(scope);
      } catch (reason) {
        throw retainAdmissionFailure(reason);
      }
    },
    admitClosureBindings,
    failEntryBootstrap(reason: unknown) {
      scopeAdmissionAttempted = true;
      admissionAttempted = true;
      retainAdmissionFailure(reason);
    },
    acquireGraphConstruction: (checkedUse?: CheckedGraphConstructionUse) =>
      parent.acquireGraphConstruction(checkedUse),
    isNativeRequestImportOwner: (owner: Owner<RuntimeServices>, thunk: NativeRequestImportThunk) =>
      parent.isNativeRequestImportOwner(owner, thunk),
    requestOwnedModuleImport: (owner: Owner<RuntimeServices>, thunk: NativeRequestImportThunk) =>
      parent.requestOwnedModuleImport(owner, thunk),
    runRequestSessionLifetime: <Result extends { readonly retired: Promise<void> }>(
      moduleCustody: object,
      entry: object,
      request: Request,
      use: NativeHttpRequestUseV1,
      operation: (
        lifetime: ServerRenderSessionLifetime,
        requestExecutionContext: ServerRequestExecutionContext,
        actualExecutionContext: ActualExecutionContext,
        requestComposition?: NativeRequestCompositionSessionV1,
      ) => Result,
    ): Result =>
      parent.runRequestSessionLifetime(
        moduleCustody,
        entry,
        request,
        use,
        (lifetime, requestExecutionContext, actualExecutionContext, requestComposition) =>
          requestComposition === undefined
            ? operation(lifetime, requestExecutionContext, actualExecutionContext)
            : operation(
                lifetime,
                requestExecutionContext,
                actualExecutionContext,
                requestComposition,
              ),
      ),
    async createEntry<Input, Entry extends object>(
      createInput: (startupImports: NativeEntryStartupImports) => Promise<Input>,
      capability: object,
      constructEntry: (
        input: Input,
        closureBindings: ClosedClosureBindingsV1,
        hostSeal?: NativeHostSealV1,
      ) => Promise<{ readonly entry: Entry; readonly companion: NativeEntryOwnerV1<Entry> }>,
    ): Promise<Entry> {
      const construction = parent.consumeEntryBridgeCapability(capability);

      try {
        const closureBindings = requireAdmittedBindings();
        const input = await createInput(parent.entryStartupImports(construction));

        parent.sealEntryStartupImports(construction);
        requireAdmittedBindings();
        const hostSeal = parent.captureRequestImportInput(input);
        const { entry, companion } =
          hostSeal === undefined
            ? await constructEntry(input, closureBindings)
            : await constructEntry(input, closureBindings, hostSeal);

        requireAdmittedBindings();
        nativeRuntime.completeEntryConstruction(construction, entry, companion);
        parent.completeRequestImportEntry(entry);
        return entry;
      } catch (reason) {
        try {
          nativeRuntime.failEntryConstruction(construction, reason);
        } catch (failure) {
          throw new AggregateError(
            [reason, failure],
            "Native entry construction and failure retention failed",
            {
              cause: reason,
            },
          );
        }

        throw reason;
      }
    },
    ownerForEntry<Entry extends object>(entry: Entry): NativeEntryOwnerV1<Entry> {
      return nativeRuntime.ownerForEntry(entry);
    },
  });
}

/** @internal Check the input and fulfillment of an actual provider invocation in its live execution. */
export function actualProviderInvocationMatches(
  context: ActualExecutionContext,
  command: ProviderCommand,
  input: unknown,
  invocation: unknown,
  result: unknown,
): boolean {
  if (typeof invocation !== "object" || invocation === null) return false;
  const use = providerInvocationRecords.get(invocation);

  return (
    use !== undefined &&
    use.actual === context &&
    actualExecutionContexts.get(context) === use.execution &&
    use.parent.matchesProviderInvocationFrame(use) &&
    use.command === command &&
    use.commandInput === input &&
    use.state === "fulfilled" &&
    use.commandFulfillment !== undefined &&
    use.commandFulfillment.value === result
  );
}

/** @internal Check the current configured request against its native module parent's build. */
export function actualExecutionBuildMatches(
  context: ActualExecutionContext,
  buildIdentity: string,
): boolean {
  const record =
    typeof context === "object" && context !== null
      ? actualExecutionContexts.get(context)
      : undefined;

  return (
    record !== undefined &&
    record.actual === context &&
    record.parent.matchesServingBuild(context, buildIdentity)
  );
}

/** @internal Check the current configured provider job against its native module parent's build. */
export function actualProviderJobBuildMatches(
  context: ActualExecutionContext,
  buildIdentity: string,
): boolean {
  const record =
    typeof context === "object" && context !== null
      ? actualExecutionContexts.get(context)
      : undefined;

  return (
    record !== undefined &&
    record.actual === context &&
    record.parent.matchesProviderJobBuild(context, buildIdentity)
  );
}

/** @internal Project scope facts from the actual live configured request. */
export function configuredStaticScopeFor(
  context: ActualExecutionContext,
): ActualConfiguredStaticScope | null {
  const record =
    typeof context === "object" && context !== null
      ? actualExecutionContexts.get(context)
      : undefined;

  return record !== undefined && record.actual === context
    ? record.parent.configuredStaticScopeFor(context)
    : null;
}

/** @internal Enter the captured Runtime scope for the exact active producer without wrapping its result. */
export function runWithServerScope<Result>(
  execution: BoundServerExecution,
  callback: () => Result,
): Result {
  const record =
    typeof execution === "object" && execution !== null
      ? boundServerExecutions.get(execution)
      : undefined;

  if (!record || record.actual.execution !== execution)
    throw new TypeError("A server scope requires its genuine Runtime execution");

  return record.parent.runWithServerScope(execution, callback);
}

/** @internal Invoke the configured fixed producer from the exact active Runtime frame. */
export function invokeScopedInvalidation(
  execution: BoundServerExecution,
  input: ScopedInvalidationInput,
): ServerProducerOperation {
  const record =
    typeof execution === "object" && execution !== null
      ? boundServerExecutions.get(execution)
      : undefined;

  if (!record || record.actual.execution !== execution)
    throw new TypeError("A scoped invalidation requires its genuine Runtime execution");

  return record.parent.invokeScopedInvalidation(execution, input);
}

interface CheckedSourcePlanFault {
  readonly reason: unknown;
  readonly plan?: object;
  readonly original?: Promise<void>;
}

const checkedSourcePlanFaults = new WeakMap<Owner<RuntimeServices>, CheckedSourcePlanFault>();

function checkedSourceExecutionForOwner(
  owner: Owner<RuntimeServices>,
): NativeExecutionRecord | undefined {
  if (readOwnerCleanupDisposition(owner).state !== "not-started")
    throw new TypeError("A checked source requires its original live Owner");

  owner.assertActive();

  const request = physicalNativeRequestForOwner(owner);
  const execution = physicalNativeExecutionForOwner(owner);

  if (request !== undefined && execution !== undefined)
    throw new TypeError("A checked source cannot have two native execution lifetimes");

  for (let current: Owner<RuntimeServices> | null = owner; current; current = current.parent) {
    if (current.context !== owner.context)
      throw new TypeError("A checked source cannot cross Runtime Owner contexts");

    const binding = readServerSourceOwnerBinding(current);

    if (binding === undefined) continue;

    if (
      (binding.kind === "request" &&
        (request !== binding.reservation || execution !== undefined)) ||
      (binding.kind === "execution" && (execution !== binding.reservation || request !== undefined))
    )
      throw new TypeError("A checked source requires its Owner's exact native lifetime");

    const record = boundServerExecutions.get(binding.execution);

    if (!record || record.parent !== binding.parent)
      throw new TypeError("A checked source has no canonical native execution record");

    return record.parent.assertCheckedSourceOwnerBinding(current, binding);
  }

  if (request !== undefined || execution !== undefined)
    throw new TypeError("A checked source requires its native Owner policy context");

  return undefined;
}

/**
 * @internal Retain one actual native preparation's registration cleanup before callouts.
 * @param owner The actual Owner retaining this preparation, with its original native lineage.
 * @param prepare The fixed native preparation call; it must return its real plan and retired Promise.
 * @returns The exact plan returned by prepare. Its retired Promise is never replaced.
 * @throws The original preparation cause after native-owned temporary cleanup. A returned plan
 * without its observable original retirement remains unacknowledged; no graph or external work
 * is acknowledged by completion of this preparation reservation.
 */
export function runCheckedSourcePlanPreparation<T extends { readonly retired: Promise<void> }>(
  owner: Owner<RuntimeServices>,
  prepare: () => T,
): T {
  const execution = checkedSourceExecutionForOwner(owner);

  if (typeof prepare !== "function")
    throw new TypeError("A checked source preparation requires its actual fixed call");

  return retainSourcePlan(owner, execution, prepare);
}

function retainSourcePlan<T extends { readonly retired: Promise<void> }>(
  owner: Owner<RuntimeServices>,
  execution: NativeExecutionRecord | undefined,
  prepare: () => T,
): T {
  const work =
    execution === undefined
      ? undefined
      : acquirePhysicalNativeExecutionWork(execution.nativeLifetime, true);
  let resolveOwnerJoin: (() => void) | undefined;
  let rejectOwnerJoin: ((reason: unknown) => void) | undefined;

  if (work !== undefined) {
    beginPhysicalNativeWork(work);
  } else {
    const ownerJoin = new NativePromise<void>((resolve, reject) => {
      resolveOwnerJoin = resolve;
      rejectOwnerJoin = reject;
    });

    nativeReflectApply(nativePromiseThen, ownerJoin, [undefined, () => undefined]);
    owner.onCleanup(() => ownerJoin);
  }

  let plan: T;

  try {
    plan = prepare();
  } catch (reason) {
    // Native preparation closes its own temporary registrations before rethrow;
    // returned input claims and existing graph work retain their separate owners.
    if (work !== undefined) completePhysicalNativeWork(work);
    else resolveOwnerJoin!();

    throw reason;
  }

  let original: Promise<void> | undefined;

  try {
    original = plan.retired;

    if (!(original instanceof NativePromise))
      throw new TypeError("A native source plan requires its exact original retirement Promise");

    if (work !== undefined) retainPhysicalNativeWork(work, original);
    else nativeReflectApply(nativePromiseThen, original, [resolveOwnerJoin, rejectOwnerJoin]);
  } catch (reason) {
    checkedSourcePlanFaults.set(owner, {
      reason,
      plan,
      ...(original === undefined ? {} : { original }),
    });
    if (work !== undefined) failPhysicalNativeWork(work, reason);
  }

  return plan;
}

type CheckedComponentSourceDeclaration = NonNullable<
  ReturnType<typeof readActualComponentSourceUses>
>;
type CheckedQuerySourceSnapshot = NonNullable<ReturnType<typeof readActualQueryPreparation>>;
type CheckedGraphSourceReceipt = NonNullable<ReturnType<typeof readActualGraphConstruction>>;

type CheckedFeedSourceSnapshot = NonNullable<ReturnType<typeof readActualFeedPreparation>>;

interface OrdinaryFeedGuard {
  readonly preparations: ReadonlyMap<object, { readonly feed: CheckedFeedSourceSnapshot }>;
  readonly stages: ReadonlyMap<
    object,
    {
      readonly source: { readonly owner: Owner; readonly use: object; readonly actual: object };
      readonly feed: CheckedFeedSourceSnapshot;
      readonly stage: ActualPositionedFeedStage;
      readonly stageFeed: CheckedFeedSourceSnapshot;
    }
  >;
}

type CheckedSourceReceipt =
  | { readonly kind: "reactive"; readonly receipt: ActualReactiveConstruction }
  | { readonly kind: "query"; readonly view: object }
  | { readonly kind: "channel"; readonly receipt: ActualChannelPreparation }
  | { readonly kind: "feed"; readonly receipt: object; readonly view: object }
  | { readonly kind: "graph"; readonly receipt: CheckedGraphSourceReceipt };

interface CheckedSourceCallRecord {
  readonly owner: Owner<RuntimeServices>;
  readonly use: CheckedResumeSourceUse;
  readonly declaration: CheckedComponentSourceDeclaration;
  readonly mode: "record" | "passive";
  state: "invoking" | "returned" | "failed";
  value?: unknown;
  receipt?: CheckedSourceReceipt;
  failure?: { readonly reason: unknown };
}

const checkedSourceCalls = new WeakMap<Owner<RuntimeServices>, Set<CheckedSourceCallRecord>>();

export function prepareCheckedRouteOrder(
  owner: Owner<RuntimeServices>,
  expected: readonly CheckedResumeSourceUse[],
): () => void {
  const start = checkedSourceCalls.get(owner)?.size ?? 0;

  return () => {
    const calls = [...(checkedSourceCalls.get(owner) ?? [])].slice(start);

    if (
      calls.length !== expected.length ||
      calls.some(
        (call, index) =>
          call.owner !== owner ||
          call.use !== expected[index] ||
          call.state !== "returned" ||
          call.failure ||
          !call.receipt ||
          call.declaration !== checkedSourceDeclaration(owner, call.use),
      )
    )
      throw new TypeError("A route did not construct its checked sources in order");
  };
}

function checkedSourceDeclaration(
  owner: Owner<RuntimeServices>,
  use: CheckedResumeSourceUse,
): CheckedComponentSourceDeclaration {
  checkedSourceExecutionForOwner(owner);

  const declaration = readActualComponentSourceUses(owner);

  if (
    !declaration ||
    !Object.isFrozen(declaration.sourceUses) ||
    !Object.isFrozen(use) ||
    !declaration.sourceUses.includes(use)
  )
    throw new TypeError("A checked source requires its original admitted component use");

  return declaration;
}

function checkedGraphSourceReceipt(
  value: unknown,
  use?: CheckedResumeSourceUse,
): CheckedGraphSourceReceipt | undefined {
  if ((typeof value !== "object" || value === null) && typeof value !== "function") return;

  const receipt = readActualGraphConstruction(value as Graph);

  if (receipt === undefined) return;

  if (receipt.graph !== value || (use !== undefined && receipt.checkedUse !== use))
    throw new TypeError("A graph source requires its actual original construction/use pair");

  if (receipt.construction !== undefined) {
    assertPhysicalGraphConstructionUse(receipt.construction, receipt.checkedUse, receipt.graph);

    if (readPhysicalGraphConstructionUse(receipt.graph) !== receipt.checkedUse)
      throw new TypeError("A graph source has no matching admitted native construction");
  }

  return receipt;
}

type CheckedFeedMirrorIdentity = Readonly<{
  readonly sourceCell: CheckedFeedSourceSnapshot["baseGroup"]["mirrors"]["sourceCell"];
  readonly projectedValue: CheckedFeedSourceSnapshot["baseGroup"]["mirrors"]["projectedValue"];
  readonly failure: CheckedFeedSourceSnapshot["baseGroup"]["mirrors"]["failure"];
  readonly projectionFailure: CheckedFeedSourceSnapshot["baseGroup"]["mirrors"]["projectionFailure"];
}>;

type CheckedFeedProjectionIdentity = Readonly<{
  readonly checkedUse: CheckedFeedSourceSnapshot["baseGroup"]["projections"][number]["checkedUse"];
  readonly view: CheckedFeedSourceSnapshot["baseGroup"]["projections"][number]["view"];
  readonly controller: CheckedFeedSourceSnapshot["baseGroup"]["projections"][number]["controller"];
  readonly mirrors: CheckedFeedMirrorIdentity;
  readonly backingProjection: CheckedFeedSourceSnapshot["baseGroup"]["projections"][number]["backingProjection"];
  readonly policy: CheckedFeedSourceSnapshot["baseGroup"]["projections"][number]["policy"];
}>;

type CheckedFeedSourceIdentity = Readonly<{
  readonly receipt: CheckedFeedSourceSnapshot["receipt"];
  readonly view: CheckedFeedSourceSnapshot["view"];
  readonly checkedUse: CheckedFeedSourceSnapshot["checkedUse"];
  readonly facts: Readonly<{
    readonly owner: CheckedFeedSourceSnapshot["facts"]["owner"];
    readonly checkedUse: CheckedFeedSourceSnapshot["facts"]["checkedUse"];
    readonly graph: CheckedFeedSourceSnapshot["facts"]["graph"];
    readonly declaration: CheckedFeedSourceSnapshot["facts"]["declaration"];
    readonly member: CheckedFeedSourceSnapshot["facts"]["member"];
    readonly binding: CheckedFeedSourceSnapshot["facts"]["binding"];
    readonly memberOwner: CheckedFeedSourceSnapshot["facts"]["memberOwner"];
    readonly memberKey: CheckedFeedSourceSnapshot["facts"]["memberKey"];
    readonly receiver: CheckedFeedSourceSnapshot["facts"]["receiver"];
    readonly args: readonly unknown[];
    readonly input: CheckedFeedSourceSnapshot["facts"]["input"];
    readonly options: CheckedFeedSourceSnapshot["facts"]["options"];
    readonly inputSupplied: CheckedFeedSourceSnapshot["facts"]["inputSupplied"];
    readonly optionsSupplied: CheckedFeedSourceSnapshot["facts"]["optionsSupplied"];
    readonly source: CheckedFeedSourceSnapshot["facts"]["source"];
    readonly acquireReader: CheckedFeedSourceSnapshot["facts"]["acquireReader"];
    readonly releaseReader: CheckedFeedSourceSnapshot["facts"]["releaseReader"];
    readonly resolveEnvironment: CheckedFeedSourceSnapshot["facts"]["resolveEnvironment"];
    readonly environment: CheckedFeedSourceSnapshot["facts"]["environment"];
  }>;
  readonly baseGroup: Readonly<{
    readonly identity: CheckedFeedSourceSnapshot["baseGroup"]["identity"];
    readonly baseView: CheckedFeedSourceSnapshot["baseGroup"]["baseView"];
    readonly baseController: CheckedFeedSourceSnapshot["baseGroup"]["baseController"];
    readonly mirrors: CheckedFeedMirrorIdentity;
    readonly backingSource: CheckedFeedSourceSnapshot["baseGroup"]["backingSource"];
    readonly projections: readonly CheckedFeedProjectionIdentity[];
    readonly controllers: readonly object[];
    readonly policies: readonly object[];
    readonly version: CheckedFeedSourceSnapshot["baseGroup"]["version"];
  }>;
  readonly attachment:
    | Readonly<{
        readonly claim: NonNullable<CheckedFeedSourceSnapshot["attachment"]>["claim"];
        readonly restoration: NonNullable<CheckedFeedSourceSnapshot["attachment"]>["restoration"];
        readonly checkpoint: NonNullable<CheckedFeedSourceSnapshot["attachment"]>["checkpoint"];
        readonly projectionOrdinals: readonly number[];
        readonly projectionControllers: readonly object[];
      }>
    | undefined;
}>;

function copyCheckedFeedMirrors(
  mirrors: CheckedFeedSourceSnapshot["baseGroup"]["mirrors"],
): CheckedFeedMirrorIdentity {
  return Object.freeze({
    sourceCell: mirrors.sourceCell,
    projectedValue: mirrors.projectedValue,
    failure: mirrors.failure,
    projectionFailure: mirrors.projectionFailure,
  });
}

function captureCheckedFeedSourceIdentity(
  snapshot: CheckedFeedSourceSnapshot,
): CheckedFeedSourceIdentity {
  return Object.freeze({
    receipt: snapshot.receipt,
    view: snapshot.view,
    checkedUse: snapshot.checkedUse,
    facts: Object.freeze({
      owner: snapshot.facts.owner,
      checkedUse: snapshot.facts.checkedUse,
      graph: snapshot.facts.graph,
      declaration: snapshot.facts.declaration,
      member: snapshot.facts.member,
      binding: snapshot.facts.binding,
      memberOwner: snapshot.facts.memberOwner,
      memberKey: snapshot.facts.memberKey,
      receiver: snapshot.facts.receiver,
      args: Object.freeze([...snapshot.facts.args]),
      input: snapshot.facts.input,
      options: snapshot.facts.options,
      inputSupplied: snapshot.facts.inputSupplied,
      optionsSupplied: snapshot.facts.optionsSupplied,
      source: snapshot.facts.source,
      acquireReader: snapshot.facts.acquireReader,
      releaseReader: snapshot.facts.releaseReader,
      resolveEnvironment: snapshot.facts.resolveEnvironment,
      environment: snapshot.facts.environment,
    }),
    baseGroup: Object.freeze({
      identity: snapshot.baseGroup.identity,
      baseView: snapshot.baseGroup.baseView,
      baseController: snapshot.baseGroup.baseController,
      mirrors: copyCheckedFeedMirrors(snapshot.baseGroup.mirrors),
      backingSource: snapshot.baseGroup.backingSource,
      projections: Object.freeze(
        snapshot.baseGroup.projections.map((projection) =>
          Object.freeze({
            checkedUse: projection.checkedUse,
            view: projection.view,
            controller: projection.controller,
            mirrors: copyCheckedFeedMirrors(projection.mirrors),
            backingProjection: projection.backingProjection,
            policy: projection.policy,
          }),
        ),
      ),
      controllers: Object.freeze([...snapshot.baseGroup.controllers]),
      policies: Object.freeze([...snapshot.baseGroup.policies]),
      version: snapshot.baseGroup.version,
    }),
    attachment:
      snapshot.attachment === undefined
        ? undefined
        : Object.freeze({
            claim: snapshot.attachment.claim,
            restoration: snapshot.attachment.restoration,
            checkpoint: snapshot.attachment.checkpoint,
            projectionOrdinals: Object.freeze([...snapshot.attachment.projectionOrdinals]),
            projectionControllers: Object.freeze([...snapshot.attachment.projectionControllers]),
          }),
  });
}

function sameFeedMirrors(
  before: CheckedFeedMirrorIdentity,
  after: CheckedFeedMirrorIdentity,
): boolean {
  return (
    before.sourceCell === after.sourceCell &&
    before.projectedValue === after.projectedValue &&
    before.failure === after.failure &&
    before.projectionFailure === after.projectionFailure
  );
}

function sameFeedReferences<T>(before: readonly T[], after: readonly T[]): boolean {
  if (before.length !== after.length) return false;

  return before.every((value, index) => Object.is(value, after[index]));
}

function sameCheckedFeedSourceIdentity(
  before: CheckedFeedSourceIdentity,
  after: CheckedFeedSourceIdentity,
  allowPassiveAttachment = false,
): boolean {
  if (
    before.receipt !== after.receipt ||
    before.view !== after.view ||
    before.checkedUse !== after.checkedUse
  )
    return false;

  const beforeFacts = before.facts;
  const afterFacts = after.facts;

  if (
    beforeFacts.owner !== afterFacts.owner ||
    beforeFacts.checkedUse !== afterFacts.checkedUse ||
    beforeFacts.graph !== afterFacts.graph ||
    beforeFacts.declaration !== afterFacts.declaration ||
    beforeFacts.member !== afterFacts.member ||
    beforeFacts.binding !== afterFacts.binding ||
    beforeFacts.memberOwner !== afterFacts.memberOwner ||
    beforeFacts.memberKey !== afterFacts.memberKey ||
    !Object.is(beforeFacts.receiver, afterFacts.receiver) ||
    !sameFeedReferences(beforeFacts.args, afterFacts.args) ||
    !Object.is(beforeFacts.input, afterFacts.input) ||
    !Object.is(beforeFacts.options, afterFacts.options) ||
    beforeFacts.inputSupplied !== afterFacts.inputSupplied ||
    beforeFacts.optionsSupplied !== afterFacts.optionsSupplied ||
    beforeFacts.source !== afterFacts.source ||
    beforeFacts.acquireReader !== afterFacts.acquireReader ||
    beforeFacts.releaseReader !== afterFacts.releaseReader ||
    beforeFacts.resolveEnvironment !== afterFacts.resolveEnvironment ||
    beforeFacts.environment !== afterFacts.environment
  )
    return false;

  const beforeGroup = before.baseGroup;
  const afterGroup = after.baseGroup;

  if (
    beforeGroup.identity !== afterGroup.identity ||
    beforeGroup.baseView !== afterGroup.baseView ||
    beforeGroup.baseController !== afterGroup.baseController ||
    !sameFeedMirrors(beforeGroup.mirrors, afterGroup.mirrors) ||
    (!allowPassiveAttachment && beforeGroup.backingSource !== afterGroup.backingSource) ||
    beforeGroup.version !== afterGroup.version ||
    !sameFeedReferences(beforeGroup.controllers, afterGroup.controllers) ||
    !sameFeedReferences(beforeGroup.policies, afterGroup.policies) ||
    beforeGroup.projections.length !== afterGroup.projections.length
  )
    return false;

  for (let index = 0; index < beforeGroup.projections.length; index++) {
    const beforeProjection = beforeGroup.projections[index]!;
    const afterProjection = afterGroup.projections[index]!;

    if (
      beforeProjection.checkedUse !== afterProjection.checkedUse ||
      beforeProjection.view !== afterProjection.view ||
      beforeProjection.controller !== afterProjection.controller ||
      !sameFeedMirrors(beforeProjection.mirrors, afterProjection.mirrors) ||
      beforeProjection.policy !== afterProjection.policy ||
      (!allowPassiveAttachment &&
        beforeProjection.backingProjection !== afterProjection.backingProjection)
    )
      return false;
  }

  const beforeAttachment = before.attachment;
  const afterAttachment = after.attachment;

  if (!allowPassiveAttachment) {
    if (beforeAttachment === undefined || afterAttachment === undefined)
      return beforeAttachment === afterAttachment;

    return (
      beforeAttachment.claim === afterAttachment.claim &&
      beforeAttachment.restoration === afterAttachment.restoration &&
      beforeAttachment.checkpoint === afterAttachment.checkpoint &&
      sameFeedReferences(beforeAttachment.projectionOrdinals, afterAttachment.projectionOrdinals) &&
      sameFeedReferences(
        beforeAttachment.projectionControllers,
        afterAttachment.projectionControllers,
      )
    );
  }

  if (
    beforeAttachment !== undefined ||
    afterAttachment === undefined ||
    beforeGroup.backingSource !== undefined ||
    afterGroup.backingSource !== afterAttachment.restoration.source ||
    afterAttachment.claim.restoration !== afterAttachment.restoration ||
    afterAttachment.claim.store !== afterAttachment.restoration.source ||
    afterAttachment.checkpoint === undefined ||
    afterAttachment.projectionControllers.length !== afterAttachment.projectionOrdinals.length
  )
    return false;

  let previousGroupIndex = -1;

  for (let index = 0; index < afterAttachment.projectionControllers.length; index++) {
    const controller = afterAttachment.projectionControllers[index]!;
    const groupIndex = afterGroup.projections.findIndex(
      (projection) => projection.controller === controller,
    );
    const beforeProjection = beforeGroup.projections[groupIndex];
    const afterProjection = afterGroup.projections[groupIndex];
    const ordinal = afterAttachment.projectionOrdinals[index]!;

    if (
      groupIndex <= previousGroupIndex ||
      beforeProjection === undefined ||
      afterProjection === undefined ||
      beforeProjection.backingProjection !== undefined ||
      !Number.isSafeInteger(ordinal) ||
      ordinal < 0 ||
      ordinal >= afterAttachment.restoration.projections.length ||
      afterProjection.backingProjection !== afterAttachment.restoration.projections[ordinal]
    )
      return false;

    previousGroupIndex = groupIndex;
  }

  for (let index = 0; index < beforeGroup.projections.length; index++) {
    const beforeProjection = beforeGroup.projections[index]!;
    const afterProjection = afterGroup.projections[index]!;

    if (
      !afterAttachment.projectionControllers.includes(beforeProjection.controller) &&
      beforeProjection.backingProjection !== afterProjection.backingProjection
    )
      return false;
  }

  return true;
}

function assertCheckedFeedReadiness(
  snapshot: CheckedFeedSourceSnapshot,
  mode: "record" | "passive" | "preparing",
  allowDormantPassive = false,
): void {
  const group = snapshot.baseGroup;
  const requiredProjection =
    snapshot.view === group.baseView
      ? undefined
      : group.projections.find(
          (projection) =>
            projection.view === snapshot.view && projection.checkedUse === snapshot.checkedUse,
        );

  if (snapshot.view !== group.baseView && requiredProjection === undefined)
    throw new TypeError("A required Feed source has no actual checked projection");

  if (mode === "preparing") {
    if (
      group.stageState !== "pending" ||
      snapshot.attachment !== undefined ||
      group.backingSource !== undefined ||
      group.projections.some((projection) => projection.backingProjection !== undefined)
    )
      throw new TypeError("An unprepared Feed source must be dormant before staging");

    return;
  }

  if (mode === "record") {
    if (group.backingSource === undefined)
      throw new TypeError("A required Feed source has no actual backing Store");

    if (requiredProjection !== undefined && requiredProjection.backingProjection === undefined)
      throw new TypeError("A required original Feed projection has no actual backing projection");

    return;
  }

  const attachment = snapshot.attachment;

  if (allowDormantPassive && attachment === undefined) {
    if (
      group.backingSource !== undefined ||
      group.projections.some((projection) => projection.backingProjection !== undefined)
    )
      throw new TypeError("A passive Feed source must be dormant before provider acquisition");

    return;
  }

  if (
    group.backingSource === undefined ||
    attachment === undefined ||
    attachment.claim.restoration !== attachment.restoration ||
    attachment.claim.store !== attachment.restoration.source ||
    attachment.checkpoint === undefined ||
    group.backingSource !== attachment.restoration.source ||
    attachment.projectionOrdinals.length !== attachment.projectionControllers.length
  )
    throw new TypeError(
      "A passive Feed source requires its exact native claim, restoration, checkpoint and source",
    );

  let previousGroupIndex = -1;

  for (let index = 0; index < attachment.projectionControllers.length; index++) {
    const controller = attachment.projectionControllers[index]!;
    const groupIndex = group.projections.findIndex(
      (projection) => projection.controller === controller,
    );
    const projection = group.projections[groupIndex];
    const ordinal = attachment.projectionOrdinals[index]!;

    if (
      groupIndex <= previousGroupIndex ||
      projection === undefined ||
      !Number.isSafeInteger(ordinal) ||
      ordinal < 0 ||
      ordinal >= attachment.restoration.projections.length ||
      projection.backingProjection !== attachment.restoration.projections[ordinal]
    )
      throw new TypeError(
        "A selected Feed projection has no matching positioned restoration projection",
      );

    previousGroupIndex = groupIndex;
  }

  if (
    requiredProjection !== undefined &&
    !attachment.projectionControllers.includes(requiredProjection.controller)
  )
    throw new TypeError("A required passive Feed projection has no selected native attachment");
}

function checkedFeedSourceSnapshot(
  owner: Owner<RuntimeServices>,
  value: unknown,
  use: CheckedResumeSourceUse,
  mode: "record" | "passive" | "preparing",
  allowDormantPassive = false,
): CheckedFeedSourceSnapshot {
  const snapshot = readActualFeedPreparation(owner as Owner, value, use);

  if (
    snapshot === undefined ||
    snapshot.view !== value ||
    snapshot.checkedUse !== use ||
    snapshot.facts.owner !== owner
  )
    throw new TypeError("A Feed source requires its exact actual checked Data call");

  const declaration = checkedSourceDeclaration(owner, use);

  const baseUse = snapshot.facts.checkedUse as CheckedResumeSourceUse;

  if (baseUse.kind !== "feed" || checkedSourceDeclaration(owner, baseUse) !== declaration)
    throw new TypeError(
      "A Feed source requires its original base Feed use in the same component definition",
    );

  checkedGraphSourceReceipt(snapshot.facts.graph);

  const environment = snapshot.facts.environment;

  if (environment === undefined)
    throw new TypeError("A required Feed source has no resolved actual Data binding environment");

  if (environment !== currentDataBindingEnvironment(owner.context))
    throw new TypeError("A Feed source requires its own currently issued Data environment");

  for (let current: Owner<RuntimeServices> | null = owner; current; current = current.parent) {
    if (readServerSourceOwnerBinding(current) === undefined) continue;

    assertServerSourceOwnerDataIdentity(current, environment.application, environment.security);
    break;
  }

  assertCheckedFeedReadiness(snapshot, mode, allowDormantPassive);

  return snapshot;
}

function checkedChannelSource(
  owner: Owner<RuntimeServices>,
  value: unknown,
  use: CheckedResumeSourceUse,
): ActualChannelPreparation {
  const receipt = readActualChannelPreparation(owner as Owner, value, use);

  if (
    !receipt ||
    receipt.view !== value ||
    receipt.environment !== currentDataBindingEnvironment(owner.context)
  )
    throw new TypeError(
      "A Channel requires the original checked view and current Data environment",
    );

  for (let current: Owner<RuntimeServices> | null = owner; current; current = current.parent) {
    if (readServerSourceOwnerBinding(current) === undefined) continue;

    assertServerSourceOwnerDataIdentity(
      current,
      receipt.environment.application,
      receipt.environment.security,
    );
    break;
  }

  checkedGraphSourceReceipt(receipt.graph);
  return receipt;
}

function checkedQuerySourceSnapshot(
  owner: Owner<RuntimeServices>,
  value: unknown,
  use: CheckedResumeSourceUse,
  recheckAliases = true,
): CheckedQuerySourceSnapshot {
  const snapshot = readActualQueryPreparation(owner as Owner, value);

  if (!snapshot || snapshot.owner !== owner || snapshot.checkedUse !== use)
    throw new TypeError("A query source requires its actual once-recorded Data call");

  if (snapshot.kind === "profiled") {
    const environment = currentDataBindingEnvironment(owner.context);

    if (snapshot.environment !== environment)
      throw new TypeError("A query source requires its own currently issued Data environment");

    for (let current: Owner<RuntimeServices> | null = owner; current; current = current.parent) {
      if (readServerSourceOwnerBinding(current) === undefined) continue;

      assertServerSourceOwnerDataIdentity(current, environment.application, environment.security);
      break;
    }
  }

  checkedGraphSourceReceipt(snapshot.graph);

  if (recheckAliases) snapshot.recheckSourceAliases();

  return snapshot;
}

function invokeCheckedResumeSourceCall<T>(
  owner: Owner<RuntimeServices>,
  use: CheckedResumeSourceUse,
  construct: () => T,
  mode: "record" | "passive",
  observationCohort?: PassiveQueryObservationCohort,
  channelCall?: ExpectedPassiveChannelCall,
): T {
  const declaration = checkedSourceDeclaration(owner, use);

  if (typeof construct !== "function")
    throw new TypeError("A checked source requires its original generated call closure");

  if (
    use.kind !== "state" &&
    use.kind !== "derived" &&
    use.kind !== "query" &&
    use.kind !== "channel" &&
    use.kind !== "feed" &&
    use.kind !== "graph"
  )
    throw new TypeError("A checked source has no supported actual constructor role");

  const record: CheckedSourceCallRecord = { owner, use, declaration, mode, state: "invoking" };
  const calls = checkedSourceCalls.get(owner) ?? new Set<CheckedSourceCallRecord>();

  calls.add(record);
  checkedSourceCalls.set(owner, calls);

  try {
    let value: T;

    if (use.kind === "state" || use.kind === "derived") {
      const captured = captureActualReactiveCall(owner, construct);
      const receipt = readActualReactiveConstruction(owner, captured.value);

      if (
        !receipt ||
        receipt !== captured.receipt ||
        receipt.kind !== use.kind ||
        receipt.accessor !== captured.value
      )
        throw new TypeError(
          "A reactive source requires its exact new native construction from this call",
        );

      value = captured.value;
      record.value = receipt.accessor;
      record.receipt = { kind: "reactive", receipt };
    } else if (use.kind === "query") {
      value =
        mode === "passive"
          ? prepareActualResumeQuery(owner as Owner, use, construct, observationCohort)
          : recordActualQueryCall(owner as Owner, use, construct);
      const snapshot = checkedQuerySourceSnapshot(owner, value, use);

      record.value = snapshot.view;
      record.receipt = { kind: "query", view: snapshot.view };
    } else if (use.kind === "channel") {
      if ((mode === "passive") !== (channelCall !== undefined))
        throw new TypeError("A passive Channel requires its exact checked member and original key");

      value = recordActualChannelCall(owner as Owner, use, construct, channelCall);
      const receipt = checkedChannelSource(owner, value, use);

      record.value = receipt.view;
      record.receipt = { kind: "channel", receipt };
    } else if (use.kind === "feed") {
      value = recordActualFeedCall(owner as Owner, use, construct);
      const snapshot = readActualFeedPreparation(owner as Owner, value, use);

      if (
        snapshot === undefined ||
        snapshot.view !== value ||
        snapshot.checkedUse !== use ||
        snapshot.facts.owner !== owner ||
        snapshot.receipt === undefined
      )
        throw new TypeError("A Feed source requires its exact actual checked Data call");

      checkedSourceDeclaration(owner, snapshot.facts.checkedUse as CheckedResumeSourceUse);
      record.value = snapshot.view;
      record.receipt = { kind: "feed", receipt: snapshot.receipt, view: snapshot.view };
    } else {
      const previous = readRecordedAeoliaGraphConstruction(use as CheckedGraphConstructionUse);

      value = construct();
      const receipt = checkedGraphSourceReceipt(value, use);

      if (!receipt || receipt === previous)
        throw new TypeError(
          "A graph source requires the actual new graph returned by this checked call",
        );

      record.value = receipt.graph;
      record.receipt = { kind: "graph", receipt };
    }

    record.state = "returned";

    return value;
  } catch (reason) {
    record.state = "failed";
    record.failure = { reason };

    throw reason;
  }
}

/**
 * @internal Record the original checked source call through its owning first-party issuer.
 * @param owner The actual creating Owner admitted to the checked component definition.
 * @param use The same frozen use object supplied by that original component declaration.
 * @param construct The original expression, including its receiver and argument evaluation.
 * @returns The unchanged original result; an original thrown cause escapes unchanged.
 */
export function recordCheckedResumeSourceCall<T>(
  owner: Owner<RuntimeServices>,
  use: CheckedResumeSourceUse,
  construct: () => T,
): T {
  return invokeCheckedResumeSourceCall(owner, use, construct, "record");
}

/**
 * @internal Prepare a checked receiver query through its genuine passive Data issuer.
 * @param owner The actual new receiver Owner with its own admitted component use list.
 * @param use The original frozen use object retained by that declaration.
 * @param construct The original generated call, evaluated once without member acquisition.
 * @param observationCohort The actual Data cohort shared by receiver Owners in this context.
 * @returns The exact Data view or other original first-party constructor result.
 */
export function prepareCheckedResumeSourceCall<T>(
  owner: Owner<RuntimeServices>,
  use: CheckedResumeSourceUse,
  construct: () => T,
  observationCohort?: PassiveQueryObservationCohort,
  channelCall?: ExpectedPassiveChannelCall,
): T {
  return invokeCheckedResumeSourceCall(
    owner,
    use,
    construct,
    "passive",
    observationCohort,
    channelCall,
  );
}

interface CheckedSourcePopulation {
  readonly owner: Owner<RuntimeServices>;
  readonly parent: Owner<RuntimeServices> | null;
  readonly children: readonly Owner<RuntimeServices>[];
  readonly calls: readonly {
    readonly record: CheckedSourceCallRecord;
    readonly state: CheckedSourceCallRecord["state"];
  }[];
}

function checkedSourcePopulation(
  owner: Owner<RuntimeServices>,
): readonly CheckedSourcePopulation[] {
  const result: CheckedSourcePopulation[] = [];
  const pending = [owner];
  const seen = new Set<Owner<RuntimeServices>>();

  while (pending.length > 0) {
    const current = pending.pop()!;

    if (seen.has(current)) throw new TypeError("A source population has a repeated Owner lineage");

    seen.add(current);
    readOwnerCleanupDisposition(current);
    const children = current.children.slice();
    const calls = [...(checkedSourceCalls.get(current) ?? [])].map((record) => ({
      record,
      state: record.state,
    }));

    result.push({ owner: current, parent: current.parent, children, calls });
    pending.push(...children);
  }

  return result;
}

function sameCheckedSourcePopulation(
  before: readonly CheckedSourcePopulation[],
  after: readonly CheckedSourcePopulation[],
): boolean {
  if (before.length !== after.length) return false;

  for (let index = 0; index < before.length; index++) {
    const left = before[index]!;
    const right = after[index]!;

    if (
      left.owner !== right.owner ||
      left.parent !== right.parent ||
      left.children.length !== right.children.length ||
      left.calls.length !== right.calls.length
    )
      return false;

    if (left.children.some((child, childIndex) => child !== right.children[childIndex]))
      return false;

    if (
      left.calls.some(
        (call, callIndex) =>
          call.record !== right.calls[callIndex]?.record ||
          call.state !== right.calls[callIndex]?.state,
      )
    )
      return false;
  }

  return true;
}

function sameCheckedQuerySnapshot(
  before: CheckedQuerySourceSnapshot,
  after: CheckedQuerySourceSnapshot,
): boolean {
  const keys = Reflect.ownKeys(before);
  const nextKeys = Reflect.ownKeys(after);

  if (keys.length !== nextKeys.length || keys.some((key) => !nextKeys.includes(key))) return false;

  for (const key of keys) {
    if (key === "acquiredSource") {
      const left = before.acquiredSource;
      const right = after.acquiredSource;

      if (left === undefined || right === undefined) {
        if (left !== right) return false;
      } else if (
        left.store !== right.store ||
        left.binding !== right.binding ||
        left.view !== right.view
      ) {
        return false;
      }
    } else if (!Object.is(nativeReflectGet(before, key), nativeReflectGet(after, key))) {
      return false;
    }
  }

  return true;
}

function preparePreProviderFeedSourceGuard(
  scopeOwner: Owner<RuntimeServices>,
  roots: readonly {
    readonly owner: Owner<RuntimeServices>;
    readonly use: CheckedResumeSourceUse;
    readonly value: unknown;
  }[],
): (() => boolean) | undefined {
  if (roots.length === 0 || roots.some((root) => root.use.kind !== "feed")) return;

  checkedSourceExecutionForOwner(scopeOwner);
  const population = checkedSourcePopulation(scopeOwner);
  const expected: {
    readonly owner: Owner<RuntimeServices>;
    readonly use: CheckedResumeSourceUse;
    readonly value: unknown;
    readonly declaration: CheckedComponentSourceDeclaration;
    readonly record: CheckedSourceCallRecord;
    readonly receipt: Extract<CheckedSourceReceipt, { readonly kind: "feed" }>;
    readonly feed: CheckedFeedSourceIdentity;
  }[] = [];

  for (const root of roots) {
    const declaration = checkedSourceDeclaration(root.owner, root.use);
    const matches = [...(checkedSourceCalls.get(root.owner) ?? [])].filter(
      (record) =>
        record.state === "returned" &&
        record.use === root.use &&
        record.value === root.value &&
        record.declaration === declaration,
    );

    if (matches.length !== 1) return;

    const record = matches[0]!;
    const receipt = record.receipt;

    if (record.mode !== "passive" || !receipt || receipt.kind !== "feed") return;

    const actual = readActualFeedPreparation(root.owner as Owner, root.value, root.use);

    if (
      actual === undefined ||
      actual.receipt !== receipt.receipt ||
      actual.view !== root.value ||
      actual.checkedUse !== root.use ||
      actual.facts.owner !== root.owner
    )
      return;

    if (actual.attachment !== undefined) return;

    const snapshot = checkedFeedSourceSnapshot(root.owner, root.value, root.use, "passive", true);

    if (snapshot.receipt !== receipt.receipt || snapshot.view !== root.value)
      throw new TypeError("A dormant Feed source changed its original checked receipt");

    expected.push({
      owner: root.owner,
      use: root.use,
      value: root.value,
      declaration,
      record,
      receipt,
      feed: captureCheckedFeedSourceIdentity(snapshot),
    });
  }

  let setupFailure: { readonly reason: unknown } | undefined;

  try {
    for (const entry of expected) {
      const snapshot = checkedFeedSourceSnapshot(
        entry.owner,
        entry.value,
        entry.use,
        "passive",
        true,
      );

      if (
        snapshot.receipt !== entry.receipt.receipt ||
        snapshot.view !== entry.value ||
        !sameCheckedFeedSourceIdentity(entry.feed, captureCheckedFeedSourceIdentity(snapshot))
      )
        throw new TypeError("A dormant Feed source changed before its provider callout");

      snapshot.recheck();
      snapshot.baseGroup.recheck();
    }
  } catch (reason) {
    setupFailure = { reason };
  }

  let preparedPopulation: readonly CheckedSourcePopulation[] | undefined;

  try {
    preparedPopulation = checkedSourcePopulation(scopeOwner);
  } catch (reason) {
    setupFailure ??= { reason };
  }

  const setupFaultOwners = [
    ...new Set([
      ...population.map((entry) => entry.owner),
      ...(preparedPopulation?.map((entry) => entry.owner) ?? []),
      ...expected.map((entry) => entry.owner),
    ]),
  ];

  for (const owner of setupFaultOwners) {
    const fault = checkedSourcePlanFaults.get(owner);

    if (fault !== undefined) throw fault.reason;
  }

  if (setupFailure !== undefined) throw setupFailure.reason;

  if (
    preparedPopulation === undefined ||
    !sameCheckedSourcePopulation(population, preparedPopulation)
  )
    throw new TypeError("The source population changed while arming its pre-provider guard");

  for (const entry of expected) {
    checkedSourceExecutionForOwner(entry.owner);

    if (
      readActualComponentSourceUses(entry.owner) !== entry.declaration ||
      !entry.declaration.sourceUses.includes(entry.use) ||
      !checkedSourceCalls.get(entry.owner)?.has(entry.record) ||
      entry.record.state !== "returned" ||
      entry.record.value !== entry.value ||
      entry.record.receipt !== entry.receipt
    )
      throw new TypeError(
        "A Feed source changed its original Owner or call receipt while arming its guard",
      );

    const snapshot = checkedFeedSourceSnapshot(
      entry.owner,
      entry.value,
      entry.use,
      "passive",
      true,
    );

    if (
      snapshot.receipt !== entry.receipt.receipt ||
      snapshot.view !== entry.value ||
      !sameCheckedFeedSourceIdentity(entry.feed, captureCheckedFeedSourceIdentity(snapshot))
    )
      throw new TypeError("A dormant Feed source changed during its pre-provider guard setup");
  }

  let finalReadyIdentities: readonly CheckedFeedSourceIdentity[] | undefined;

  return (): boolean => {
    for (const owner of setupFaultOwners) {
      const fault = checkedSourcePlanFaults.get(owner);

      if (fault !== undefined) throw fault.reason;
    }

    let recheckFailure: { readonly reason: unknown } | undefined;

    try {
      for (const entry of expected) {
        const snapshot = checkedFeedSourceSnapshot(
          entry.owner,
          entry.value,
          entry.use,
          "passive",
          true,
        );

        if (snapshot.receipt !== entry.receipt.receipt || snapshot.view !== entry.value)
          throw new TypeError("A Feed source changed its original checked receipt before recheck");

        snapshot.recheck();
        snapshot.baseGroup.recheck();
      }
    } catch (reason) {
      recheckFailure = { reason };
    }

    let current: readonly CheckedSourcePopulation[] | undefined;
    let populationFailure: { readonly reason: unknown } | undefined;

    try {
      current = checkedSourcePopulation(scopeOwner);
    } catch (reason) {
      populationFailure = { reason };
    }

    const currentFaultOwners = [
      ...new Set([...setupFaultOwners, ...(current?.map((entry) => entry.owner) ?? [])]),
    ];

    for (const owner of currentFaultOwners) {
      const fault = checkedSourcePlanFaults.get(owner);

      if (fault !== undefined) throw fault.reason;
    }

    if (recheckFailure !== undefined || populationFailure !== undefined) return false;
    if (current === undefined || !sameCheckedSourcePopulation(population, current)) return false;

    try {
      checkedSourceExecutionForOwner(scopeOwner);
      const currentIdentities: CheckedFeedSourceIdentity[] = [];

      for (let index = 0; index < expected.length; index++) {
        const entry = expected[index]!;

        checkedSourceExecutionForOwner(entry.owner);

        if (
          readActualComponentSourceUses(entry.owner) !== entry.declaration ||
          !entry.declaration.sourceUses.includes(entry.use) ||
          !checkedSourceCalls.get(entry.owner)?.has(entry.record) ||
          entry.record.state !== "returned" ||
          entry.record.value !== entry.value ||
          entry.record.receipt !== entry.receipt
        )
          return false;

        const snapshot = checkedFeedSourceSnapshot(entry.owner, entry.value, entry.use, "passive");

        if (snapshot.receipt !== entry.receipt.receipt || snapshot.view !== entry.value)
          return false;

        const identity = captureCheckedFeedSourceIdentity(snapshot);

        if (!sameCheckedFeedSourceIdentity(entry.feed, identity, true)) return false;

        if (
          finalReadyIdentities !== undefined &&
          !sameCheckedFeedSourceIdentity(finalReadyIdentities[index]!, identity)
        )
          return false;

        currentIdentities.push(identity);
      }

      if (finalReadyIdentities === undefined)
        finalReadyIdentities = Object.freeze(currentIdentities);

      return true;
    } catch {
      return false;
    }
  };
}

/**
 * @internal Capture actual source-call and Owner custody before preparation callouts.
 * Arm dormant passive Feed-only roots after synchronous construction and before provider work.
 * Keep the same returned check through attachment and native adoption/seal; it stays false
 * until every required passive Feed has its actual attachment. Query roots retain their
 * existing post-acquisition preparation boundary.
 * @param scopeOwner The actual response or receiver Owner whose complete descendant population is guarded.
 * @param roots The actual required source roots and their original checked-use objects.
 * @returns A strict final check. Changed custody and ordinary recheck failures return false;
 * retained Native source-plan faults are thrown with their original reason.
 * @throws The original arming failure, including an undefined cause.
 */
export function prepareCheckedResumeSourceGuard(
  scopeOwner: Owner<RuntimeServices>,
  roots: readonly {
    readonly owner: Owner<RuntimeServices>;
    readonly use: CheckedResumeSourceUse;
    readonly value: unknown;
  }[],
  ordinaryFeeds?: OrdinaryFeedGuard,
): () => boolean {
  const preProvider = preparePreProviderFeedSourceGuard(scopeOwner, roots);

  if (preProvider !== undefined) return preProvider;

  return prepareReadyCheckedResumeSourceGuard(scopeOwner, roots, undefined, ordinaryFeeds);
}

declare const retainedCheckedResumeSourceProofBrand: unique symbol;

/** @internal Opaque issuer-owned source receipts; existence alone proves no Native commit or image. */
export interface RetainedCheckedResumeSourceProof {
  readonly [retainedCheckedResumeSourceProofBrand]: true;
}

/** @internal Candidate-local proof plus the complete current-population guard. */
export interface PreparedCheckedResumeSourceProof {
  readonly proof: RetainedCheckedResumeSourceProof;
  readonly recheck: () => boolean;
}

interface RetainedCheckedResumeSourceRoot {
  readonly owner: Owner<RuntimeServices>;
  readonly use: CheckedResumeSourceUse;
  readonly declaration: CheckedComponentSourceDeclaration;
  readonly value: unknown;
  readonly record: CheckedSourceCallRecord;
  readonly receipt: Extract<CheckedSourceReceipt, { readonly kind: "reactive" }>;
  readonly mode: CheckedSourceCallRecord["mode"];
  readonly execution: ReturnType<typeof checkedSourceExecutionForOwner>;
  readonly lineage: readonly Owner<RuntimeServices>[];
}

interface RetainedCheckedResumeSourceProofState {
  readonly scopeOwner: Owner<RuntimeServices>;
  readonly context: Owner<RuntimeServices>["context"];
  readonly scopeExecution: ReturnType<typeof checkedSourceExecutionForOwner>;
  readonly scopeLineage: readonly Owner<RuntimeServices>[];
  readonly roots: readonly RetainedCheckedResumeSourceRoot[];
}

const retainedCheckedResumeSourceProofs = new WeakMap<
  RetainedCheckedResumeSourceProof,
  RetainedCheckedResumeSourceProofState
>();

function checkedOwnerLineage(owner: Owner<RuntimeServices>): readonly Owner<RuntimeServices>[] {
  const reversed: Owner<RuntimeServices>[] = [];
  const seen = new Set<Owner<RuntimeServices>>();

  for (let current: Owner<RuntimeServices> | null = owner; current; current = current.parent) {
    if (seen.has(current)) throw new TypeError("A checked source Owner lineage is cyclic");
    seen.add(current);
    reversed.push(current);
  }

  return Object.freeze(reversed.reverse());
}

function checkedOwnerLineageMatches(
  expected: readonly Owner<RuntimeServices>[],
  owner: Owner<RuntimeServices>,
): boolean {
  const current = checkedOwnerLineage(owner);

  return (
    current.length === expected.length && expected.every((entry, index) => entry === current[index])
  );
}

function checkedOwnerLineageStartsWith(
  lineage: readonly Owner<RuntimeServices>[],
  prefix: readonly Owner<RuntimeServices>[],
): boolean {
  return (
    lineage.length >= prefix.length && prefix.every((entry, index) => entry === lineage[index])
  );
}

type RequestSourceBinding = Extract<ServerSourceOwnerBinding, { kind: "request" }>;

interface EmptyResponseCapture {
  readonly plan: ReturnType<typeof prepareRequiredTransferCapture>;
  readonly recheck: () => boolean;
}

function prepareEmptyResponseCapture(
  owner: Owner<RuntimeServices>,
  binding: RequestSourceBinding,
): EmptyResponseCapture | undefined {
  if (readServerSourceOwnerBinding(owner) !== binding)
    throw new TypeError("A complete response requires its issued request binding");

  const execution = boundServerExecutions.get(binding.execution);

  if (!execution || execution.executionKind !== "request")
    throw new TypeError("A complete response requires its original execution");

  if (checkedSourcePopulation(owner).some((entry) => entry.calls.length)) return;

  const check = () => {
    execution.parent.assertEmptyResponseCapture(owner, binding);
  };
  const recheck = prepareReadyCheckedResumeSourceGuard(owner, [], check);

  if (execution.emptyResponseStarted)
    throw new TypeError("A request can prepare its empty response only once");

  execution.emptyResponseStarted = true;

  // Never run a supplied encoder or provider after close, even on an unexpected SDK call.
  const refuseValue = (): never => {
    throw new TypeError("A source-free response cannot transfer a value");
  };
  const plan = retainSourcePlan(owner, execution, () =>
    prepareRequiredTransferCapture({
      graphs: [],
      roots: [],
      positioned: [],
      streamBindings: [],
      codec: {
        encodeValue: refuseValue,
        encodeFailure: refuseValue,
        decodeValue: refuseValue,
        decodeFailure: refuseValue,
      },
    }),
  );

  return { plan, recheck };
}

type ProofRoots = readonly {
  readonly owner: Owner<RuntimeServices>;
  readonly use: CheckedResumeSourceUse;
  readonly value: unknown;
}[];

/** @internal Only the complete request path may prepare a fixed source-free capture. */
export function prepareCheckedResumeSourceProof(
  scopeOwner: Owner<RuntimeServices>,
  roots: readonly [],
  request: RequestSourceBinding,
): EmptyResponseCapture | undefined;
/**
 * @internal Snapshot exact reactive issuer receipts alongside the ordinary full-population guard.
 * The returned proof is only source/Owner/execution provenance. Host code must keep it candidate
 * local and associate it with the exact validated image; only actual Native commit may publish it.
 */
export function prepareCheckedResumeSourceProof(
  scopeOwner: Owner<RuntimeServices>,
  roots: ProofRoots,
): PreparedCheckedResumeSourceProof;
export function prepareCheckedResumeSourceProof(
  scopeOwner: Owner<RuntimeServices>,
  roots: ProofRoots,
  request?: RequestSourceBinding,
): PreparedCheckedResumeSourceProof | EmptyResponseCapture | undefined {
  if (request !== undefined) {
    if (roots.length) throw new TypeError("A source-free response cannot admit checked roots");

    return prepareEmptyResponseCapture(scopeOwner, request);
  }

  for (const root of roots)
    if (
      root.owner.context !== scopeOwner.context ||
      (root.use.kind !== "state" && root.use.kind !== "derived")
    )
      throw new TypeError(
        "A retained proof requires an actual reactive source in the same Runtime",
      );

  const recheck = prepareCheckedResumeSourceGuard(scopeOwner, roots);
  const scopeLineage = checkedOwnerLineage(scopeOwner);
  const scopeExecution = checkedSourceExecutionForOwner(scopeOwner);
  const expected = roots.map((root): RetainedCheckedResumeSourceRoot => {
    const declaration = checkedSourceDeclaration(root.owner, root.use);
    const matches = [...(checkedSourceCalls.get(root.owner) ?? [])].filter(
      (record) =>
        record.state === "returned" &&
        record.use === root.use &&
        record.value === root.value &&
        record.declaration === declaration,
    );

    if (matches.length !== 1)
      throw new TypeError("A retained source has no unique actual admitted call receipt");

    const record = matches[0]!;
    const receipt = record.receipt;

    if (
      !receipt ||
      receipt.kind !== "reactive" ||
      receipt.receipt.kind !== root.use.kind ||
      readActualReactiveConstruction(root.owner, root.value) !== receipt.receipt
    )
      throw new TypeError("A retained source has no exact reactive construction receipt");

    const lineage = checkedOwnerLineage(root.owner);

    if (!checkedOwnerLineageStartsWith(lineage, scopeLineage))
      throw new TypeError("A retained source Owner is outside its checked scope");

    return Object.freeze({
      owner: root.owner,
      use: root.use,
      declaration,
      value: root.value,
      record,
      receipt,
      mode: record.mode,
      execution: checkedSourceExecutionForOwner(root.owner),
      lineage,
    });
  });
  const proof = Object.freeze({}) as RetainedCheckedResumeSourceProof;

  retainedCheckedResumeSourceProofs.set(
    proof,
    Object.freeze({
      scopeOwner,
      context: scopeOwner.context,
      scopeExecution,
      scopeLineage,
      roots: Object.freeze(expected),
    }),
  );

  return Object.freeze({ proof, recheck });
}

/**
 * @internal Recheck retained source provenance without treating an old population snapshot as current.
 * Descendant growth is allowed; every original source Owner, use, declaration, receipt, execution,
 * and full ancestry chain must still be the same live objects in the current candidate.
 */
export function recheckRetainedCheckedResumeSourceProof(
  proof: RetainedCheckedResumeSourceProof,
  scopeOwner: Owner<RuntimeServices>,
  owners: ReadonlyMap<string, Owner<RuntimeServices>>,
): boolean {
  const retained = retainedCheckedResumeSourceProofs.get(proof);

  if (!retained || retained.scopeOwner !== scopeOwner) return false;

  const faultOwners = new Set<Owner<RuntimeServices>>(retained.scopeLineage);

  for (const root of retained.roots) for (const owner of root.lineage) faultOwners.add(owner);

  for (const owner of faultOwners) {
    const fault = checkedSourcePlanFaults.get(owner);

    if (fault !== undefined) throw fault.reason;
  }

  try {
    if (
      scopeOwner.context !== retained.context ||
      !checkedOwnerLineageMatches(retained.scopeLineage, scopeOwner) ||
      checkedSourceExecutionForOwner(scopeOwner) !== retained.scopeExecution ||
      owners.get(scopeOwner.identity) !== scopeOwner
    )
      return false;

    for (const root of retained.roots) {
      if (
        root.owner.context !== retained.context ||
        owners.get(root.owner.identity) !== root.owner ||
        !checkedOwnerLineageMatches(root.lineage, root.owner) ||
        !checkedOwnerLineageStartsWith(root.lineage, retained.scopeLineage) ||
        checkedSourceExecutionForOwner(root.owner) !== root.execution ||
        checkedSourceDeclaration(root.owner, root.use) !== root.declaration ||
        !root.declaration.sourceUses.includes(root.use) ||
        !checkedSourceCalls.get(root.owner)?.has(root.record) ||
        root.record.owner !== root.owner ||
        root.record.use !== root.use ||
        root.record.declaration !== root.declaration ||
        root.record.mode !== root.mode ||
        root.record.state !== "returned" ||
        root.record.value !== root.value ||
        root.record.receipt !== root.receipt ||
        root.receipt.kind !== "reactive" ||
        root.receipt.receipt.kind !== root.use.kind ||
        readActualReactiveConstruction(root.owner, root.value) !== root.receipt.receipt
      )
        return false;
    }

    return true;
  } catch {
    return false;
  }
}

function prepareReadyCheckedResumeSourceGuard(
  scopeOwner: Owner<RuntimeServices>,
  roots: readonly {
    readonly owner: Owner<RuntimeServices>;
    readonly use: CheckedResumeSourceUse;
    readonly value: unknown;
  }[],
  checkScope: (owner: Owner<RuntimeServices>) => void = checkedSourceExecutionForOwner,
  ordinaryFeeds?: OrdinaryFeedGuard,
): () => boolean {
  const modeFor = (mode: "record" | "passive", view: object) =>
    mode === "record" && ordinaryFeeds?.preparations.has(view) && !ordinaryFeeds.stages.has(view)
      ? "preparing"
      : mode;
  const sameFeed = (
    before: CheckedFeedSourceIdentity,
    snapshot: CheckedFeedSourceSnapshot,
    mode: "record" | "passive",
  ): boolean => {
    const after = captureCheckedFeedSourceIdentity(snapshot);
    const staged = mode === "record" ? ordinaryFeeds?.stages.get(snapshot.view) : undefined;

    if (!staged) return sameCheckedFeedSourceIdentity(before, after);

    const { source, stage, feed, stageFeed } = staged;

    if (
      ordinaryFeeds?.preparations.get(snapshot.view)?.feed !== feed ||
      source.owner !== before.facts.owner ||
      source.use !== before.checkedUse ||
      source.actual !== before.view ||
      feed.checkedUse !== source.use ||
      feed.view !== source.actual ||
      feed.receipt !== before.receipt ||
      feed.facts.owner !== source.owner ||
      stage.owner !== source.owner ||
      stageFeed.facts.owner !== source.owner ||
      stage.checkedUse !== stageFeed.checkedUse ||
      stage.receipt !== stageFeed.receipt ||
      stage.snapshot.stageIdentity !== snapshot.baseGroup.stageIdentity ||
      stage.snapshot.identity !== stageFeed.baseGroup.identity ||
      stage.snapshot.identity !== feed.baseGroup.identity ||
      stage.snapshot.identity !== before.baseGroup.identity ||
      snapshot.baseGroup.stageState !== "staged" ||
      before.attachment !== undefined ||
      after.attachment !== undefined ||
      before.baseGroup.backingSource !== undefined ||
      before.baseGroup.projections.some((p) => p.backingProjection !== undefined) ||
      stage.source !== stage.snapshot.backingSource ||
      stage.source !== after.baseGroup.backingSource ||
      stage.projections.length !== after.baseGroup.projections.length ||
      after.baseGroup.projections.some((p, i) => p.backingProjection !== stage.projections[i])
    )
      return false;

    stage.recheck();
    return sameCheckedFeedSourceIdentity(
      {
        ...before,
        baseGroup: {
          ...before.baseGroup,
          backingSource: stage.source,
          projections: before.baseGroup.projections.map((projection, i) => ({
            ...projection,
            backingProjection: stage.projections[i],
          })),
        },
      },
      after,
    );
  };

  checkScope(scopeOwner);
  const population = checkedSourcePopulation(scopeOwner);
  const expected = roots.map((root) => {
    const declaration = checkedSourceDeclaration(root.owner, root.use);
    const matches = [...(checkedSourceCalls.get(root.owner) ?? [])].filter(
      (record) =>
        record.state === "returned" &&
        record.use === root.use &&
        record.value === root.value &&
        record.declaration === declaration,
    );

    if (matches.length !== 1)
      throw new TypeError("A required source has no unique actual admitted call receipt");

    const record = matches[0]!;
    const receipt = record.receipt;

    if (!receipt) throw new TypeError("A required source has no retained original construction");

    const query =
      receipt.kind === "query"
        ? checkedQuerySourceSnapshot(root.owner, root.value, root.use)
        : undefined;
    let channelSession: ReturnType<ActualChannelPreparation["session"]>;

    if (receipt.kind === "channel") {
      const actual = checkedChannelSource(root.owner, root.value, root.use);

      if (actual !== receipt.receipt)
        throw new TypeError("A checked Channel changed its actual Data call");

      channelSession = actual.session();
    }

    let feedSnapshot: CheckedFeedSourceSnapshot | undefined;

    if (receipt.kind === "feed") {
      const snapshot = readActualFeedPreparation(root.owner as Owner, root.value, root.use);

      if (
        snapshot === undefined ||
        snapshot.receipt !== receipt.receipt ||
        snapshot.view !== receipt.view
      )
        throw new TypeError(
          "A Feed source changed its original checked receipt before preparation",
        );

      snapshot.recheck();
      snapshot.baseGroup.recheck();
      feedSnapshot = checkedFeedSourceSnapshot(
        root.owner,
        root.value,
        root.use,
        modeFor(record.mode, snapshot.view),
      );

      if (feedSnapshot.receipt !== receipt.receipt || feedSnapshot.view !== receipt.view)
        throw new TypeError(
          "A Feed source changed its original checked receipt before the final guard",
        );
    }

    const feed =
      feedSnapshot === undefined ? undefined : captureCheckedFeedSourceIdentity(feedSnapshot);

    return {
      owner: root.owner,
      use: root.use,
      value: root.value,
      declaration,
      record,
      receipt,
      query,
      channelSession,
      feed,
    };
  });

  const preparedPopulation = checkedSourcePopulation(scopeOwner);
  const faultOwners = [
    ...new Set([
      ...population.map((entry) => entry.owner),
      ...preparedPopulation.map((entry) => entry.owner),
      ...expected.map((entry) => entry.owner),
    ]),
  ];

  return (): boolean => {
    for (const owner of faultOwners) {
      const fault = checkedSourcePlanFaults.get(owner);

      if (fault !== undefined) throw fault.reason;
    }

    let recheckFailed = false;

    try {
      for (const entry of expected) entry.query?.recheckSourceAliases();

      for (const entry of expected) {
        if (entry.receipt.kind !== "feed") continue;

        const snapshot = checkedFeedSourceSnapshot(
          entry.owner,
          entry.value,
          entry.use,
          modeFor(entry.record.mode, entry.receipt.view),
        );

        if (snapshot.receipt !== entry.receipt.receipt || snapshot.view !== entry.value)
          throw new TypeError("A Feed source changed its original checked receipt before recheck");

        snapshot.recheck();
        snapshot.baseGroup.recheck();
      }
    } catch {
      recheckFailed = true;
    }

    let current: readonly CheckedSourcePopulation[] | undefined;

    try {
      current = checkedSourcePopulation(scopeOwner);
    } catch {
      current = undefined;
    }

    const currentFaultOwners = [
      ...new Set([...faultOwners, ...(current?.map((entry) => entry.owner) ?? [])]),
    ];

    for (const owner of currentFaultOwners) {
      const fault = checkedSourcePlanFaults.get(owner);

      if (fault !== undefined) throw fault.reason;
    }

    if (recheckFailed || current === undefined) return false;

    try {
      checkScope(scopeOwner);

      if (current.length !== population.length) return false;

      for (let index = 0; index < population.length; index++) {
        const before = population[index]!;
        const after = current[index]!;

        if (
          before.owner !== after.owner ||
          before.parent !== after.parent ||
          before.children.length !== after.children.length ||
          before.calls.length !== after.calls.length
        )
          return false;

        if (before.children.some((child, childIndex) => child !== after.children[childIndex]))
          return false;

        if (
          before.calls.some(
            (call, callIndex) =>
              call.record !== after.calls[callIndex]?.record ||
              call.state !== after.calls[callIndex]?.state,
          )
        )
          return false;
      }

      for (const entry of expected) {
        checkedSourceExecutionForOwner(entry.owner);

        if (
          readActualComponentSourceUses(entry.owner) !== entry.declaration ||
          !entry.declaration.sourceUses.includes(entry.use)
        )
          return false;

        if (
          !checkedSourceCalls.get(entry.owner)?.has(entry.record) ||
          entry.record.state !== "returned" ||
          entry.record.value !== entry.value ||
          entry.record.receipt !== entry.receipt
        )
          return false;

        if (entry.receipt.kind === "reactive") {
          if (readActualReactiveConstruction(entry.owner, entry.value) !== entry.receipt.receipt)
            return false;
        } else if (entry.receipt.kind === "graph") {
          if (checkedGraphSourceReceipt(entry.value, entry.use) !== entry.receipt.receipt)
            return false;
        } else if (entry.receipt.kind === "channel") {
          const channel = checkedChannelSource(entry.owner, entry.value, entry.use);

          if (channel !== entry.receipt.receipt || channel.session() !== entry.channelSession)
            return false;
        } else if (entry.receipt.kind === "feed") {
          const snapshot = checkedFeedSourceSnapshot(
            entry.owner,
            entry.value,
            entry.use,
            modeFor(entry.record.mode, entry.receipt.view),
          );

          if (
            !entry.feed ||
            snapshot.receipt !== entry.receipt.receipt ||
            snapshot.view !== entry.value ||
            !sameFeed(entry.feed, snapshot, entry.record.mode)
          )
            return false;
        } else {
          const snapshot = checkedQuerySourceSnapshot(entry.owner, entry.value, entry.use, false);

          if (!entry.query || !sameCheckedQuerySnapshot(entry.query, snapshot)) return false;
        }
      }

      return true;
    } catch {
      return false;
    }
  };
}
