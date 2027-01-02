import {
  createClient,
  readActualReactiveConstruction,
  readActualReactiveConstructionLedger,
  type Accessor,
  type ActualReactiveConstruction,
} from "../client.ts";
import {
  Signal,
  capturePositionedStore,
  captureReactiveConstruction,
  isPositionedStoreCheckpointCurrent,
  prepareRequiredTransferCapture,
  preparePassiveTransferClaim,
  prepareRequiredTransferAdoption,
  type Graph,
  type RequiredTransferCodec,
  type TransferPublication,
} from "aeolia";
import type { MountOptions, Rendered } from "./dom.ts";
import {
  readMetadataRegistrationOrder,
  readMetadataSourceCall,
  resolveMetadataForOwners,
  type MetadataSourceCall,
} from "./metadata.ts";
import {
  instantiateComponent,
  dynamic,
  isDynamic,
  prepareComponent,
  restoreMappedProps,
  snapshotMappedProps,
  snapshotComponentInputs,
  readMappedInputTransferSource,
  type RouteMappedInputsRecordV1,
  type RouteMappedInputsRestoreContext,
  type CallerProps,
  type Component,
  type PreparedComponent,
  type ComponentInstance,
  type StructuralSiteBinding,
  readStructuralSiteBinding,
  readStructuralNativeItem,
  readStructuralComponentInputs,
  readServerComponentResult,
} from "./components.ts";
import {
  Owner,
  registerOwnerDisposalPromiseAlias,
  RenderFault,
  type RuntimeContext,
  type RuntimeServices,
} from "./owner.ts";
import { Scheduler } from "./scheduler.ts";
import {
  planTableLayout,
  type NativeLayoutPart,
  type NativeTableContext,
  type NativeTableElementClassification,
} from "./native-layout.ts";
import {
  acquirePhysicalServerLifetime,
  recordPhysicalOwnerCleanupFailure,
  type PhysicalNativeExecutionLifetime,
  type PhysicalNativeRequestLifetime,
} from "./retirement.ts";
import {
  assertServerProgressiveBoundaryEvent,
  assertServerProgressiveShell,
  createServerProgressiveController,
  type ServerProgressiveBoundaryDescriptor,
  type ServerProgressiveBoundaryHost,
  type ServerProgressiveBoundaryEvent,
  type ServerProgressiveController,
  type ServerProgressiveErrorBoundaryState,
  type ServerProgressiveEvent,
  type ServerProgressiveShell,
  serverProgressiveControllerFor,
} from "./progressive-server.ts";
import {
  issueProgressiveSource,
  type ResolvedProgressivePolicyV1,
  type ProgressiveSourceV1,
  type PreparedProgressiveCapturePublicationV1,
} from "./progressive-source.ts";
import {
  encodeServerResumeGraph,
  createResumeGraphEncoderSessionWithRecipes,
  materializePreparedResumeOperand,
  type AsyncBoundaryHostRecordV1,
  type ResumeGraph,
  type ResumeValue,
} from "./resume.ts";
import {
  attachElementBinding,
  bindingResumeOrigin,
  createBinding,
  type Binding,
} from "./binding.ts";
import {
  bindPhysicalExecutionApiScope,
  bindPhysicalRequestApiScope,
  readActualGraphConstruction,
  resolveProjectorFreeImportedChannelMember,
  resolveProjectorFreeImportedApiMember,
  resolveProjectorFreeImportedMutationMember,
  resolveProjectorFreeImportedPositionedFeedMember,
  type ProjectorFreeImportedApiMember,
  type RequestApiScope,
} from "../data/api.ts";
import {
  bootstrapDataBindingRoot,
  currentDataBindingEnvironment,
  registerDataBindingRoot,
  type DataBindingBootstrap,
  type DataApplication,
  type DataBindingEnvironment,
  type DataSecurity,
} from "../data/environment.ts";
import {
  assertServerExecutionContext,
  assertServerExecutionOwner,
  assertStaticRenderExecutionContext,
  assertServerRequestExecutionContext,
  assertServerRequestExecutionOwner,
  bindServerExecutionDataIdentity,
  bindServerExecutionOwner,
  bindServerRequestDataIdentity,
  bindServerRequestExecutionOwner,
  readServerSourceOwnerBinding,
} from "./server-policy.ts";
import {
  readClosedClosureBindingsV1,
  sameClosedClosureBindings,
  type ClosedClosureBindingsV1,
} from "./closure-evidence.ts";
import { projectServerError } from "./server-error.ts";
import {
  installRootProjectPolicy,
  projectPolicyFor,
  type CompiledProjectPolicy,
} from "./project-policy.ts";
import {
  createRouteResumeGraphEncoderSession,
  preflightRouteResumeCarrier,
  preflightStaticRouteResumeCapture,
  type FilesystemResumeComposition,
  type FilesystemResumeCompositionInput,
  type StaticRouteResumeBindingV1,
  type StaticRouteResumeCaptureV1,
  type StaticRouteResumeIdentityV1,
  type RouteResumeCarrierV3,
  type RouteResumeGraphRootV1,
  type RouteResumeGraphEncoderSession,
  type RouteResumeObjectV1,
} from "./route-resume.ts";
import type { ResumeGraphDeltaV1 } from "./resume.ts";

const nativeHostGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const nativeHostReflectApply = Reflect.apply;
const NativeHostPromise = Promise;
const nativeHostPromiseThen = NativeHostPromise.prototype.then;

function rejectedNativeHostPromise<Value>(reason: unknown): Promise<Value> {
  return new NativeHostPromise<Value>((_resolve, reject) => reject(reason));
}
import {
  readActualFeedPreparation,
  readActualChannelPreparation,
  type ExpectedPassiveChannelCall,
  type ActualChannelPreparation,
  type ActualFeedPreparation,
  type ActualPositionedFeedStage,
} from "../data/contract.ts";
import {
  readActualQueryPreparation,
  readActualQueryPreparationInContext,
  readActualQueryPreparationForSource,
  readActualQueryGraphForSource,
  prepareAdoptedQueryOutcome,
  prepareQueryResumeSource,
  prepareResumeQueryAccessor,
  prepareTransferredQueryAwaiters,
  type ActualQueryPreparationSnapshot,
  type PreparedQueryResumeSource,
} from "../data/query.ts";
import { isQueryResultSource } from "../data/query-result.ts";
import { nativeQueryFacet, prepareQueryResultPolicy } from "./query-transfer.ts";
import { readRawQueryWatchParticipations } from "../data/query-binding.ts";
import {
  bindRawWatchNotificationDelivery,
  composePassiveQueryObservationPublication,
  discardPassiveQueryObservationCohort,
  type PassiveQueryObservationCohort,
} from "../data/observation.ts";
import {
  recordCheckedResumeSourceCall,
  prepareCheckedResumeSourceCall,
  prepareCheckedResumeSourceGuard,
  prepareCheckedRouteOrder,
  prepareCheckedResumeSourceProof,
  recheckRetainedCheckedResumeSourceProof,
  runCheckedSourcePlanPreparation,
  type CheckedResumeSourceUse,
} from "./native-owner.ts";
import type { ProgressiveRouteMappedInputsAllocationV1 } from "./progressive-protocol.ts";

export { registerProjectPolicy } from "./project-policy.ts";

/** Native server output consumed by the host's HTML serializer. */
export type ServerNode =
  | {
      readonly type: "element";
      readonly key?: string;
      readonly tag: string;
      readonly namespace?: string;
      readonly attributes: Readonly<Record<string, unknown>>;
      readonly children: readonly Rendered[];
    }
  | { readonly type: "text"; readonly key?: string; readonly value: string }
  | { readonly type: "child"; readonly key?: string; readonly children: readonly Rendered[] };

/** A compiler-recorded ordinary capture or owner-bound state slot. */
export interface ResumeCapture {
  readonly id: string;
  readonly kind: "value" | "state" | "props";
  readonly value: unknown;
  /** @internal The checked occurrence of an unused Mutation controller. */
  readonly dormantMutation?: {
    readonly ownerId: string;
    readonly componentId: string;
    readonly useId: string;
  };
  /** Runtime-recorded binding identity, separate from the ordinary data codec. */
  readonly binding?: true;
  /** Only compiler-recorded props mappings use accessor reconstruction. */
  readonly mappedProps?: true;
  /** @internal Compiler binding name for a bridge-normalized capture. */
  readonly bindingId?: string;
  /** @internal Native slot joined to a source-backed lexical capture. */
  readonly sourceSlot?: string;
  /** @internal Checked source-use identity for a source-backed capture. */
  readonly sourceUseId?: string;
  readonly sourceComponentId?: string;
  /** @internal Compiler marker for an actual source-backed capture value. */
  readonly sourceUseAlias?: "awaited" | "base-feed" | "projected-feed" | "channel";
  /** @internal Actual source Owner for a validated source alias. */
  readonly sourceOwnerId?: string;
  /** @internal Actual consumer Owner for a validated source alias. */
  readonly sourceConsumerOwnerId?: string;
  /** @internal Original Data-issued await alias identity. */
  readonly sourceAliasId?: number;
  readonly sourceKind?: "state" | "derived" | "feed" | "channel";
  readonly sourceProjection?: "accessor" | "native";
  /** @internal Same-activation bridge identity carried by the response graph. */
  readonly bridgeToken?: object;
  readonly bridgeMutable?: boolean;
  /** @internal Actual pre-snapshot lexical identity; omitted from serialized captures. */
  readonly bridge?: ResumeBindingBridge;
}

/** One generated effect registration and the data used by its continuation. */
export interface ResumeEffectRecord {
  /** Component occurrence whose lexical environment registered this effect. */
  readonly owner: string;
  readonly id: string;
  readonly captures: readonly ResumeCapture[];
}

/** One actual component occurrence within a completed server response. */
export interface StructuralRegionSegmentRecord {
  /** Position among siblings under parentKey. */
  readonly ordinal: number;
  /** Position in the complete logical region output. */
  readonly order: number;
  /** Nesting depth beneath the actual keyed region output. */
  readonly depth: number;
  /** Existing response-scoped address of an actually issued keyed child segment. */
  readonly key: string;
  /** Nearest existing keyed native ancestor address, or null only for the registered root/staging target. */
  readonly parentKey: string | null;
  /** Actual-child traversal from parentKey to the physical parent, including template.content edges. */
  readonly parentPath?: readonly (number | "content")[];
  /** Actual item Owner that issued this segment, or the region Owner for an empty insertion. */
  readonly ownerId: string;
  /** The actual range identity grouping this segment with its contiguous siblings. */
  readonly logicalKey: string;
  /** Canonical key of the actual region item; null only for an empty insertion range. */
  readonly itemKeyId: string | null;
  readonly kind: "item" | "range" | "empty";
}

/** One actual item in a server-captured native structural region. */
export interface StructuralItemResumeRecord {
  readonly keyId: string;
  readonly ownerId: string;
  readonly kind: "native" | "component";
  readonly slot: string;
  readonly factorySlot?: string;
  readonly componentId?: string;
  /** Actual mapped-props transfer produced from this instance's registered slots. */
  readonly inputs: unknown;
  /** Genuine emitted output reference; resume.ts encodes it through ServerRenderReference. */
  readonly output: Rendered;
}

/** Response graph record for one compiler-bound list or conditional site. */
export interface StructuralRegionResumeRecord {
  readonly sourceOwnerId: string;
  /** Actual Owner chain from the response root through parentOwnerId. */
  readonly ancestry: readonly string[];
  readonly parentOwnerId: string;
  readonly ownerId: string;
  readonly slot: string;
  readonly continuationId: string;
  readonly occurrence: string;
  readonly kind: "list" | "conditional";
  /** Genuine outer region envelope, encoded through its server render reference. */
  readonly output: Rendered;
  readonly items: readonly StructuralItemResumeRecord[];
  /** Actual Host-issued segment ranges in physical and logical order. */
  readonly segments: readonly StructuralRegionSegmentRecord[];
  readonly revision: number;
}

/** One Host-issued native range with its exact physical segments. */
export interface NativeLayoutRangeResumeRecord {
  readonly ownerId: string;
  readonly parentOwnerId: string | null;
  readonly ancestry: readonly string[];
  readonly key: string;
  readonly segments: readonly NativeRangeSegmentReference[];
}

/** Same-arena source-bound records for a frame already admitted earlier in the response. */
export interface StructuralSourceAddendum {
  readonly sourceOwnerId: string;
  readonly componentId: string;
  readonly continuationId: string;
  readonly structuralRegions: readonly StructuralRegionResumeRecord[];
  readonly nativeRanges: readonly NativeLayoutRangeResumeRecord[];
}

/** Actual component occurrence within one completed server response. */
export interface ComponentResumeRecord {
  readonly owner: string;
  readonly parent: string | null;
  readonly ancestry: readonly string[];
  readonly componentId: string;
  readonly continuationId: string;
  readonly captures: readonly ResumeCapture[];
  readonly effects: readonly ResumeEffectRecord[];
  readonly structuralRegions?: readonly StructuralRegionResumeRecord[];
  readonly nativeRanges?: readonly NativeLayoutRangeResumeRecord[];
}

/** Generated component and effect continuations; these never invoke an authored body. */
export interface ComponentResumeDescriptor {
  readonly componentId: string;
  /** Actual compiled declaration, joined to this descriptor before direct root policy setup. */
  readonly definition?: Function;
  /** Exact local checked-use objects shared by the generated calls and root closures. */
  readonly sourceUses?: readonly ResumeSourceUse[];

  /** Construct genuine receiver sources before any continuation reads or activation. */
  prepare?(
    owner: Owner,
    record: ComponentResumeRecord,
    observationCohort?: PassiveQueryObservationCohort,
  ): void;

  /** Install the actual checked structural control without evaluating a continuation. */
  prepareStructure?(
    owner: Owner,
    record: ComponentResumeRecord,
    parentOwner: Owner,
    slot: string,
    readNativeScope?: () => Readonly<Record<string, Accessor<unknown>>>,
  ): boolean;

  /** Bind one admitted structural site to this exact captured source frame. */
  readonly prepareStructuralSite?: (
    sourceOwner: Owner,
    record: ComponentResumeRecord,
    actualParent: Owner,
    occurrence: string,
    kind: "list" | "conditional",
    nativeScope: Readonly<Record<string, Accessor<unknown>>>,
  ) => StructuralSiteBinding | undefined;

  resume(owner: Owner, record: ComponentResumeRecord): Rendered;
}

/** A completed, response-scoped capture graph; the HTTP host owns transport framing. */
export interface ServerResumeRecord {
  readonly version: 1;
  readonly identity: string;
  readonly graph: ResumeGraph;
}

/** @internal Pending complete-route capture in the actual response arena. */
export interface FilesystemResumeCapture {
  /** Preflighted carrier encoded in this pending capture's response arena. */
  readonly carrier: RouteResumeCarrierV3 | StaticRouteResumeCaptureV1;
  /** Original native registration cleanup, when present; not request or provider retirement. */
  readonly retired?: Promise<void>;
  /** Original phases; Hosting must finish byte and queue checks before native seal. */
  preparePublication(): PreparedProgressiveCapturePublicationV1;
  /** Publish synchronously for compatibility, without admitting Hosting bytes. */
  commit(): void;
  /** Attempt pending native and graph cleanup once; published captures are unaffected. */
  discard(): void;
}

/** @internal Pending closure of the actual progressive response graph. */
export interface FilesystemProgressiveCompletionCapture {
  /** Existing arena count to encode and bound before publishing completion. */
  readonly objectCount: number;
  /** Recheck and publish the actual graph candidate without inventing native work. */
  preparePublication(): PreparedProgressiveCapturePublicationV1;
  /** Close the capture synchronously for compatibility. */
  commit(): void;
  /** Discard this pending completion while retaining earlier published frames. */
  discard(): void;
}

/** @internal One actual route-specific graph delta and metadata-only mapping allocation frame. */
export interface FilesystemProgressiveCaptureFrame {
  readonly graphDelta?: ResumeGraphDeltaV1<RouteResumeObjectV1>;
  /** Original cleanup join for this capture registration set, not graph retirement. */
  readonly retired?: Promise<void>;
  readonly inputAllocations?: readonly ProgressiveRouteMappedInputsAllocationV1[];
  readonly boundaryHosts?: readonly ServerProgressiveBoundaryHost[];
  readonly asyncBoundaries?: readonly AsyncBoundaryHostRecordV1[];
  readonly errorBoundaries?: readonly ServerProgressiveErrorBoundaryState[];
  readonly errorView?: {
    readonly declaredBoundaries: readonly ServerProgressiveBoundaryDescriptor[];
    readonly graphDelta: ResumeGraphDeltaV1<RouteResumeObjectV1>;
    readonly inputAllocations: readonly ProgressiveRouteMappedInputsAllocationV1[];
    readonly boundaryHosts: readonly ServerProgressiveBoundaryHost[];
    readonly asyncBoundaries: readonly AsyncBoundaryHostRecordV1[];
    readonly errorBoundaries: readonly ServerProgressiveErrorBoundaryState[];
  };
  preparePublication(): PreparedProgressiveCapturePublicationV1;
  commit(): void;
  discard(): void;
}

/** @internal The shell candidate carries the exact pair used to admit its composition. */
export interface FilesystemProgressiveShellCaptureFrame extends FilesystemProgressiveCaptureFrame {
  readonly closureBindings: ClosedClosureBindingsV1;
}

/** @internal Persistent capture over one genuine filesystem composition. */
export interface FilesystemProgressiveCapture {
  readonly closureBindings: ClosedClosureBindingsV1;
  captureShell(shell: ServerProgressiveShell): FilesystemProgressiveShellCaptureFrame;
  captureBoundary(event: ServerProgressiveBoundaryEvent): FilesystemProgressiveCaptureFrame;
  /** Prepare the final graph count and publication before Hosting admits completion bytes. */
  prepareCompletion(): FilesystemProgressiveCompletionCapture;
  seal(): number;
}

/** @internal Exact source readiness retained before ordinary metadata projection. */
export interface PreparedOrdinaryResumeSources {
  recheck(): void;
  discard(): void;
}

/** @internal Pending same-arena ordinary capture; Hosting commits after byte preflight. */
export interface PreparedOrdinaryResumeCapture {
  readonly snapshot: ServerResumeRecord;
  /** Exact retirement Promise issued by the Native plan, when one exists. */
  readonly retired?: Promise<void>;
  recheck(): void;
  commit(): void;
  discard(): void;
}

/** Request-owned server lifetime and DOM-independent native output production. */
export interface ServerRenderSession {
  readonly owner: Owner;
  readonly identity: string;
  /** Actual source for a resolved progressive response, issued before bootstrap callouts. */
  readonly progressive?: ServerProgressiveSession;

  /** Install one shared server-session API scope before any render work starts. */
  setApiScope(scope: RequestApiScope): void;

  /** Encode every occurrence in one graph, preserving cross-component identity. */
  capture(): Promise<ServerResumeRecord>;

  /** Synchronous compatibility capture that preserves the prior behavior. */
  captureSync(): ServerResumeRecord;

  /** Join actual boundary work for complete delivery and replace loading shell ranges in place. */
  settleBoundaries(): Promise<void>;

  /** Abort owned work immediately and join returned cleanup Promises. Idempotent. */
  dispose(reason?: unknown): Promise<void>;
}

/** @internal Same-owner Data bootstrap reserved for one configured static-render execution. */
export interface StaticRenderSessionBootstrapV1 {
  /** The genuine session cancellation signal, issued before generation supplier callouts. */
  readonly signal: AbortSignal;
  /**
   * Invoke the one-shot Data supplier, then complete Data bootstrap and native identity binding.
   * Runtime marks this reservation started before invoking the supplier. Hosting must retain and
   * join the supplier's original outcome in its own settlement. The thunk must invoke the
   * original supplier itself; passing a promise created by an earlier supplier call is too late.
   * @param supplyDataBinding The original requestless supplier call, or one returning no binding.
   * @returns The same session and the exact environment published by its registered Owner.
   * @throws {TypeError} If this bootstrap was already started.
   */
  bootstrapDataBinding(
    supplyDataBinding: () =>
      | DataBindingBootstrap
      | PromiseLike<DataBindingBootstrap | undefined>
      | undefined,
  ): Promise<{
    readonly session: ServerRenderSession;
    readonly environment: DataBindingEnvironment | undefined;
  }>;
}

type StaticRenderBootstrapState = {
  state: "pending" | "started" | "settled" | "abandoned";
};

/** @internal Native source faÃ§ade for one session-created progressive response. */
export interface ServerProgressiveSession {
  readonly source: ProgressiveSourceV1<ServerProgressiveEvent>;
  readonly settled: Promise<void>;
  /** Semantic encoding failures after publication is revoked, joined separately from retirement. */
  readonly lateEncodingSettled: Promise<void>;
  whenShellReady(): Promise<void>;
  sealShell(): ServerProgressiveShell;
  cancel(reason?: unknown): void;
}

/** @internal Pre-acquired authority for one actual server-session construction. */
export interface ServerRenderSessionLifetime {
  /**
   * Construct one session under this pre-acquired lifetime.
   * Calls after first use or close throw before reading the options object. If
   * construction fails after runtime state exists, this method rethrows the
   * original value and `retire()` retains that partial construction and cause.
   * @param args The arguments accepted by `createServerRenderSession`.
   * @returns The created request session.
   * @throws {TypeError} If this lifetime has already been used or closed.
   * @throws The original value thrown during session construction.
   */
  create(...args: Parameters<typeof createServerRenderSession>): ServerRenderSession;

  /**
   * Create the same actual Host Owner for a configured static-render execution, then delay its
   * one-shot Data bootstrap until Hosting supplies the generation callback.
   * The resulting session is returned only after Data bootstrap and Native identity binding finish.
   * @param identity Exact server-render identity for the static document.
   * @param options Server session policy and the exact static-render execution context.
   * @returns The actual Owner signal and its one-shot Data bootstrap capability.
   * @throws {TypeError} If this lifetime is not bound to a live static-render execution or was used.
   * @throws The original value thrown during Owner construction.
   */
  createStaticRenderSession(
    identity: string,
    options: Omit<
      NonNullable<Parameters<typeof createServerRenderSession>[1]>,
      "dataBinding" | "requestExecutionContext"
    > & { readonly executionContext: object },
  ): StaticRenderSessionBootstrapV1;

  /**
   * Fence construction and synchronously dispose the actual or partial root.
   * Cleanup uses the existing `Owner` error route, whose handler may throw.
   * The admission fence is idempotent. Repeated calls keep the lifetime closed
   * and follow Owner's cleanup behavior, including draining a data detach
   * returned after reentrant destruction.
   * @param reason The reason passed to root disposal.
   * @throws Any synchronous error thrown by Owner's cleanup or error route.
   */
  dispose(reason?: unknown): void;

  /**
   * Close once and return the cached physical and Owner retirement join.
   * A lifetime that never created a session resolves. Partial construction
   * rejects with an unacknowledged-construction error whose cause is the
   * original thrown value, including undefined. Without a construction
   * failure, one retained cause rejects unchanged. Multiple causes use an
   * AggregateError; Owner cleanup causes retain acquisition and per-Owner
   * attempt order.
   *
   * A created session waits for controller settlement, returned Owner cleanup
   * Promises, admitted task originals, and actual BindingContext retirement
   * and observation originals joined through its published DataBindingEnvironment.
   * Request and module provider work stays with NativeModuleParent. Cleanup
   * returns that Hesperia cannot observe remain failures. Unreturned detached
   * work and borrowed cache or socket lifetimes stay outside this Owner boundary.
   * @returns The same Promise on every call, including reentrant calls.
   */
  retire(reason?: unknown): Promise<void>;
}

/**
 * @internal Acquire before reading session options or invoking bootstrap code.
 * @returns One-use session construction with independently retained cleanup causes.
 * Retirement succeeds without construction. A constructed session joins its
 * actual Owner retirement, progressive controller settlement, native request or execution
 * originals when present, and BindingContext plus observation originals joined
 * through the exact DataBindingEnvironment published by the
 * Owner's registered data-binding root.
 * An HTTP request is not required for that Owner join. Standalone contexts
 * without an issued Root environment remain with the lifetime that created them;
 * this does not claim unreturned detached provider work or borrowed transport
 * or cache lifetimes.
 */
export function acquireServerRenderSessionLifetime(): ServerRenderSessionLifetime {
  return createServerRenderSessionLifetime(acquirePhysicalServerLifetime());
}

/** @internal The genuine bridge binds its reserved request before supplier or session callouts. */
export function acquireAdmittedServerRenderSessionLifetime(
  request: PhysicalNativeRequestLifetime,
): ServerRenderSessionLifetime {
  return createServerRenderSessionLifetime(acquirePhysicalServerLifetime(request));
}

/** @internal Bind the genuine execution child before static producer callouts. */
export function acquireExecutionServerRenderSessionLifetime(
  execution: PhysicalNativeExecutionLifetime,
): ServerRenderSessionLifetime {
  return createServerRenderSessionLifetime(acquirePhysicalServerLifetime(execution));
}

function createServerRenderSessionLifetime(
  physical: ReturnType<typeof acquirePhysicalServerLifetime>,
): ServerRenderSessionLifetime {
  let retirementStarted = false;
  let ownerRetirement: Promise<void> | undefined;
  let retirementPromise: Promise<void> | undefined;
  let closeReasonAssigned = false;
  let closeReason: unknown;
  let staticBootstrapState: StaticRenderBootstrapState | undefined;
  const rememberCloseReason = (reason: unknown): void => {
    if (closeReasonAssigned) return;

    closeReasonAssigned = true;
    closeReason = reason;
  };
  const abandonUnstartedStaticBootstrap = (): void => {
    if (staticBootstrapState?.state !== "pending") return;

    staticBootstrapState.state = "abandoned";
    physical.completeConstruction();
  };
  const disposeStaticOwnerAfterClose = (owner: Owner<RuntimeServices> | undefined): void => {
    if (!owner) return;

    if (retirementStarted && retirementPromise)
      registerOwnerDisposalPromiseAlias(owner, retirementPromise);

    if (!owner.signal.aborted) {
      try {
        owner.disposeSync(closeReason);
      } catch (reason) {
        recordPhysicalOwnerCleanupFailure(owner, reason);
      }
    }

    try {
      ownerRetirement = owner.dispose(closeReason);
    } catch (reason) {
      recordPhysicalOwnerCleanupFailure(owner, reason);
    }
  };
  const lifetime: ServerRenderSessionLifetime = Object.freeze({
    create(...args: Parameters<typeof createServerRenderSession>) {
      physical.beginConstruction();

      try {
        const session = createOwnedServerRenderSession(lifetime, physical, ...args);

        physical.completeConstruction();

        return session;
      } catch (error) {
        physical.failConstruction(error);

        throw error;
      }
    },

    createStaticRenderSession(
      identity: Parameters<ServerRenderSessionLifetime["createStaticRenderSession"]>[0],
      options: Parameters<ServerRenderSessionLifetime["createStaticRenderSession"]>[1],
    ) {
      physical.beginConstruction();
      let created: DeferredOwnedServerRenderSession;

      try {
        if (!physical.nativeExecution || options.executionContext === undefined)
          throw new TypeError("A static render session requires its exact Native execution child");

        assertStaticRenderExecutionContext(options.executionContext, physical.nativeExecution);
        created = createOwnedServerRenderSession(lifetime, physical, identity, options, true);
      } catch (error) {
        if (physical.isAdmissionOpen()) physical.failConstruction(error);
        else {
          disposeStaticOwnerAfterClose(physical.owner);
          physical.completeConstruction();
        }

        throw error;
      }

      if (!physical.isAdmissionOpen()) {
        disposeStaticOwnerAfterClose(created.session.owner);
        physical.completeConstruction();

        throw new TypeError("A static render lifetime closed during Owner construction");
      }

      const bootstrap: StaticRenderBootstrapState = { state: "pending" };

      staticBootstrapState = bootstrap;

      return Object.freeze({
        signal: created.session.owner.signal,
        bootstrapDataBinding(
          supplyDataBinding: Parameters<StaticRenderSessionBootstrapV1["bootstrapDataBinding"]>[0],
        ): ReturnType<StaticRenderSessionBootstrapV1["bootstrapDataBinding"]> {
          if (bootstrap.state === "abandoned")
            return rejectedNativeHostPromise(
              new TypeError("A disposed static render cannot start its Data supplier"),
            );

          if (bootstrap.state !== "pending")
            return rejectedNativeHostPromise(
              new TypeError("A static render session consumes one Data bootstrap"),
            );

          bootstrap.state = "started";
          let original: Promise<DataBindingEnvironment | undefined>;

          try {
            original = created.bootstrapDataBinding(supplyDataBinding);
          } catch (reason) {
            bootstrap.state = "settled";
            physical.failConstruction(reason);

            return rejectedNativeHostPromise(reason);
          }

          return new NativeHostPromise<{
            readonly session: ServerRenderSession;
            readonly environment: DataBindingEnvironment | undefined;
          }>((resolve, reject) => {
            try {
              nativeHostReflectApply(nativeHostPromiseThen, original, [
                (environment: DataBindingEnvironment | undefined) => {
                  try {
                    created.session.owner.assertActive();
                    physical.completeConstruction();
                    bootstrap.state = "settled";
                    resolve(Object.freeze({ session: created.session, environment }));
                  } catch (error) {
                    bootstrap.state = "settled";
                    physical.failConstruction(error);
                    reject(error);
                  }
                },
                (reason: unknown) => {
                  bootstrap.state = "settled";
                  physical.failConstruction(reason);
                  reject(reason);
                },
              ]);
            } catch (reason) {
              bootstrap.state = "settled";
              physical.failConstruction(reason);
              reject(reason);
            }
          });
        },
      });
    },

    dispose(reason?: unknown) {
      rememberCloseReason(reason);
      physical.beginClose();
      abandonUnstartedStaticBootstrap();
      const owner = physical.owner;

      try {
        owner?.disposeSync(reason);
      } finally {
        try {
          if (owner) ownerRetirement = owner.dispose(reason);
        } finally {
          physical.finishClose();
        }
      }
    },

    retire(reason?: unknown) {
      if (!retirementStarted) {
        retirementStarted = true;
        rememberCloseReason(reason);
        let resolve!: () => void;
        let reject!: (error: unknown) => void;
        const cachedRetirement = new Promise<void>((accept, fail) => {
          resolve = accept;
          reject = fail;
        });

        retirementPromise = cachedRetirement;
        const owner = physical.owner;

        if (owner) registerOwnerDisposalPromiseAlias(owner, cachedRetirement);

        const closeFailures: unknown[] = [];
        let closeStarted = false;

        try {
          physical.beginClose();
          closeStarted = true;
          abandonUnstartedStaticBootstrap();

          if (owner) ownerRetirement = owner.dispose(reason);
        } catch (error) {
          closeFailures.push(error);
        } finally {
          if (closeStarted) {
            try {
              physical.finishClose();
            } catch (error) {
              closeFailures.push(error);
            }
          }
        }

        const ownerJoin = ownerRetirement ?? Promise.resolve();

        void Promise.allSettled([physical.retired, ownerJoin]).then((results) => {
          const physicalResult = results[0]!;
          const ownerResult = results[1]!;
          const ownerErrors =
            ownerResult.status === "rejected"
              ? ownerResult.reason instanceof AggregateError &&
                ownerResult.reason.message === "Component cleanup failed"
                ? [...ownerResult.reason.errors]
                : [ownerResult.reason]
              : [];
          const physicalErrors =
            physicalResult.status === "rejected"
              ? physicalResult.reason instanceof AggregateError &&
                physicalResult.reason.message === "Server runtime cleanup failed" &&
                physicalResult.reason.errors.some((error) =>
                  ownerErrors.some((ownerError) => Object.is(ownerError, error)),
                )
                ? [...physicalResult.reason.errors]
                : [physicalResult.reason]
              : [];
          const remainingOwnerErrors = ownerErrors.slice();

          for (const error of physicalErrors) {
            const duplicate = remainingOwnerErrors.findIndex((candidate) =>
              Object.is(candidate, error),
            );

            if (duplicate >= 0) remainingOwnerErrors.splice(duplicate, 1);
          }

          const errors = [...physicalErrors, ...remainingOwnerErrors];

          for (const closeFailure of closeFailures)
            if (!errors.some((error) => Object.is(error, closeFailure))) errors.push(closeFailure);

          if (errors.length === 1) reject(errors[0]);
          else if (errors.length > 1)
            reject(new AggregateError(errors, "Server runtime cleanup failed"));
          else resolve();
        }, reject);
      }

      return retirementPromise!;
    },
  });

  return lifetime;
}

interface PendingEffectRecord {
  readonly id: string;
  readonly captures: () => readonly ResumeCapture[];
}

interface PendingComponentRecord {
  readonly owner: string;
  readonly parent: string | null;
  readonly ancestry: readonly string[];
  readonly componentId: string;
  readonly continuationId: string;
  readonly captures: () => readonly ResumeCapture[];
  readonly effects: readonly PendingEffectRecord[];
  readonly sourceRoots?: () => readonly {
    readonly use: ResumeSourceUse;
    readonly source: unknown;
  }[];
}

interface OrdinaryResumeCaptureInputs {
  readonly captures: readonly ResumeCapture[];
  readonly effects: ReadonlyMap<PendingEffectRecord, readonly ResumeCapture[]>;
  readonly sourceRoots: readonly {
    readonly use: ResumeSourceUse;
    readonly source: unknown;
  }[];
}

interface StagedResumeBridgeValue {
  readonly bridge: ResumeBindingBridge;
  readonly owner: Owner;
  readonly token: object;
  readonly value: unknown;
}

interface ServerSessionState {
  readonly owner: Owner;
  readonly identity: string;
  readonly records: Map<Owner, PendingComponentRecord>;
  readonly effects: Map<Owner, PendingEffectRecord[]>;
  readonly structuralRegions: Map<string, ServerStructuralRegionSource[]>;
  readonly nativeRanges: Map<string, Map<string, NativeLayoutRangeResumeRecord>>;
  readonly progressiveController: ServerProgressiveController;
  readonly progressive: ServerProgressiveSession | undefined;
  readonly progressiveEnabled: boolean;
  /** No server operation can start until the actual Owner's one-shot Data bootstrap finishes. */
  dataBindingReady: boolean;
  rootOutput: Rendered | undefined;
  rootOutputSet: boolean;
  renderStarted: boolean;
}

interface DeferredOwnedServerRenderSession {
  readonly session: ServerRenderSession;
  bootstrapDataBinding(
    supplyDataBinding: () =>
      | DataBindingBootstrap
      | PromiseLike<DataBindingBootstrap | undefined>
      | undefined,
  ): Promise<DataBindingEnvironment | undefined>;
}

const serverSessions = new WeakMap<RuntimeContext, ServerSessionState>();
const serverSessionObjects = new WeakMap<Owner, ServerRenderSession>();

function assertServerSessionDataBindingReady(state: ServerSessionState): void {
  if (!state.dataBindingReady)
    throw new TypeError("The server session cannot render before its Data bootstrap completes");
}

type ServerMetadataElement = Extract<ServerNode, { readonly type: "element" }>;

interface ServerMetadataHeadProjection {
  readonly head: ServerMetadataElement;
  readonly managed: Set<ServerNode>;
  readonly captures: Map<string, { readonly owner: Owner; readonly nodes: ServerNode[] }>;
  title?: ServerMetadataElement;
  titleChildren?: readonly Rendered[];
  titleText?: Extract<ServerNode, { readonly type: "text" }>;
  titleBase?: string;
  titleManaged?: boolean;
}

const serverMetadataHeads = new WeakMap<RuntimeContext, ServerMetadataHeadProjection>();

function findServerMetadataHead(owner: Owner, output: Rendered): ServerMetadataElement | undefined {
  const pending: Rendered[] = [output];
  const seen = new Set<object>();

  while (pending.length) {
    const value = pending.pop();

    if (value === null || typeof value !== "object" || seen.has(value)) continue;

    seen.add(value);

    if (Array.isArray(value)) {
      pending.push(...[...value].reverse());
      continue;
    }

    const reference = serverRenderReference(value);

    if (!reference || reference.owner.context !== owner.context) continue;

    const node = value as ServerNode;

    if (node.type === "element" && node.tag.toLowerCase() === "head") {
      if (reference.kind !== "native" || reference.nativeKind !== "element")
        throw new RenderFault("metadata-head", "The head has no actual native element Owner");

      return node;
    }

    if (node.type === "element" || node.type === "child")
      pending.push(...[...node.children].reverse());
  }

  return undefined;
}

function serverMetadataElement(
  owner: Owner,
  tag: "meta" | "link",
  attributes: readonly (readonly [string, string | null])[],
  occurrence: string,
): ServerMetadataElement {
  owner.assertActive();

  const literal: Record<string, string> = Object.create(null);

  for (const [name, value] of attributes) {
    if (value !== null) literal[name] = value;
  }

  const node: ServerMetadataElement = {
    type: "element",
    key: resumeNodeKey(owner, occurrence),
    tag,
    attributes: literal,
    children: [],
  };

  recordNativeOutput(owner, node);

  return node;
}

/** @internal Project metadata from the actual selected output before its head/capture is sealed. */
export function projectServerMetadataHead(
  session: ServerRenderSession,
  output: Rendered,
  preparedSources?: PreparedOrdinaryResumeSources,
): void {
  session.owner.assertActive();

  const state = serverSessions.get(session.owner.context);

  if (!state || state.owner !== session.owner || state.identity !== session.identity)
    throw new RenderFault("metadata-head", "Metadata requires its actual active server session");

  const head = findServerMetadataHead(session.owner, output);

  if (!head) return;

  let projection = serverMetadataHeads.get(session.owner.context);

  if (!projection || projection.head !== head) {
    projection = { head, managed: new Set(), captures: new Map() };
    serverMetadataHeads.set(session.owner.context, projection);
    session.owner.onRelease(() => {
      if (serverMetadataHeads.get(session.owner.context) === projection)
        serverMetadataHeads.delete(session.owner.context);
    });
  }

  const mutableHead = head as { children: readonly Rendered[] };

  mutableHead.children = head.children.filter(
    (child) =>
      typeof child !== "object" ||
      child === null ||
      child === projection!.title ||
      !projection!.managed.has(child as ServerNode),
  );
  projection.managed.clear();
  projection.captures.clear();

  if (projection.title && projection.titleChildren) {
    (projection.title as { children: readonly Rendered[] }).children = projection.titleChildren;

    if (projection.titleText)
      (projection.titleText as { value: string }).value = projection.titleBase ?? "";
  }

  const visibleOwners = (): Owner[] => {
    const inventory = discoverServerOutput(
      session.owner,
      output,
      state.progressiveController.registeredBoundaries(),
    );
    const visible: Owner[] = [];
    const pending = [session.owner];

    while (pending.length) {
      const owner = pending.pop()!;

      if (inventory.ownerIds.has(owner.identity)) visible.push(owner);

      pending.push(...owner.children);
    }

    return visible;
  };
  const readMetadata = (visible: Owner[]) => {
    const resolve = () => resolveMetadataForOwners(session.owner, visible, "server");

    if (preparedSources === undefined) return resolve();

    const preparation = ordinaryResumeSourcePreparations.get(preparedSources);

    if (!preparation || preparation.session !== session || preparation.used)
      throw new RenderFault("resume-source", "Metadata requires its original source preparation");

    if (!preparation.feedStages.size) return resolve();

    preparation.recheck();
    const stages = new Set<ActualPositionedFeedStage>();
    const stops: (() => void)[] = [];

    try {
      for (const { stage } of preparation.feedStages.values()) {
        if (stages.has(stage)) continue;

        stages.add(stage);
        stops.push(stage.beginMetadataRead());
      }

      return resolve();
    } finally {
      for (let i = stops.length - 1; i >= 0; i--) stops[i]!();
    }
  };

  let visible = visibleOwners();
  let resolved = readMetadata(visible);
  let current = visibleOwners();

  // An existing error handler can replace actual output while metadata is read.
  while (visible.length !== current.length || visible.some((owner) => !current.includes(owner))) {
    visible = current;
    resolved = readMetadata(visible);
    current = visibleOwners();
  }

  const retain = (owner: Owner, node: ServerNode): void => {
    if (
      owner.context !== session.owner.context ||
      !current.includes(owner) ||
      !owner.isDispatchEligible()
    )
      throw new RenderFault("metadata-head", "A metadata node has no eligible actual output Owner");

    const capture = projection!.captures.get(owner.identity) ?? { owner, nodes: [] };

    capture.nodes.push(node);
    projection!.captures.set(owner.identity, capture);
    projection!.managed.add(node);
  };
  const additional: ServerNode[] = [];

  for (const [tag, rows] of [
    ["meta", resolved.meta],
    ["link", resolved.link],
  ] as const) {
    for (const row of rows ?? []) {
      const issuer = current.find((owner) => owner === row.owner);

      if (!issuer)
        throw new RenderFault("metadata-head", "A metadata row has no actual visible issuer");

      const node = serverMetadataElement(issuer, tag, row.attributes, row.occurrence);

      retain(issuer, node);
      additional.push(node);
    }
  }

  const title = head.children.find((child): child is ServerMetadataElement => {
    if (typeof child !== "object" || child === null || Array.isArray(child)) return false;

    const reference = serverRenderReference(child);
    const node = child as ServerNode;

    return (
      reference?.kind === "native" &&
      reference.nativeKind === "element" &&
      node.type === "element" &&
      node.tag.toLowerCase() === "title"
    );
  });

  if (title && projection.title !== title) {
    const text = title.children[0];
    const reference = text && typeof text === "object" ? serverRenderReference(text) : undefined;

    projection.title = title;
    projection.titleChildren = title.children;
    projection.titleText =
      title.children.length === 1 &&
      reference?.kind === "native" &&
      reference.nativeKind === "text" &&
      (text as ServerNode).type === "text"
        ? (text as Extract<ServerNode, { readonly type: "text" }>)
        : undefined;
    projection.titleBase = projection.titleText?.value;
    projection.titleManaged = false;
  }

  if (resolved.title !== undefined && !projection.title) {
    const text = serverText(session.owner, () => "");
    const created = serverElement(
      session.owner,
      "title",
      {},
      [text],
      undefined,
      "hesperia:metadata-title-root",
    ) as ServerMetadataElement;

    projection.title = created;
    projection.titleChildren = created.children;
    projection.titleText = text as Extract<ServerNode, { readonly type: "text" }>;
    projection.titleBase = "";
    projection.titleManaged = true;
    additional.push(created);
  }

  if (projection.titleText)
    (projection.titleText as { value: string }).value =
      resolved.title ?? projection.titleBase ?? "";
  else if (projection.title && resolved.title !== undefined) {
    const issuer = serverRenderReference(projection.title)?.owner;

    if (!issuer || issuer.context !== session.owner.context)
      throw new RenderFault("metadata-head", "The authored title lost its actual native Owner");

    (projection.title as { children: readonly Rendered[] }).children = [
      serverText(issuer, () => resolved.title),
    ];
  }

  if (projection.titleManaged && projection.title) retain(session.owner, projection.title);

  mutableHead.children = [...head.children, ...additional];
}

const restoredStates = new WeakMap<RuntimeContext, WeakMap<object, unknown>>();
const restoredProps = new WeakMap<RuntimeContext, WeakMap<object, unknown>>();
const restoredBindings = new WeakMap<RuntimeContext, WeakMap<object, Binding<unknown>>>();
const stateOrigins = new WeakMap<Function, { readonly owner: Owner; readonly site: string }>();
const restoredCells = new WeakMap<Owner, Map<string, ResumeCell>>();

interface ResumeBridgeCellStore {
  current: Map<object, ResumeCell>;
}
interface CandidateBridgeCells {
  readonly candidate: import("./resume.ts").ResumePreparationCandidate;
  readonly owners: Map<
    Owner,
    {
      readonly store: ResumeBridgeCellStore;
      readonly before: Map<object, ResumeCell>;
      readonly next: Map<object, ResumeCell>;
    }
  >;
  committed: boolean;
}
const restoredBridgeCells = new WeakMap<Owner, ResumeBridgeCellStore>();
const candidateBridgeCells = new WeakMap<object, CandidateBridgeCells>();
const restoredCellSourceCaptures = new WeakMap<ResumeCell, ResumeCapture>();
const routeMappings = new WeakMap<RuntimeContext, RouteMappedInputsRestoreContext>();
const filesystemCompositions = new WeakMap<
  FilesystemResumeComposition,
  {
    readonly session: ServerRenderSession;
    readonly input: FilesystemResumeCompositionInput;
    readonly closureBindings: ClosedClosureBindingsV1;
  }
>();

/** @internal Issue request-local composition authority before App is rendered. */
export function createFilesystemResumeComposition(
  session: ServerRenderSession,
  input: FilesystemResumeCompositionInput,
  suppliedClosureBindings: unknown,
): FilesystemResumeComposition {
  session.owner.assertActive();

  const closureBindings = readClosedClosureBindingsV1(suppliedClosureBindings);

  if (serverSessions.get(session.owner.context)?.identity !== session.identity)
    throw new RenderFault(
      "resume-route",
      "A filesystem composition requires its actual server session",
    );

  if (!closureBindings || closureBindings.buildIdentity !== input.buildIdentity)
    throw new RenderFault(
      "resume-closure",
      "A filesystem composition requires the admitted closure pair for its checked build",
    );

  if (
    "kind" in input.request &&
    (input.request.kind !== "static-variant" ||
      input.request.buildIdentity !== input.buildIdentity ||
      input.request.renderIdentity !== input.renderIdentity ||
      !sameClosedClosureBindings(input.request.closureBindings, closureBindings))
  )
    throw new RenderFault(
      "resume-closure",
      "A requestless static composition requires its exact build, render, and closure identity",
    );

  const authority = Object.freeze({}) as FilesystemResumeComposition;

  filesystemCompositions.set(authority, { session, input, closureBindings });

  session.owner.onRelease(() => filesystemCompositions.delete(authority));

  return authority;
}

/** @internal Synchronous compatibility capture; Hosting admits final bytes through the pending API. */
export function captureFilesystemResume(
  session: ServerRenderSession,
  composition: FilesystemResumeComposition,
): RouteResumeCarrierV3 | StaticRouteResumeCaptureV1 {
  const capture = prepareFilesystemResumeCapture(session, composition);

  try {
    capture.commit();

    return capture.carrier;
  } catch (reason) {
    try {
      capture.discard();
    } catch (cleanup) {
      throw new AggregateError([reason, cleanup], "Complete route capture failed during cleanup", {
        cause: reason,
      });
    }

    throw reason;
  }
}

/**
 * @internal Prepare actual settled route sources before Hosting admits their final bytes.
 * @param session - Original active response session.
 * @param composition - Authority returned by this session's actual filesystem compositor.
 * @returns Pending same-arena carrier, original native registration cleanup and publication phases.
 * @throws For invalid route ownership or capture data; cleanup failures retain the original cause.
 */
export function prepareFilesystemResumeCapture(
  session: ServerRenderSession,
  composition: FilesystemResumeComposition,
): FilesystemResumeCapture {
  session.owner.assertActive();

  const authority = filesystemCompositions.get(composition);
  const state = serverSessions.get(session.owner.context);

  if (!authority || authority.session !== session || !state)
    throw new RenderFault("resume-route", "The composition belongs to another request session");

  if (authority.closureBindings.buildIdentity !== authority.input.buildIdentity)
    throw new RenderFault(
      "resume-closure",
      "The filesystem composition lost its admitted closure pair",
    );

  if (!state.rootOutputSet)
    throw new RenderFault(
      "resume-route",
      "Complete route capture requires the actual settled server output",
    );

  const boundaryLimit = state.progressiveController.boundaryLimit();
  const settledHosts = state.progressiveController.settledAsyncBoundaryHosts();
  const registeredBoundaries = state.progressiveController.registeredBoundaries();
  const nativeInventory = inspectServerOutput(
    session.owner,
    state.rootOutput,
    registeredBoundaries,
  );
  const visibleBoundaryKeys = nativeInventory.boundaryKeys;
  const visibleHosts = settledHosts.filter((host) => visibleBoundaryKeys.has(host.boundary.key));
  const errorBoundaries = reachableServerProgressiveErrorBoundaries(
    session.owner,
    state.rootOutput,
  );
  const settledFailures = state.progressiveController.settledBoundaryFailures();

  if (visibleHosts.length > boundaryLimit)
    throw new RenderFault(
      "resume-route",
      "The complete route inventory exceeds its captured boundary limit",
    );

  const actualOwners = serverOwnersByIdentity(session.owner);
  const selectedOutputOwnerIds = [
    ...visibleHosts.map((host) =>
      host.selected === "loading" ? host.loadingOwnerId : host.contentOwnerId,
    ),
    ...errorBoundaries.map((selection) =>
      selection.kind === "content" ? selection.contentOwnerId : selection.viewOwnerId,
    ),
  ];
  const selectedOutputOwners = selectedOutputOwnerIds.map((ownerId) => {
    const owner = actualOwners.get(ownerId);

    if (!owner)
      throw new RenderFault("resume-route", "A selected complete output has no actual Owner");

    return owner;
  });
  let inventory = includeActualOutputOwners(session.owner, nativeInventory, selectedOutputOwners);
  const unselectedContentOwnerIds = new Set(
    visibleHosts.filter((host) => host.selected === "loading").map((host) => host.contentOwnerId),
  );
  const ownerIsUnselectedContent = (owner: Owner<RuntimeServices>): boolean => {
    for (let current: Owner<RuntimeServices> | null = owner; current; current = current.parent)
      if (unselectedContentOwnerIds.has(current.identity)) return true;

    return false;
  };

  if (
    visibleHosts.length !== visibleBoundaryKeys.size ||
    [...visibleBoundaryKeys].some((key) => !visibleHosts.some((host) => host.boundary.key === key))
  )
    throw new RenderFault(
      "resume-route",
      "Settled async host selections do not match the actual complete output ranges",
    );

  for (const failure of settledFailures)
    if (
      !failure.errorView ||
      !errorBoundaries.some(
        (state) =>
          state.kind === "error" &&
          state.boundary === failure.errorView!.boundary &&
          state.viewOwnerId === failure.errorView!.viewOwnerId,
      )
    )
      throw failure.failure;

  const sourceInput = authority.input;

  inventory = includeActualOutputOwners(
    session.owner,
    inventory,
    visibleRouteInstanceOwners(session.owner, sourceInput, inventory, unselectedContentOwnerIds),
  );
  const pendingRouteInstanceOwnerIds = visiblePendingRouteInstanceOwnerIds(
    session.owner,
    sourceInput,
    inventory,
    unselectedContentOwnerIds,
  );
  const visibleRouteNodes = sourceInput.routeNodes
    .filter((node) => inventory.ownerIds.has(node.ownerId))
    .map((node) => {
      const selectedError = node.errorBoundaryOwnerId
        ? errorBoundaries.find(
            (entry) =>
              entry.kind === "error" && entry.boundary.ownerId === node.errorBoundaryOwnerId,
          )
        : undefined;
      const { childOutletId, contentOwnerId, ...role } = node;
      const visibleContent =
        !selectedError &&
        contentOwnerId !== undefined &&
        (inventory.ownerIds.has(contentOwnerId) ||
          pendingRouteInstanceOwnerIds.has(contentOwnerId));
      const visibleChildOutlet =
        childOutletId !== undefined && inventory.keyedRangeKeys.has(childOutletId);

      if (contentOwnerId && !visibleContent && !selectedError)
        throw new RenderFault(
          "resume-route",
          "A visible complete route role lost its actual content Owner",
        );

      return {
        ...role,
        ...(visibleContent ? { contentOwnerId } : {}),
        ...(visibleChildOutlet ? { childOutletId } : {}),
      };
    });
  const visibleInstances = sourceInput.instances
    .filter((instance) => {
      const route = visibleRouteNodes.find((node) => node.routeNodeId === instance.routeNodeId);
      const selectedError =
        route?.errorBoundaryOwnerId &&
        errorBoundaries.some(
          (entry) =>
            entry.kind === "error" && entry.boundary.ownerId === route.errorBoundaryOwnerId,
        );

      return (
        !selectedError &&
        (inventory.ownerIds.has(instance.ownerId) ||
          pendingRouteInstanceOwnerIds.has(instance.ownerId))
      );
    })
    .map((instance) => ({
      ...instance,
      childOutletIds: instance.childOutletIds.filter((key) => inventory.keyedRangeKeys.has(key)),
    }));
  const visibleOutletKeys = new Set(
    sourceInput.outlets
      .filter(
        (outlet) =>
          inventory.ownerIds.has(outlet.ownerId) && inventory.keyedRangeKeys.has(outlet.key),
      )
      .map((outlet) => outlet.key),
  );
  const visibleOutlets = sourceInput.outlets.filter(
    (outlet) =>
      visibleOutletKeys.has(outlet.key) &&
      (!outlet.parentOutletId || visibleOutletKeys.has(outlet.parentOutletId)),
  );
  const hasPageRole = visibleRouteNodes.some((node) => node.role === "page");
  const hasSelectedRouteError = errorBoundaries.some(
    (entry) =>
      entry.kind === "error" &&
      visibleRouteNodes.some((node) => node.errorBoundaryOwnerId === entry.boundary.ownerId),
  );
  const input: FilesystemResumeCompositionInput = {
    ...sourceInput,
    routeHost: {
      ...sourceInput.routeHost,
      ...(hasSelectedRouteError ? { activeRole: "error" as const } : {}),
    },
    routeNodes: visibleRouteNodes,
    instances: visibleInstances,
    outlets: visibleOutlets,
    query: {
      ...sourceInput.query,
      ownerId: hasPageRole ? sourceInput.query.ownerId : "route-host",
    },
  };

  const requiredRouteOwnerIds = new Set([
    input.application.ownerId,
    ...input.instances.map((instance) => instance.ownerId),
  ]);
  const capturedOwners = [...state.records.keys()].filter(
    (owner) =>
      (inventory.ownerIds.has(owner.identity) && !ownerIsUnselectedContent(owner)) ||
      requiredRouteOwnerIds.has(owner.identity),
  );

  for (const ownerId of requiredRouteOwnerIds)
    if (!capturedOwners.some((owner) => owner.identity === ownerId))
      throw new RenderFault(
        "resume-route",
        "A complete route role has no actual captured input Owner",
      );

  const mappedInputs = capturedOwners.map((owner) =>
    snapshotComponentInputs(owner, session.identity),
  );
  const snapshotComponent = createComponentRecordSnapshotter(state, true);
  const selectedComponents = [...state.records].filter(
    ([owner]) => inventory.ownerIds.has(owner.identity) && !ownerIsUnselectedContent(owner),
  );
  const selectedComponentRecords = selectedComponents.map(([, record]) => record);
  const slots = bufferedSlotOutputs(
    state,
    inventory.componentSlots,
    new Set(selectedComponents.map(([owner]) => owner)),
  );
  const components = selectedComponentRecords.map((record) => {
    const snapshot = snapshotComponent(record, inventory.ownerIds, inventory.nativeRangeKeys);
    const ranges = slots.ranges.get(record.owner);

    if (!ranges) return snapshot;

    const nativeRanges = [...(snapshot.nativeRanges ?? []), ...ranges];

    if (new Set(nativeRanges.map((range) => range.key)).size !== nativeRanges.length)
      throw new RenderFault("resume-route", "A buffered slot has a duplicate native key");

    return { ...snapshot, nativeRanges: Object.freeze(nativeRanges) };
  });
  const componentOutputs = selectedComponents.map(([owner, record]) => {
    const settled = readServerComponentResult(owner);

    if (!settled)
      throw new RenderFault("resume-route", "A delivered component has no settled server output");

    return Object.freeze({
      ownerId: owner.identity,
      componentId: record.componentId,
      output: slots.project(settled.output),
    });
  });
  const captured = createFilesystemResumeRoot(
    session,
    composition,
    mappedInputs,
    components,
    undefined,
    input,
  );
  const root: RouteResumeGraphRootV1 = {
    ...captured.root,
    componentOutputs: Object.freeze(componentOutputs),
  };

  const encoder = createRouteResumeGraphEncoderSession(root, session.owner.context, input.query);
  const prepared = prepareRecordedResponseGraph(
    encoder,
    state,
    root,
    selectedComponentRecords,
    [],
    !("kind" in input.request),
  );
  const native = prepared.native;
  const discardNative = native?.discard;
  const discardGraph = prepared.discard;
  let settled = false;
  const discard = (): void => {
    if (settled) return;

    settled = true;
    const failures: unknown[] = [];

    try {
      discardNative?.();
    } catch (reason) {
      failures.push(reason);
    }

    try {
      discardGraph();
    } catch (reason) {
      failures.push(reason);
    }

    if (failures.length === 1) throw failures[0];

    if (failures.length > 1)
      throw new AggregateError(failures, "Complete route capture cleanup failed", {
        cause: failures[0],
      });
  };

  try {
    if (prepared.delta.objectStart !== 0)
      throw new RenderFault(
        "resume-route",
        "A complete route capture did not start in its own response arena",
      );

    const captureFields = {
      kind: "hesperia-route-adoption" as const,
      version: 3 as const,
      responseIdentity: session.identity,
      buildIdentity: input.buildIdentity,
      renderIdentity: input.renderIdentity,
      graph: {
        version: 1 as const,
        root: prepared.delta.root,
        objects: prepared.delta.objects,
        ...(prepared.delta.requiredTransfer === undefined
          ? {}
          : { requiredTransfer: prepared.delta.requiredTransfer }),
      },
      closureBindings: authority.closureBindings,
      asyncBoundaries: Object.freeze(
        visibleHosts.map((host): AsyncBoundaryHostRecordV1 => ({
          boundary: host.boundary,
          parentOwnerId: host.parentOwnerId,
          loadingOwnerId: host.loadingOwnerId,
          contentOwnerId: host.contentOwnerId,
          selected: host.selected,
        })),
      ),
      errorBoundaries: Object.freeze(errorBoundaries),
    };

    const expected = {
      buildIdentity: input.buildIdentity,
      renderIdentity: input.renderIdentity,
      maxBoundaryCount: boundaryLimit,
      closureBindings: authority.closureBindings,
    };
    let checked: RouteResumeCarrierV3 | StaticRouteResumeCaptureV1;

    if ("kind" in input.request) {
      const staticIdentity: StaticRouteResumeIdentityV1 = input.request;
      const binding: StaticRouteResumeBindingV1 = {
        version: staticIdentity.version,
        variantId: staticIdentity.variantId,
        routeId: staticIdentity.routeId,
        pathname: staticIdentity.pathname,
        mountPath: staticIdentity.mountPath,
        params: staticIdentity.params,
        data: staticIdentity.data,
        scope: staticIdentity.scope,
      };

      if (
        staticIdentity.buildIdentity !== input.buildIdentity ||
        staticIdentity.renderIdentity !== input.renderIdentity ||
        !sameClosedClosureBindings(staticIdentity.closureBindings, authority.closureBindings)
      )
        throw new RenderFault(
          "resume-route",
          "The static graph identity differs from its actual compositor authority",
        );

      const carrier: StaticRouteResumeCaptureV1 = {
        ...captureFields,
        request: staticIdentity,
      };

      checked = preflightStaticRouteResumeCapture(JSON.stringify(carrier), {
        ...expected,
        binding,
      });
    } else {
      const carrier: RouteResumeCarrierV3 = {
        ...captureFields,
        request: input.request,
      };

      checked = preflightRouteResumeCarrier(JSON.stringify(carrier), expected);
    }

    if (checked.version !== 3)
      throw new RenderFault(
        "resume-route",
        "Complete filesystem capture did not retain its closure-bound carrier",
      );

    const publication = prepareFramePublication(
      prepared,
      () => {
        session.owner.assertActive();

        if (
          settled ||
          filesystemCompositions.get(composition) !== authority ||
          serverSessions.get(session.owner.context) !== state
        )
          throw new RenderFault("resume-route", "The complete route capture is no longer pending");
      },
      () => {
        settled = true;
      },
    );

    return {
      carrier: checked,
      ...(native ? { retired: native.retired } : {}),
      preparePublication() {
        return publication;
      },
      commit() {
        const seal = publication.seal;
        const publish = publication.publish;
        const notify = publication.notify;

        publication.recheck();
        const nativeCommit = seal?.();

        if (seal && !nativeCommit)
          throw new RenderFault("resume-source", "The native capture became stale");

        nativeCommit?.publish();
        publish();
        const failures: unknown[] = [];

        try {
          nativeCommit?.notifications.deliver();
        } catch (reason) {
          failures.push(reason);
        }

        try {
          notify();
        } catch (reason) {
          failures.push(reason);
        }

        if (failures.length === 1) throw failures[0];

        if (failures.length > 1)
          throw new AggregateError(failures, "Complete route capture notification failed", {
            cause: failures[0],
          });
      },
      discard,
    };
  } catch (reason) {
    try {
      discard();
    } catch (cleanup) {
      throw new AggregateError(
        [reason, cleanup],
        "Complete route capture preparation failed during cleanup",
        { cause: reason },
      );
    }

    throw reason;
  }
}

/** @internal Bind progressive route graph deltas to one actual response composition. */
export function createFilesystemProgressiveCapture(
  session: ServerRenderSession,
  composition: FilesystemResumeComposition,
): FilesystemProgressiveCapture {
  session.owner.assertActive();

  const authority = filesystemCompositions.get(composition);
  const state = serverSessions.get(session.owner.context);

  if (!authority || authority.session !== session || !state)
    throw new RenderFault("resume-route", "The composition belongs to another request session");

  if (authority.closureBindings.buildIdentity !== authority.input.buildIdentity)
    throw new RenderFault(
      "resume-closure",
      "The filesystem composition lost its admitted closure pair",
    );

  const mappedInputs = new Map<Owner<RuntimeServices>, RouteMappedInputsRecordV1>();
  let allocatedInputIds = new Set<string>();
  let componentRecords = new Set<string>();
  const snapshotComponent = createComponentRecordSnapshotter(state, true);
  const encoderState: { encoder?: RouteResumeGraphEncoderSession } = {};
  let shellCaptured = false;
  let shellPrepared = false;
  let sealed = false;
  let completionPending = false;
  let capturedBoundaries = new Set<string>();
  let expectedBoundaries = new Set<string>();
  let transferredErrorBoundaries = new Set<string>();
  let pendingBoundaries = new Map<string, ServerProgressiveBoundaryEvent>();
  const boundaryIdentityFor = (boundary: ServerProgressiveBoundaryDescriptor): string =>
    JSON.stringify([boundary.ownerId, boundary.slot, boundary.key]);
  const controller = state.progressiveController;
  const boundaryHostsFor = (
    descriptors: readonly ServerProgressiveBoundaryDescriptor[],
  ): readonly ServerProgressiveBoundaryHost[] => {
    const registered = new Map(
      controller
        .registeredBoundaryHosts()
        .map((host) => [boundaryIdentityFor(host.boundary), host]),
    );

    return Object.freeze(
      descriptors.map((descriptor) => {
        const host = registered.get(boundaryIdentityFor(descriptor));

        if (!host || host.boundary !== descriptor)
          throw new RenderFault(
            "resume-progressive",
            "An async range has no actual loading/content Owner host",
          );

        return host;
      }),
    );
  };
  const visibleErrorStates = (
    inventory: ServerOutputInventory,
  ): readonly ServerProgressiveErrorBoundaryState[] =>
    Object.freeze(
      controller
        .registeredErrorBoundaries()
        .filter((registration) => inventory.errorBoundaryKeys.has(registration.descriptor.key))
        .map((registration) => {
          const state = registration.state();
          const selectedOwnerId =
            state.kind === "content" ? state.contentOwnerId : state.viewOwnerId;

          if (!inventory.ownerIds.has(selectedOwnerId))
            throw new RenderFault(
              "resume-progressive",
              "An error range selection is absent from its actual output graph",
            );

          return state;
        }),
    );

  const actualOwnersByIdentity = (): Map<string, Owner> => {
    const owners = new Map<string, Owner>();
    const pending = [session.owner];

    while (pending.length) {
      const owner = pending.pop()!;

      if (owners.has(owner.identity))
        throw new RenderFault("resume-route", "A server route has duplicate owner identities");

      owners.set(owner.identity, owner);
      pending.push(...owner.children);
    }

    return owners;
  };

  const hasAdmittedWaitingBoundary = (
    owner: Owner<RuntimeServices>,
    admitted: ReadonlySet<string>,
  ): boolean => {
    const waitingOwnerId = owner.asyncBoundary?.owner.identity;

    return waitingOwnerId === undefined || admitted.has(waitingOwnerId);
  };

  const inputFor = (owner: Owner<RuntimeServices>): RouteMappedInputsRecordV1 => {
    const existing = mappedInputs.get(owner);

    if (existing) return existing;

    const snapshot = snapshotComponentInputs(owner, session.identity);

    mappedInputs.set(owner, snapshot);

    return snapshot;
  };

  const allocationsFor = (
    inputs: readonly RouteMappedInputsRecordV1[],
  ): readonly ProgressiveRouteMappedInputsAllocationV1[] =>
    inputs.map((input) => {
      const owners = [session.owner];
      let actualOwner: Owner | undefined;

      while (owners.length) {
        const current = owners.pop()!;

        if (current.identity === input.ownerId) {
          actualOwner = current;
          break;
        }

        owners.push(...current.children);
      }

      if (!actualOwner)
        throw new RenderFault("resume-progressive", "A route input allocation has no actual Owner");

      const waitingOwner = actualOwner.asyncBoundary?.owner;
      const waitingBoundary =
        waitingOwner &&
        state.progressiveController
          .asyncBoundaryHostRecords()
          .find((host) => host.boundary.ownerId === waitingOwner.identity);

      if (waitingOwner && !waitingBoundary)
        throw new RenderFault(
          "resume-progressive",
          "A pending route input names an unregistered boundary Owner",
        );

      const waitingBoundaryOwnerId =
        waitingBoundary?.selected === "loading" ? waitingBoundary.boundary.ownerId : undefined;

      return {
        id: input.id,
        responseIdentity: input.responseIdentity,
        componentId: input.componentId,
        ownerId: input.ownerId,
        slots: input.transfer.slots.map((slot) => ({
          name: slot.name,
          schema: { kind: slot.schema.kind, optional: slot.schema.optional },
          present: slot.present,
          defined: slot.value !== undefined,
        })),
        ...(waitingBoundaryOwnerId === undefined ? {} : { waitingBoundaryOwnerId }),
      };
    });

  return Object.freeze({
    closureBindings: authority.closureBindings,
    captureShell(shell: ServerProgressiveShell) {
      session.owner.assertActive();
      assertServerProgressiveShell(session.owner, shell);

      if (
        shellCaptured ||
        shellPrepared ||
        sealed ||
        completionPending ||
        shell.responseIdentity !== session.identity
      )
        throw new RenderFault(
          "resume-progressive",
          "The shell does not belong to this progressive response",
        );

      const nativeVisible = inspectServerOutput(
        session.owner,
        shell.output,
        state.progressiveController.registeredBoundaries(),
        state.progressiveController.registeredErrorBoundaries(),
      );

      if (
        nativeVisible.boundaryKeys.size !== shell.asyncBoundaries.length ||
        shell.asyncBoundaries.some((host) => !nativeVisible.boundaryKeys.has(host.boundary.key))
      )
        throw new RenderFault(
          "resume-progressive",
          "The shell inventory does not match its actual keyed output",
        );

      const actualAsyncBoundaries = reachableServerProgressiveAsyncBoundaries(
        session.owner,
        shell.output,
      );

      if (
        actualAsyncBoundaries.length !== shell.asyncBoundaries.length ||
        actualAsyncBoundaries.some((host, index) => {
          const supplied = shell.asyncBoundaries[index];

          return (
            !supplied ||
            supplied.boundary !== host.boundary ||
            supplied.parentOwnerId !== host.parentOwnerId ||
            supplied.loadingOwnerId !== host.loadingOwnerId ||
            supplied.contentOwnerId !== host.contentOwnerId ||
            supplied.selected !== host.selected
          );
        }) ||
        actualAsyncBoundaries.filter((host) => host.selected === "loading").length !==
          shell.boundaries.length ||
        shell.boundaries.some(
          (boundary) =>
            !actualAsyncBoundaries.some(
              (host) => host.boundary === boundary && host.selected === "loading",
            ),
        )
      )
        throw new RenderFault(
          "resume-progressive",
          "The shell selected-host inventory disagrees with its actual keyed ranges",
        );

      const shellHosts = boundaryHostsFor(shell.boundaries);
      const shellErrors = controller
        .registeredErrorBoundaries()
        .filter((registration) => nativeVisible.errorBoundaryKeys.has(registration.descriptor.key))
        .map((registration) => registration.state());
      const ownerByIdentity = actualOwnersByIdentity();
      const selectedOutputOwnerIds = [
        ...shell.asyncBoundaries.map((host) =>
          host.selected === "loading" ? host.loadingOwnerId : host.contentOwnerId,
        ),
        ...shellErrors.map((selection) =>
          selection.kind === "content" ? selection.contentOwnerId : selection.viewOwnerId,
        ),
      ];
      const selectedOutputOwners = selectedOutputOwnerIds.map((ownerId) => {
        const owner = ownerByIdentity.get(ownerId);

        if (!owner)
          throw new RenderFault(
            "resume-progressive",
            "A selected shell output has no actual Owner",
          );

        return owner;
      });
      const hiddenShellContentOwners = new Set(shellHosts.map((host) => host.contentOwnerId));
      const visibleRouteOwners = visibleRouteInstanceOwners(
        session.owner,
        authority.input,
        nativeVisible,
        hiddenShellContentOwners,
      );
      const visible = includeActualOutputOwners(session.owner, nativeVisible, [
        ...selectedOutputOwners,
        ...visibleRouteOwners,
      ]);
      const verifiedShellErrors = visibleErrorStates(visible);

      if (
        shellHosts.length !== shell.boundaryHosts.length ||
        shellHosts.some((host, index) => {
          const supplied = shell.boundaryHosts[index];

          return (
            !supplied ||
            supplied.boundary !== host.boundary ||
            supplied.loadingOwnerId !== host.loadingOwnerId ||
            supplied.contentOwnerId !== host.contentOwnerId
          );
        }) ||
        verifiedShellErrors.length !== shell.errorBoundaries.length ||
        verifiedShellErrors.some((entry, index) => {
          const supplied = shell.errorBoundaries[index];

          return (
            !supplied ||
            supplied.boundary !== entry.boundary ||
            supplied.kind !== entry.kind ||
            (entry.kind === "content" &&
              supplied.kind === "content" &&
              supplied.contentOwnerId !== entry.contentOwnerId) ||
            (entry.kind === "error" &&
              supplied.kind === "error" &&
              supplied.viewOwnerId !== entry.viewOwnerId)
          );
        })
      )
        throw new RenderFault(
          "resume-progressive",
          "The shell Owner sidecars disagree with actual keyed ranges",
        );

      const routeOwnerIds = new Set([
        authority.input.application.ownerId,
        ...authority.input.instances.map((instance) => instance.ownerId),
      ]);

      const shellOwners = new Map<Owner<RuntimeServices>, true>();
      const shellBoundaryOwnerIds = new Set(shell.boundaries.map((boundary) => boundary.ownerId));
      const visibleShellBoundaryOwnerIds = new Set(
        shell.asyncBoundaries.map((host) => host.boundary.ownerId),
      );

      for (const ownerId of routeOwnerIds) {
        const routeOwner = ownerByIdentity.get(ownerId);

        if (!routeOwner)
          throw new RenderFault(
            "resume-route",
            "A route input owner is absent from the actual response",
          );

        if (hasAdmittedWaitingBoundary(routeOwner, visibleShellBoundaryOwnerIds))
          shellOwners.set(routeOwner, true);
      }

      for (const owner of state.records.keys())
        if (visible.ownerIds.has(owner.identity)) {
          if (!hasAdmittedWaitingBoundary(owner, visibleShellBoundaryOwnerIds))
            throw new RenderFault(
              "resume-progressive",
              "A visible component input has no admitted async host",
            );

          shellOwners.set(owner, true);
        }

      const initialInputs = [...shellOwners.keys()].map(inputFor);
      const selectedComponents = [...state.records].filter(([owner]) =>
        visible.ownerIds.has(owner.identity),
      );
      const initialComponents = selectedComponents.map(([, record]) =>
        snapshotComponent(record, visible.ownerIds, visible.nativeRangeKeys),
      );
      const { input, root: capturedRoot } = createFilesystemResumeRoot(
        session,
        composition,
        initialInputs,
        initialComponents,
        shellBoundaryOwnerIds,
      );

      const root: RouteResumeGraphRootV1 = {
        ...capturedRoot,
        componentOutputs: Object.freeze(shellOutputs(selectedComponents, initialComponents)),
      };

      const shellEncoder = createRouteResumeGraphEncoderSession(
        root,
        session.owner.context,
        input.query,
      );

      encoderState.encoder = shellEncoder;
      const prepared = prepareRecordedResponseGraph(
        shellEncoder,
        state,
        {
          kind: "progressive-shell",
          root,
          output: shell.output,
          boundaries: shell.boundaries,
          boundaryHosts: shellHosts,
          asyncBoundaries: shell.asyncBoundaries,
          errorBoundaries: shellErrors,
        },
        selectedComponents.map(([, record]) => record),
      );
      const discardNative = prepared.native?.discard;
      const discardGraph = prepared.discard;

      shellPrepared = true;
      let settled = false;
      const nextComponentRecords = new Set(componentRecords);
      const nextAllocatedInputIds = new Set(allocatedInputIds);
      const nextExpectedBoundaries = new Set(expectedBoundaries);
      const nextTransferredErrorBoundaries = new Set(transferredErrorBoundaries);

      for (const record of initialComponents) nextComponentRecords.add(record.owner);
      for (const input of initialInputs) nextAllocatedInputIds.add(input.id);

      for (const boundary of shell.boundaries)
        nextExpectedBoundaries.add(boundaryIdentityFor(boundary));

      for (const boundary of shellErrors)
        nextTransferredErrorBoundaries.add(boundaryIdentityFor(boundary.boundary));

      const publication = prepareFramePublication(
        prepared,
        () => {
          session.owner.assertActive();

          if (settled || shellCaptured !== false || !shellPrepared)
            throw new RenderFault("resume-progressive", "The shell capture is no longer pending");
        },
        () => {
          componentRecords = nextComponentRecords;
          allocatedInputIds = nextAllocatedInputIds;
          expectedBoundaries = nextExpectedBoundaries;
          transferredErrorBoundaries = nextTransferredErrorBoundaries;
          shellPrepared = false;
          shellCaptured = true;
          settled = true;
        },
      );

      return {
        closureBindings: authority.closureBindings,
        ...(prepared.native ? { retired: prepared.native.retired } : {}),
        graphDelta: prepared.delta,
        inputAllocations: allocationsFor(initialInputs),
        boundaryHosts: shellHosts,
        asyncBoundaries: shell.asyncBoundaries,
        errorBoundaries: shellErrors,
        preparePublication() {
          return publication;
        },
        commit() {
          const seal = publication.seal;
          const publish = publication.publish;
          const notify = publication.notify;

          publication.recheck();

          const nativeCommit = seal?.();

          if (seal && !nativeCommit)
            throw new RenderFault("resume-source", "The native capture became stale");

          nativeCommit?.publish();
          publish();
          nativeCommit?.notifications.deliver();
          notify();
        },
        discard() {
          if (settled) return;

          settled = true;
          const failures: unknown[] = [];

          try {
            discardNative?.();
          } catch (reason) {
            failures.push(reason);
          }

          try {
            discardGraph();
          } catch (reason) {
            failures.push(reason);
          }

          try {
            if (encoderState.encoder === shellEncoder && !shellCaptured) shellPrepared = false;
          } catch (reason) {
            failures.push(reason);
          }

          if (failures.length === 1) throw failures[0];

          if (failures.length > 1)
            throw new AggregateError(failures, "Progressive shell discard failed", {
              cause: failures[0],
            });
        },
      };
    },

    captureBoundary(event: ServerProgressiveBoundaryEvent) {
      session.owner.assertActive();
      assertServerProgressiveBoundaryEvent(session.owner, event);

      if (
        !shellCaptured ||
        sealed ||
        completionPending ||
        event.responseIdentity !== session.identity
      )
        throw new RenderFault(
          "resume-progressive",
          "A boundary delta requires this open response capture",
        );

      const boundaryIdentity = boundaryIdentityFor(event.boundary);

      if (capturedBoundaries.has(boundaryIdentity) || pendingBoundaries.has(boundaryIdentity))
        throw new RenderFault(
          "resume-progressive",
          "A boundary terminal was captured more than once",
        );

      if (!expectedBoundaries.has(boundaryIdentity))
        throw new RenderFault(
          "resume-progressive",
          "A terminal was emitted for an undeclared boundary",
        );

      const registeredBoundaries = controller.registeredBoundaries();
      const registeredErrors = controller.registeredErrorBoundaries();

      if (event.outcome !== "fulfilled" && !event.errorView) {
        if (event.declaredBoundaries.length)
          throw new RenderFault(
            "resume-progressive",
            "A failed boundary without a view cannot introduce descendants",
          );

        if (event.outcome === "failed" && !Object.prototype.hasOwnProperty.call(event, "failure"))
          throw new RenderFault(
            "resume-progressive",
            "A failed terminal must retain its original failure value",
          );

        const prepared =
          event.outcome === "failed"
            ? encoderState.encoder!.prepare({
                kind: "progressive-boundary-failure",
                boundary: event.boundary,
                failure: projectServerError(event.failure),
              })
            : undefined;

        pendingBoundaries.set(boundaryIdentity, event);
        let settled = false;
        const nextPendingBoundaries = new Map(pendingBoundaries);
        const nextCapturedBoundaries = new Set(capturedBoundaries);

        nextPendingBoundaries.delete(boundaryIdentity);
        nextCapturedBoundaries.add(boundaryIdentity);

        const publication = prepareFramePublication(
          prepared,
          () => {
            session.owner.assertActive();

            if (settled || pendingBoundaries.get(boundaryIdentity) !== event)
              throw new RenderFault(
                "resume-progressive",
                "The boundary capture is no longer pending",
              );
          },
          () => {
            pendingBoundaries = nextPendingBoundaries;
            capturedBoundaries = nextCapturedBoundaries;
            settled = true;
          },
        );

        return {
          ...(prepared ? { graphDelta: prepared.delta } : {}),
          preparePublication() {
            return publication;
          },
          commit() {
            publication.recheck();
            publication.publish();
          },
          discard() {
            if (settled) return;

            prepared?.discard();
            pendingBoundaries.delete(boundaryIdentity);
            settled = true;
          },
        };
      }

      if (event.outcome !== "failed" && event.errorView)
        throw new RenderFault(
          "resume-progressive",
          "Only a genuine failed boundary can carry a selected error view",
        );

      const errorView = event.outcome === "failed" ? event.errorView : undefined;
      const output = (errorView ? errorView.output : event.output) as Rendered;

      if (
        errorView
          ? !Object.prototype.hasOwnProperty.call(errorView, "output")
          : !Object.prototype.hasOwnProperty.call(event, "output")
      )
        throw new RenderFault(
          "resume-progressive",
          "A rendered terminal requires its actual output",
        );

      if (errorView && !transferredErrorBoundaries.has(boundaryIdentityFor(errorView.boundary)))
        throw new RenderFault(
          "resume-progressive",
          "An error replacement targeted an error range that was never captured",
        );

      const nativeVisible = inspectServerOutput(
        session.owner,
        output,
        registeredBoundaries,
        registeredErrors,
      );
      const terminalDeclarations = errorView?.declaredBoundaries ?? event.declaredBoundaries;
      const suppliedAsyncBoundaries = errorView?.asyncBoundaries ?? event.asyncBoundaries;

      if (!suppliedAsyncBoundaries)
        throw new RenderFault(
          "resume-progressive",
          "A rendered terminal requires its selected async-host inventory",
        );

      const actualAsyncBoundaries = reachableServerProgressiveAsyncBoundaries(
        session.owner,
        output,
      );
      const suppliedAsyncByOwner = new Map(
        suppliedAsyncBoundaries.map((host) => [host.boundary.ownerId, host]),
      );

      if (
        nativeVisible.boundaryKeys.size !== actualAsyncBoundaries.length ||
        suppliedAsyncBoundaries.length !== actualAsyncBoundaries.length ||
        suppliedAsyncByOwner.size !== suppliedAsyncBoundaries.length ||
        actualAsyncBoundaries.some((host) => {
          const supplied = suppliedAsyncByOwner.get(host.boundary.ownerId);

          return (
            !nativeVisible.boundaryKeys.has(host.boundary.key) ||
            !supplied ||
            supplied.boundary !== host.boundary ||
            supplied.parentOwnerId !== host.parentOwnerId ||
            supplied.loadingOwnerId !== host.loadingOwnerId ||
            supplied.contentOwnerId !== host.contentOwnerId ||
            supplied.selected !== host.selected
          );
        })
      )
        throw new RenderFault(
          "resume-progressive",
          "A rendered terminal async-host inventory disagrees with its actual keyed ranges",
        );

      const declarationIds = new Set(terminalDeclarations.map(boundaryIdentityFor));
      const reachableNew = actualAsyncBoundaries
        .filter(
          (host) =>
            host.selected === "loading" &&
            !expectedBoundaries.has(boundaryIdentityFor(host.boundary)),
        )
        .map((host) => host.boundary);

      if (
        reachableNew.length !== declarationIds.size ||
        reachableNew.some((descriptor) => !declarationIds.has(boundaryIdentityFor(descriptor))) ||
        terminalDeclarations.some(
          (descriptor) =>
            !nativeVisible.boundaryKeys.has(descriptor.key) ||
            expectedBoundaries.has(boundaryIdentityFor(descriptor)),
        )
      )
        throw new RenderFault(
          "resume-progressive",
          "A rendered terminal boundary inventory disagrees with its actual output",
        );

      const boundaryHosts = boundaryHostsFor(terminalDeclarations);
      const registeredHosts = controller.registeredBoundaryHosts();
      const eventHost = registeredHosts.find((host) => host.boundary === event.boundary);

      if (event.outcome === "fulfilled" && !eventHost)
        throw new RenderFault(
          "resume-progressive",
          "A fulfilled terminal has no actual content Owner host",
        );

      const nativeErrorStates = registeredErrors
        .filter((registration) => nativeVisible.errorBoundaryKeys.has(registration.descriptor.key))
        .map((registration) => registration.state());
      const outputOwnerIds = [
        ...(event.outcome === "fulfilled" && eventHost ? [eventHost.contentOwnerId] : []),
        ...(errorView ? [errorView.viewOwnerId] : []),
        ...actualAsyncBoundaries.map((host) =>
          host.selected === "loading" ? host.loadingOwnerId : host.contentOwnerId,
        ),
        ...nativeErrorStates.map((selection) =>
          selection.kind === "content" ? selection.contentOwnerId : selection.viewOwnerId,
        ),
      ];
      const ownerByIdentity = actualOwnersByIdentity();
      const outputOwners = outputOwnerIds.map((ownerId) => {
        const owner = ownerByIdentity.get(ownerId);

        if (!owner)
          throw new RenderFault(
            "resume-progressive",
            "A selected terminal output has no actual Owner",
          );

        return owner;
      });
      const hiddenContentOwnerIds = new Set(
        actualAsyncBoundaries
          .filter((host) => host.selected === "loading")
          .map((host) => host.contentOwnerId),
      );
      const visibleRouteOwners = visibleRouteInstanceOwners(
        session.owner,
        authority.input,
        nativeVisible,
        hiddenContentOwnerIds,
      );
      const visible = includeActualOutputOwners(session.owner, nativeVisible, [
        ...outputOwners,
        ...visibleRouteOwners,
      ]);

      if (errorView) {
        const registration = registeredErrors.find(
          (entry) => entry.descriptor === errorView.boundary,
        );
        const selection = registration?.state();

        if (
          !selection ||
          selection.kind !== "error" ||
          selection.viewOwnerId !== errorView.viewOwnerId ||
          !visible.ownerIds.has(errorView.viewOwnerId)
        )
          throw new RenderFault(
            "resume-progressive",
            "An error replacement has no matching actual fallback Owner graph",
          );
      }

      const errorBoundaries = visibleErrorStates(visible).filter(
        (entry) =>
          (errorView && entry.boundary === errorView.boundary) ||
          !transferredErrorBoundaries.has(boundaryIdentityFor(entry.boundary)),
      );
      const componentOwners = [...state.records.entries()].filter(
        ([owner, record]) =>
          !componentRecords.has(record.owner) && visible.ownerIds.has(owner.identity),
      );
      const admittedBoundaryOwnerIds = new Set(
        controller
          .registeredBoundaries()
          .filter((boundary) => expectedBoundaries.has(boundaryIdentityFor(boundary)))
          .map((boundary) => boundary.ownerId),
      );

      admittedBoundaryOwnerIds.add(event.boundary.ownerId);
      for (const boundary of terminalDeclarations) admittedBoundaryOwnerIds.add(boundary.ownerId);
      for (const host of actualAsyncBoundaries) admittedBoundaryOwnerIds.add(host.boundary.ownerId);
      const inputOwners = new Map<Owner<RuntimeServices>, true>(
        componentOwners.map(([owner]) => [owner, true]),
      );

      if (event.outcome === "fulfilled")
        for (const instance of authority.input.instances) {
          const owner = ownerByIdentity.get(instance.ownerId);

          if (!owner)
            throw new RenderFault(
              "resume-progressive",
              "A route input owner is absent from the actual response",
            );

          if (hasAdmittedWaitingBoundary(owner, admittedBoundaryOwnerIds))
            inputOwners.set(owner, true);
        }

      const inputs = [...inputOwners.keys()].map(inputFor);
      const components = componentOwners.map(([, record]) =>
        snapshotComponent(record, visible.ownerIds, visible.nativeRangeKeys),
      );
      const structuralSources = structuralSourceAddendaForOutput(
        session.owner,
        visible.ownerIds,
        visible.nativeRangeKeys,
        componentRecords,
      );
      const newInputs = inputs.filter((input) => !allocatedInputIds.has(input.id));
      const graphEncoder = encoderState.encoder!;
      const prepared = prepareRecordedResponseGraph(
        graphEncoder,
        state,
        {
          kind: errorView ? "progressive-error-view" : "progressive-boundary-output",
          boundary: errorView?.boundary ?? event.boundary,
          ...(errorView ? { viewOwnerId: errorView.viewOwnerId } : {}),
          ...(errorView ? { failure: errorView.projectedFailure } : {}),
          output,
          components,
          ...(structuralSources.length ? { structuralSources } : {}),
          mappedInputs: inputs,
          boundaryHosts,
          asyncBoundaries: actualAsyncBoundaries,
          errorBoundaries,
        },
        componentOwners.map(([, record]) => record),
        newInputs,
      );
      const discardNative = prepared.native?.discard;
      const discardGraph = prepared.discard;

      pendingBoundaries.set(boundaryIdentity, event);
      let settled = false;
      const inputAllocations = allocationsFor(newInputs);
      const baseFrame = {
        boundaryHosts,
        asyncBoundaries: actualAsyncBoundaries,
        errorBoundaries,
      };
      const nextComponentRecords = new Set(componentRecords);
      const nextAllocatedInputIds = new Set(allocatedInputIds);
      const nextPendingBoundaries = new Map(pendingBoundaries);
      const nextCapturedBoundaries = new Set(capturedBoundaries);
      const nextExpectedBoundaries = new Set(expectedBoundaries);
      const nextTransferredErrorBoundaries = new Set(transferredErrorBoundaries);

      for (const [, record] of componentOwners) nextComponentRecords.add(record.owner);
      for (const input of newInputs) nextAllocatedInputIds.add(input.id);
      nextPendingBoundaries.delete(boundaryIdentity);
      nextCapturedBoundaries.add(boundaryIdentity);

      for (const child of terminalDeclarations)
        nextExpectedBoundaries.add(boundaryIdentityFor(child));

      for (const boundary of errorBoundaries)
        nextTransferredErrorBoundaries.add(boundaryIdentityFor(boundary.boundary));

      const publication = prepareFramePublication(
        prepared,
        () => {
          session.owner.assertActive();

          if (settled || pendingBoundaries.get(boundaryIdentity) !== event)
            throw new RenderFault(
              "resume-progressive",
              "The boundary capture is no longer pending",
            );
        },
        () => {
          componentRecords = nextComponentRecords;
          allocatedInputIds = nextAllocatedInputIds;
          pendingBoundaries = nextPendingBoundaries;
          capturedBoundaries = nextCapturedBoundaries;
          expectedBoundaries = nextExpectedBoundaries;
          transferredErrorBoundaries = nextTransferredErrorBoundaries;
          settled = true;
        },
      );

      return {
        ...(prepared.native ? { retired: prepared.native.retired } : {}),
        ...(errorView
          ? {
              errorView: {
                declaredBoundaries: errorView.declaredBoundaries,
                graphDelta: prepared.delta,
                inputAllocations,
                ...baseFrame,
              },
            }
          : {
              graphDelta: prepared.delta,
              inputAllocations,
              ...baseFrame,
            }),
        preparePublication() {
          return publication;
        },
        commit() {
          const seal = publication.seal;
          const publish = publication.publish;
          const notify = publication.notify;

          publication.recheck();

          const nativeCommit = seal?.();

          if (seal && !nativeCommit)
            throw new RenderFault("resume-source", "The native capture became stale");

          nativeCommit?.publish();
          publish();
          nativeCommit?.notifications.deliver();
          notify();
        },
        discard() {
          if (settled) return;

          settled = true;
          const failures: unknown[] = [];

          try {
            discardNative?.();
          } catch (reason) {
            failures.push(reason);
          }

          try {
            discardGraph();
          } catch (reason) {
            failures.push(reason);
          }

          try {
            if (pendingBoundaries.get(boundaryIdentity) === event)
              pendingBoundaries.delete(boundaryIdentity);
          } catch (reason) {
            failures.push(reason);
          }

          if (failures.length === 1) throw failures[0];

          if (failures.length > 1)
            throw new AggregateError(failures, "Progressive boundary discard failed", {
              cause: failures[0],
            });
        },
      };
    },

    prepareCompletion() {
      session.owner.assertActive();

      if (!shellCaptured || sealed || completionPending || !encoderState.encoder)
        throw new RenderFault(
          "resume-progressive",
          "The progressive capture cannot prepare completion in this state",
        );

      if (
        pendingBoundaries.size ||
        expectedBoundaries.size !== capturedBoundaries.size ||
        [...expectedBoundaries].some((identity) => !capturedBoundaries.has(identity))
      )
        throw new RenderFault(
          "resume-progressive",
          "The terminal stream did not close the actual boundary inventory",
        );

      completionPending = true;
      let prepared: ReturnType<RouteResumeGraphEncoderSession["prepare"]> | undefined;
      let settled = false;

      try {
        prepared = encoderState.encoder.prepare(undefined);
        const candidate = prepared;

        if (candidate.delta.objects.length !== 0 || candidate.delta.requiredTransfer !== undefined)
          throw new RenderFault(
            "resume-progressive",
            "Completion changed the actual response graph",
          );

        const publication = prepareFramePublication(
          candidate,
          () => {
            session.owner.assertActive();

            if (
              settled ||
              !completionPending ||
              sealed ||
              pendingBoundaries.size ||
              expectedBoundaries.size !== capturedBoundaries.size ||
              [...expectedBoundaries].some((identity) => !capturedBoundaries.has(identity))
            )
              throw new RenderFault(
                "resume-progressive",
                "The progressive completion is no longer pending",
              );
          },
          () => {
            sealed = true;
            completionPending = false;
            settled = true;
          },
        );

        return {
          objectCount: candidate.delta.objectStart,
          preparePublication() {
            return publication;
          },
          commit() {
            publication.recheck();
            publication.publish();
            publication.notify();
          },
          discard() {
            if (settled) return;

            settled = true;
            completionPending = false;
            candidate.discard();
          },
        };
      } catch (reason) {
        settled = true;
        completionPending = false;

        try {
          prepared?.discard();
        } catch (cleanup) {
          throw new AggregateError(
            [reason, cleanup],
            "Progressive completion preparation failed during cleanup",
            { cause: reason },
          );
        }

        throw reason;
      }
    },

    seal() {
      if (!shellCaptured || sealed || completionPending || !encoderState.encoder)
        throw new RenderFault(
          "resume-progressive",
          "The progressive capture cannot be sealed in this state",
        );

      if (
        pendingBoundaries.size ||
        expectedBoundaries.size !== capturedBoundaries.size ||
        [...expectedBoundaries].some((identity) => !capturedBoundaries.has(identity))
      )
        throw new RenderFault(
          "resume-progressive",
          "The terminal stream did not close the actual boundary inventory",
        );

      sealed = true;

      return encoderState.encoder.seal();
    },
  });
}

function shellOutputs(
  selected: readonly [Owner, PendingComponentRecord][],
  components: readonly ComponentResumeRecord[],
) {
  const items = new Map<string, StructuralItemResumeRecord>();

  for (const component of components) {
    for (const region of component.structuralRegions ?? []) {
      for (const item of region.items) {
        if (item.kind !== "component") continue;

        if (items.has(item.ownerId))
          throw new RenderFault("resume-route", "A shell component has two structural projections");

        items.set(item.ownerId, item);
      }
    }
  }

  return selected.map((pair) => {
    const row = snapshotRouteComponentOutput(pair);
    const item = items.get(row.ownerId);

    if (!item) return row;

    if (item.componentId !== row.componentId)
      throw new RenderFault("resume-route", "A structural projection changed component identity");

    return Object.freeze({ ...row, output: item.output });
  });
}

function snapshotRouteComponentOutput([owner, record]: [Owner, PendingComponentRecord]) {
  const settled = readServerComponentResult(owner);

  if (!settled)
    throw new RenderFault("resume-route", "A delivered component has no settled server output");

  return Object.freeze({
    ownerId: owner.identity,
    componentId: record.componentId,
    output: settled.output,
  });
}

function createFilesystemResumeRoot(
  session: ServerRenderSession,
  composition: FilesystemResumeComposition,
  mappedInputs: readonly RouteMappedInputsRecordV1[],
  components: readonly ComponentResumeRecord[],
  admittedBoundaryOwnerIds?: ReadonlySet<string>,
  compositionInput?: FilesystemResumeCompositionInput,
  structuralSources: readonly StructuralSourceAddendum[] = [],
): { readonly input: FilesystemResumeCompositionInput; readonly root: RouteResumeGraphRootV1 } {
  session.owner.assertActive();

  const authority = filesystemCompositions.get(composition);
  const state = serverSessions.get(session.owner.context);

  if (!authority || authority.session !== session || !state)
    throw new RenderFault("resume-route", "The composition belongs to another request session");

  if (
    !authority.closureBindings ||
    authority.closureBindings.buildIdentity !== authority.input.buildIdentity
  )
    throw new RenderFault(
      "resume-closure",
      "The filesystem composition has no admitted closure pair for its build",
    );

  const input = compositionInput ?? authority.input;
  const routeComponentIds = new Map([
    [input.application.ownerId, input.application.componentId] as const,
    ...input.instances.map((instance) => [instance.ownerId, instance.componentId] as const),
  ]);

  const mappingIds = new Set<string>();

  for (const mapping of mappedInputs) {
    const record = [...state.records.entries()].find(
      ([owner]) => owner.identity === mapping.ownerId,
    )?.[1];
    const expectedComponentId = record?.componentId ?? routeComponentIds.get(mapping.ownerId);

    if (
      !expectedComponentId ||
      expectedComponentId !== mapping.componentId ||
      mappingIds.has(mapping.id)
    )
      throw new RenderFault(
        "resume-route",
        "A route input mapping conflicts with its actual component or route role",
      );

    mappingIds.add(mapping.id);
  }

  for (const component of components)
    if (
      !mappedInputs.some(
        (mapping) =>
          mapping.ownerId === component.owner && mapping.componentId === component.componentId,
      )
    )
      throw new RenderFault(
        "resume-route",
        "A delivered continuation has no matching actual input mapping",
      );

  const owners = new Map<string, Owner>();
  const pending = [session.owner];

  while (pending.length) {
    const owner = pending.pop()!;

    if (owners.has(owner.identity))
      throw new RenderFault("resume-route", "A server route has duplicate owner identities");

    owners.set(owner.identity, owner);
    pending.push(...owner.children);
  }

  const structuralSourceOwners = new Set<string>();

  for (const addendum of structuralSources) {
    const sourceOwner = owners.get(addendum.sourceOwnerId);
    const sourceRecord = sourceOwner ? state.records.get(sourceOwner) : undefined;

    if (
      !sourceOwner ||
      !sourceRecord ||
      sourceRecord.componentId !== addendum.componentId ||
      sourceRecord.continuationId !== addendum.continuationId ||
      structuralSourceOwners.has(addendum.sourceOwnerId)
    )
      throw new RenderFault(
        "resume-structure",
        "A late structural source has no exact captured Owner and continuation",
      );

    structuralSourceOwners.add(addendum.sourceOwnerId);

    for (const region of addendum.structuralRegions) {
      const source = (state.structuralRegions.get(addendum.sourceOwnerId) ?? []).find(
        (candidate) =>
          candidate.owner.identity === region.ownerId &&
          candidate.slot === region.slot &&
          candidate.revision === region.revision,
      );
      const binding = source ? readStructuralSiteBinding(source.site, source.parent) : undefined;

      if (
        !source ||
        !binding ||
        source.sourceOwner !== sourceOwner ||
        region.sourceOwnerId !== addendum.sourceOwnerId ||
        region.continuationId !== addendum.continuationId ||
        region.parentOwnerId !== source.parent.identity ||
        !actualOwnerAncestryMatches(region.ancestry, source.parent) ||
        binding.componentId !== addendum.componentId ||
        !binding.continuationIds.includes(addendum.continuationId) ||
        source.segments !== region.segments ||
        (source.projectedEnvelope ?? source.envelope) !== region.output ||
        !region.items.every((item, index) => {
          const actual = source.items[index];

          return (
            actual !== undefined &&
            actual.keyId === item.keyId &&
            actual.owner.identity === item.ownerId &&
            actual.slot === item.slot &&
            (actual.logicalEnvelope ?? actual.output) === item.output
          );
        })
      )
        throw new RenderFault(
          "resume-structure",
          "A late structural region is not the exact selected Host source",
        );
    }

    for (const range of addendum.nativeRanges) {
      const actual = state.nativeRanges.get(addendum.sourceOwnerId)?.get(range.key);

      const sourceRangeOwner = owners.get(range.ownerId);

      if (
        !actual ||
        actual !== range ||
        !sourceRangeOwner ||
        range.parentOwnerId !== (sourceRangeOwner.parent?.identity ?? null) ||
        !actualOwnerAncestryMatches(range.ancestry, sourceRangeOwner.parent) ||
        !range.segments.length
      )
        throw new RenderFault(
          "resume-structure",
          "A late native range is not an exact Host-issued segment source",
        );
    }
  }

  for (const outlet of input.outlets) {
    const owner = owners.get(outlet.ownerId);

    if (!owner || outlet.key !== resumeNodeKey(owner, outlet.occurrence))
      throw new RenderFault(
        "resume-route",
        "A server route outlet has no actual keyed owner provenance",
      );
  }

  for (const instance of [input.application, ...input.instances])
    if (owners.get(instance.ownerId)?.parent?.identity !== (instance.parentOwnerId ?? undefined))
      throw new RenderFault(
        "resume-route",
        "A server route instance has conflicting owner ancestry",
      );

  const mappingFor = (ownerId: string, componentId: string): string | undefined => {
    const mapping = mappedInputs.find((record) => record.ownerId === ownerId);

    if (!mapping) return undefined;

    if (mapping.componentId !== componentId)
      throw new RenderFault(
        "resume-route",
        "A route occurrence has no matching compiled input mapping",
      );

    return mapping.id;
  };
  const applicationMappingId = mappingFor("root", input.application.componentId);

  if (!applicationMappingId)
    throw new RenderFault("resume-route", "The application root has no compiled input mapping");

  const instances = input.instances.map((instance) => {
    const mappedInputsId = mappingFor(instance.ownerId, instance.componentId);

    if (mappedInputsId) return { ...instance, mappedInputsId };

    const instanceOwner = owners.get(instance.ownerId);
    const waitingBoundaryOwner = instanceOwner?.asyncBoundary?.owner;

    if (
      !admittedBoundaryOwnerIds ||
      !waitingBoundaryOwner ||
      admittedBoundaryOwnerIds.has(waitingBoundaryOwner.identity)
    )
      throw new RenderFault(
        "resume-route",
        "A visible route occurrence has no compiled input mapping",
      );

    return { ...instance };
  });
  const root: RouteResumeGraphRootV1 = {
    kind: "filesystem-route-adoption",
    responseIdentity: session.identity,
    buildIdentity: input.buildIdentity,
    renderIdentity: input.renderIdentity,
    request: input.request,
    application: {
      ...input.application,
      mappedInputsId: applicationMappingId,
    },
    routeHost: input.routeHost,
    mappedInputs,
    routeNodes: input.routeNodes,
    outlets: input.outlets,
    instances,
    components,
    ...(structuralSources.length ? { structuralSources } : {}),
  };

  return { input, root };
}

/** @internal Bind the candidate's canonical mappings before generated capture reads. */
export function setRouteMappedInputsContext(
  owner: Owner,
  context: RouteMappedInputsRestoreContext,
): void {
  if (owner.parent || routeMappings.has(owner.context))
    throw new RenderFault(
      "resume-props",
      "Canonical route mappings require one unbound runtime root",
    );

  routeMappings.set(owner.context, context);

  owner.onRelease(() => routeMappings.delete(owner.context));
}

export interface NativeRangeSegmentReference {
  readonly ordinal: number;
  readonly key: string;
  readonly parentKey: string | null;
  readonly parentPath?: readonly (number | "content")[];
}

function actualOwnerAncestry(owner: Owner | null): readonly string[] {
  const ancestry: string[] = [];
  const owners = new Set<Owner>();
  const identities = new Set<string>();

  for (let current = owner; current; current = current.parent) {
    current.assertActive();

    if (owners.has(current) || identities.has(current.identity))
      throw new RenderFault("resume-structure", "An actual Owner ancestry contains a duplicate");

    owners.add(current);
    identities.add(current.identity);
    ancestry.push(current.identity);
  }

  ancestry.reverse();

  return Object.freeze(ancestry);
}

function actualOwnerAncestryMatches(actual: readonly string[], owner: Owner | null): boolean {
  const expected = actualOwnerAncestry(owner);

  return (
    actual.length === expected.length &&
    actual.every((identity, index) => identity === expected[index])
  );
}

type ServerRenderReference =
  | {
      readonly kind: "native";
      readonly owner: Owner;
      readonly nativeKind: "element" | "text";
      readonly key: string | undefined;
    }
  | {
      readonly kind: "native";
      readonly owner: Owner;
      readonly nativeKind: "child";
      readonly key: string | undefined;
      readonly segments?: readonly NativeRangeSegmentReference[];
    }
  | {
      readonly kind: "component";
      readonly owner: Owner;
      readonly slot: string;
      readonly output: Rendered;
      readonly instances: readonly Owner[];
    };

export interface ServerStructuralRegionItemInput {
  readonly keyId: string;
  readonly owner: Owner;
  readonly instance: ComponentInstance;
  readonly slot: string;
  /** Exact output inserted for this candidate; async items use their actual region-output envelope. */
  readonly output: Rendered;
}

interface ServerStructuralRegionSourceItem extends ServerStructuralRegionItemInput {
  readonly native?: ReturnType<typeof readStructuralNativeItem>;
  logicalEnvelope: ServerNode | undefined;
}

interface ServerStructuralRegionSource {
  readonly parent: Owner;
  readonly sourceOwner: Owner;
  readonly owner: Owner;
  readonly site: StructuralSiteBinding;
  readonly slot: string;
  readonly envelope: ServerNode;
  readonly items: readonly ServerStructuralRegionSourceItem[];
  projectedEnvelope: ServerNode | undefined;
  segments: readonly StructuralRegionSegmentRecord[] | undefined;
  revision: number;
}

const serverRenderReferences = new WeakMap<object, ServerRenderReference>();
const componentSlotRegions = new WeakMap<object, Owner>();
const serverStructuralRegions = new WeakMap<object, ServerStructuralRegionSource>();
const serverLogicalRangeReferences = new WeakMap<object, ServerNode>();

/** @internal Record only the envelope produced by an actual single component slot. */
export function recordRenderedComponentSlot(
  owner: Owner,
  slot: string,
  envelope: object,
  output: Rendered,
): void {
  owner.assertActive();

  const structural = serverRenderReferences.get(envelope);

  if (
    !structural ||
    structural.kind !== "native" ||
    structural.nativeKind !== "child" ||
    structural.owner.parent !== owner
  )
    throw new RenderFault(
      "resume-render",
      "A component slot requires its actual native region envelope",
    );

  componentSlotRegions.set(envelope, structural.owner);
  serverRenderReferences.set(envelope, {
    kind: "component",
    owner,
    slot,
    output,
    instances: Object.freeze([...structural.owner.children]),
  });
}

/** @internal Record a compiler-bound region from its real server Owners, instances, and output. */
export function recordServerStructuralRegion(
  parent: Owner,
  owner: Owner,
  site: StructuralSiteBinding,
  slot: string,
  items: readonly ServerStructuralRegionItemInput[],
  envelope: ServerNode,
): (owner: Owner, instance: ComponentInstance, output: Rendered) => void {
  parent.assertActive();
  owner.assertActive();

  const session = serverSessions.get(parent.context);

  if (
    !session ||
    owner.context !== parent.context ||
    owner.parent !== parent ||
    owner.identity !== `${parent.identity}/${slot}`
  )
    throw new RenderFault(
      "resume-structure",
      "A structural region has no exact active parent Owner",
    );

  const binding = readStructuralSiteBinding(site, parent);
  let sourceOwner: Owner | undefined;

  for (let ancestor: Owner | null = parent; ancestor; ancestor = ancestor.parent)
    if (ancestor === binding.sourceOwner) sourceOwner = ancestor;

  if (
    binding.parent !== parent ||
    binding.sourceOwner.context !== parent.context ||
    !sourceOwner ||
    !slot ||
    serverStructuralRegions.has(envelope)
  )
    throw new RenderFault(
      "resume-structure",
      "A structural region has no unique live compiler site binding",
    );

  const envelopeReference = serverRenderReferences.get(envelope);

  if (
    envelope.type !== "child" ||
    !envelopeReference ||
    envelopeReference.kind !== "native" ||
    envelopeReference.owner !== owner ||
    envelopeReference.nativeKind !== "child" ||
    envelopeReference.key !== resumeNodeKey(owner, slot) ||
    envelope.children.length !== items.length
  )
    throw new RenderFault(
      "resume-structure",
      "A structural region has no exact Host-issued output envelope",
    );

  const keyIds = new Set<string>();
  const ownerIds = new Set<string>();
  const awaitingCapture = new Map<Owner, ComponentInstance>();
  const sources = items.map((item, index): ServerStructuralRegionSourceItem => {
    const native = readStructuralNativeItem(item.instance);

    if (
      item.owner.context !== owner.context ||
      item.owner.parent !== owner ||
      item.owner.identity !== `${owner.identity}/${item.keyId}` ||
      item.instance.owner !== item.owner ||
      !item.keyId ||
      keyIds.has(item.keyId) ||
      ownerIds.has(item.owner.identity) ||
      typeof item.slot !== "string" ||
      !item.slot ||
      !Object.is(envelope.children[index], item.output)
    )
      throw new RenderFault(
        "resume-structure",
        "A structural item lost its actual keyed Owner, instance, or output position",
      );

    keyIds.add(item.keyId);
    ownerIds.add(item.owner.identity);

    if (native) {
      if (
        native.site !== site ||
        !binding.factorySlots.includes(native.factorySlot) ||
        native.slot !== item.slot
      )
        throw new RenderFault(
          "resume-structure",
          "A native structural item has no exact issued factory slot",
        );
    } else {
      const component = session.records.get(item.owner);

      // An async factory may reach its generated capture only after its first await.
      if (!component && item.instance.output instanceof Promise)
        awaitingCapture.set(item.owner, item.instance);
      else if (!component || component.owner !== item.owner.identity)
        throw new RenderFault(
          "resume-structure",
          "A component structural item has no actual captured component record",
        );
    }

    if (item.instance.output instanceof Promise) {
      const outputReference =
        typeof item.output === "object" && item.output !== null
          ? serverRenderReferences.get(item.output)
          : undefined;

      if (
        !outputReference ||
        outputReference.kind !== "native" ||
        outputReference.owner !== item.owner ||
        outputReference.nativeKind !== "child" ||
        outputReference.key !== resumeNodeKey(item.owner, "region-output")
      )
        throw new RenderFault(
          "resume-structure",
          "An asynchronous structural item has no actual region-output envelope",
        );
    } else if (!Object.is(item.instance.output, item.output)) {
      throw new RenderFault(
        "resume-structure",
        "A structural item output is not its actual component result",
      );
    }

    assertServerStructuralRenderedOutput(session, item.output);

    return {
      ...item,
      ...(native ? { native } : {}),
      logicalEnvelope: undefined,
    };
  });

  assertServerStructuralRenderedOutput(session, envelope);

  const source: ServerStructuralRegionSource = {
    parent,
    sourceOwner,
    owner,
    site,
    slot,
    envelope,
    items: Object.freeze(sources),
    projectedEnvelope: undefined,
    segments: undefined,
    revision: 0,
  };
  const sourceRegions = session.structuralRegions.get(binding.sourceOwner.identity) ?? [];

  sourceRegions.push(source);
  session.structuralRegions.set(binding.sourceOwner.identity, sourceRegions);
  serverStructuralRegions.set(envelope, source);

  owner.onRelease(() => {
    serverStructuralRegions.delete(envelope);

    if (source.projectedEnvelope) serverStructuralRegions.delete(source.projectedEnvelope);
  });

  binding.sourceOwner.onRelease(() => {
    const current = session.structuralRegions.get(binding.sourceOwner.identity);

    if (!current) return;

    const retained = current.filter((candidate) => candidate !== source);

    if (retained.length) session.structuralRegions.set(binding.sourceOwner.identity, retained);
    else session.structuralRegions.delete(binding.sourceOwner.identity);

    serverStructuralRegions.delete(envelope);

    if (source.projectedEnvelope) serverStructuralRegions.delete(source.projectedEnvelope);
  });

  return (itemOwner, instance, output) => {
    const pending = awaitingCapture.get(itemOwner);

    if (!pending) return;

    owner.assertActive();
    itemOwner.assertActive();

    const component = session.records.get(itemOwner);
    const settled = readServerComponentResult(itemOwner);

    if (
      pending !== instance ||
      instance.owner !== itemOwner ||
      itemOwner.parent !== owner ||
      serverSessions.get(itemOwner.context) !== session ||
      serverStructuralRegions.get(envelope) !== source ||
      !component ||
      component.owner !== itemOwner.identity ||
      !settled ||
      !Object.is(settled.output, output)
    )
      throw new RenderFault(
        "resume-structure",
        "A component structural item has no actual captured component record",
      );

    awaitingCapture.delete(itemOwner);
  };
}

function assertServerStructuralRenderedOutput(session: ServerSessionState, output: Rendered): void {
  const seen = new WeakSet<object>();
  const pending: unknown[] = [output];

  while (pending.length) {
    const value = pending.pop();

    if (
      value === null ||
      value === undefined ||
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean"
    )
      continue;

    if (Array.isArray(value)) {
      if (seen.has(value))
        throw new RenderFault(
          "resume-structure",
          "A structural output repeats or cycles a rendered array",
        );

      seen.add(value);

      for (const child of value) pending.push(child);

      continue;
    }

    if (typeof value !== "object" || seen.has(value))
      throw new RenderFault(
        "resume-structure",
        "A structural output contains an unsupported or repeated native value",
      );

    seen.add(value);

    const reference = serverRenderReference(value);

    if (!reference || reference.response !== session.identity)
      throw new RenderFault(
        "resume-structure",
        "A structural output contains an unissued server native object",
      );

    if (reference.kind === "component") {
      const node = value as ServerNode;

      if (node.type !== "child")
        throw new RenderFault(
          "resume-structure",
          "A structural component lost its actual child envelope",
        );

      pending.push(reference.output);

      continue;
    }

    const node = value as ServerNode;

    if (reference.nativeKind !== node.type || reference.key !== node.key)
      throw new RenderFault(
        "resume-structure",
        "A structural output changed its issued native address",
      );

    if (node.type !== "text") for (const child of node.children) pending.push(child);
  }
}

/** @internal Resolve framework provenance without interpreting ordinary object fields. */
export function serverRenderReference(
  value: object,
): (ServerRenderReference & { readonly response: string }) | undefined {
  const reference = serverRenderReferences.get(value);

  if (!reference) return undefined;

  reference.owner.assertActive();

  const session = serverSessions.get(reference.owner.context);

  if (!session)
    throw new RenderFault("resume-render", "A rendered reference has no active server response");

  return { ...reference, response: session.identity };
}

interface ServerOutputInventory {
  readonly boundaryKeys: ReadonlySet<string>;
  readonly errorBoundaryKeys: ReadonlySet<string>;
  readonly keyedRangeKeys: ReadonlySet<string>;
  readonly ownerIds: ReadonlySet<string>;
  readonly nativeRangeKeys: ReadonlySet<string>;
  readonly componentSlots: ReadonlySet<object>;
}

function inspectServerOutput(
  owner: Owner,
  output: Rendered,
  descriptors: readonly ServerProgressiveBoundaryDescriptor[],
  errorBoundaries: readonly {
    readonly descriptor: ServerProgressiveBoundaryDescriptor;
  }[] = serverProgressiveControllerFor(owner).registeredErrorBoundaries(),
): ServerOutputInventory {
  return walkServerOutput("capture", owner, output, descriptors, errorBoundaries);
}

// Discovery reads the current child arrays, which can still grow as async items settle.
// Only Hosting's delivery layout may issue physical segments or advance a region revision.
function discoverServerOutput(
  owner: Owner,
  output: Rendered,
  descriptors: readonly ServerProgressiveBoundaryDescriptor[],
  errorBoundaries: readonly {
    readonly descriptor: ServerProgressiveBoundaryDescriptor;
  }[] = serverProgressiveControllerFor(owner).registeredErrorBoundaries(),
): Pick<ServerOutputInventory, "boundaryKeys" | "errorBoundaryKeys" | "ownerIds"> {
  const { boundaryKeys, errorBoundaryKeys, ownerIds } = walkServerOutput(
    "discover",
    owner,
    output,
    descriptors,
    errorBoundaries,
  );

  return { boundaryKeys, errorBoundaryKeys, ownerIds };
}

function walkServerOutput(
  phase: "discover" | "capture",
  owner: Owner,
  output: Rendered,
  descriptors: readonly ServerProgressiveBoundaryDescriptor[],
  errorBoundaries: readonly {
    readonly descriptor: ServerProgressiveBoundaryDescriptor;
  }[],
): ServerOutputInventory {
  const session = serverSessions.get(owner.context);

  if (!session)
    throw new RenderFault("server-progressive", "The output has no active server response session");

  assertServerSessionDataBindingReady(session);

  const candidates = new Map<string, ServerProgressiveBoundaryDescriptor>();

  for (const descriptor of descriptors) {
    if (candidates.has(descriptor.key))
      throw new RenderFault(
        "server-progressive",
        "The response registered duplicate boundary keys",
      );

    candidates.set(descriptor.key, descriptor);
  }

  const errorCandidates = new Map<string, ServerProgressiveBoundaryDescriptor>();

  for (const registration of errorBoundaries) {
    const descriptor = registration.descriptor;

    if (candidates.has(descriptor.key) || errorCandidates.has(descriptor.key))
      throw new RenderFault(
        "server-progressive",
        "The response registered duplicate progressive range keys",
      );

    errorCandidates.set(descriptor.key, descriptor);
  }

  const boundaryKeys = new Set<string>();
  const errorBoundaryKeys = new Set<string>();
  const keyedRangeKeys = new Set<string>();
  const ownerIds = new Set<string>();
  const nativeRangeKeys = new Set<string>();
  const componentSlots = new Set<object>();
  const seen = new WeakSet<object>();
  const pending: unknown[] = [output];

  const includeOwner = (actual: Owner<RuntimeServices>): void => {
    if (actual.context !== owner.context)
      throw new RenderFault(
        "server-progressive",
        "A native output belongs to another server response",
      );

    for (let current: Owner<RuntimeServices> | null = actual; current; current = current.parent)
      ownerIds.add(current.identity);
  };

  while (pending.length) {
    const value = pending.pop();

    if (
      value === null ||
      value === undefined ||
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean"
    )
      continue;

    if (Array.isArray(value)) {
      if (seen.has(value))
        throw new RenderFault(
          "server-progressive",
          "A server output contains a repeated or cyclic array",
        );

      seen.add(value);
      for (const child of value) pending.push(child);
      continue;
    }

    if (typeof value !== "object")
      throw new RenderFault("server-progressive", "A server output contains an unsupported value");

    if (seen.has(value))
      throw new RenderFault(
        "server-progressive",
        "A server output repeats one native node instance",
      );

    seen.add(value);
    const reference = serverRenderReference(value);

    if (
      !reference ||
      reference.response !== session.identity ||
      serverSessions.get(reference.owner.context) !== session
    )
      throw new RenderFault(
        "server-progressive",
        "A server output contains a node without response provenance",
      );

    includeOwner(reference.owner);

    const structural = serverStructuralRegions.get(value);

    if (structural) {
      const binding = readStructuralSiteBinding(structural.site, structural.parent);
      const sourceRecord = session.records.get(structural.sourceOwner);
      const original = structural.envelope === value;
      const beforeLayout =
        phase === "discover" &&
        original &&
        structural.revision === 0 &&
        structural.segments === undefined &&
        structural.projectedEnvelope === undefined;

      if (
        structural.sourceOwner.context !== owner.context ||
        binding.sourceOwner !== structural.sourceOwner ||
        binding.parent !== structural.parent ||
        !sourceRecord ||
        sourceRecord.componentId !== binding.componentId ||
        !binding.continuationIds.includes(sourceRecord.continuationId) ||
        (!beforeLayout && (!structural.segments?.length || structural.revision < 1))
      )
        throw new RenderFault(
          "server-progressive",
          "A reachable structural region has no prepared actual source frame",
        );

      if (phase === "discover") {
        const envelope = structural.envelope;

        structural.owner.assertActive();

        if (
          !original ||
          envelope.type !== "child" ||
          structural.owner.parent !== structural.parent ||
          envelope.children.length !== structural.items.length ||
          !structural.items.every(
            (item, index) =>
              item.owner.parent === structural.owner &&
              Object.is(envelope.children[index], item.output),
          ) ||
          (reference.kind === "native"
            ? reference.owner !== structural.owner
            : reference.owner !== structural.parent ||
              reference.slot !== structural.slot ||
              reference.instances.length !== structural.items.length ||
              !structural.items.every((item, index) => reference.instances[index] === item.owner))
        )
          throw new RenderFault(
            "server-progressive",
            "A structural discovery lost its original Host envelope or item",
          );
      }

      includeOwner(structural.sourceOwner);
      includeOwner(structural.parent);
      includeOwner(structural.owner);

      for (const item of structural.items) {
        if (item.instance.owner !== item.owner)
          throw new RenderFault(
            "server-progressive",
            "A structural item lost its actual component Owner",
          );

        item.owner.assertActive();
        includeOwner(item.owner);

        if (item.logicalEnvelope) {
          const logicalReference = serverRenderReference(item.logicalEnvelope);

          if (
            !logicalReference ||
            logicalReference.kind !== "native" ||
            logicalReference.nativeKind !== "child" ||
            logicalReference.owner !== item.owner ||
            !logicalReference.key
          )
            throw new RenderFault(
              "server-progressive",
              "A structural item lost its actual Host-issued logical range",
            );

          nativeRangeKeys.add(logicalReference.key);
        }
      }

      if (structural.segments)
        for (const segment of structural.segments) {
          nativeRangeKeys.add(segment.key);
          nativeRangeKeys.add(segment.logicalKey);
        }
    }

    const logicalRange = serverLogicalRangeReferences.get(value);

    if (logicalRange) {
      const logicalReference = serverRenderReference(logicalRange);

      if (
        !logicalReference ||
        logicalReference.kind !== "native" ||
        logicalReference.nativeKind !== "child" ||
        !logicalReference.key
      )
        throw new RenderFault(
          "server-progressive",
          "A keyless native range lost its Host-issued logical address",
        );

      nativeRangeKeys.add(logicalReference.key);
      includeOwner(logicalReference.owner);
    }

    const node = value as ServerNode;

    if (reference.kind === "component") {
      if (node.type !== "child")
        throw new RenderFault(
          "server-progressive",
          "A component slot lost its native child envelope",
        );

      if (reference.slot.startsWith("component:")) componentSlots.add(node);

      for (const instance of reference.instances) includeOwner(instance);

      pending.push(reference.output);
      continue;
    }

    if (reference.nativeKind === "child" && reference.key && reference.segments?.length)
      nativeRangeKeys.add(reference.key);

    if (reference.nativeKind !== node.type || reference.key !== node.key)
      throw new RenderFault(
        "server-progressive",
        "A native output disagrees with its recorded provenance",
      );

    if (node.type === "text") continue;

    if (node.type !== "element" && node.type !== "child")
      throw new RenderFault("server-progressive", "A native output has an unsupported node type");

    if (node.type === "child" && node.key) {
      keyedRangeKeys.add(node.key);
      const descriptor = candidates.get(node.key);
      const errorDescriptor = errorCandidates.get(node.key);

      if (descriptor) {
        if (descriptor.ownerId !== reference.owner.identity || boundaryKeys.has(node.key))
          throw new RenderFault(
            "server-progressive",
            "A keyed output does not match one unique registered boundary",
          );

        boundaryKeys.add(node.key);
      }

      if (errorDescriptor) {
        if (errorDescriptor.ownerId !== reference.owner.identity || errorBoundaryKeys.has(node.key))
          throw new RenderFault(
            "server-progressive",
            "A keyed output does not match one unique registered error range",
          );

        errorBoundaryKeys.add(node.key);
      }
    }

    for (const child of node.children) pending.push(child);
  }

  return {
    boundaryKeys,
    errorBoundaryKeys,
    keyedRangeKeys,
    ownerIds,
    nativeRangeKeys,
    componentSlots,
  };
}

function serverOwnersByIdentity(root: Owner): Map<string, Owner> {
  const owners = new Map<string, Owner>();
  const pending = [root];

  while (pending.length) {
    const owner = pending.pop()!;

    if (owners.has(owner.identity))
      throw new RenderFault("resume-route", "A server route has duplicate owner identities");

    owners.set(owner.identity, owner);
    pending.push(...owner.children);
  }

  return owners;
}

function includeActualOutputOwners(
  root: Owner,
  inventory: ServerOutputInventory,
  selectedOwners: readonly Owner[],
): ServerOutputInventory {
  const owners = serverOwnersByIdentity(root);
  const ownerIds = new Set(inventory.ownerIds);

  for (const selected of selectedOwners) {
    if (
      selected.context !== root.context ||
      owners.get(selected.identity) !== selected ||
      selected.signal.aborted ||
      selected.state === "cleaning" ||
      selected.state === "destroyed"
    )
      throw new RenderFault(
        "server-progressive",
        "A selected native range has no live actual Owner",
      );

    for (let current: Owner | null = selected; current; current = current.parent)
      ownerIds.add(current.identity);
  }

  return { ...inventory, ownerIds };
}

function visibleRouteInstanceOwners(
  root: Owner,
  input: FilesystemResumeCompositionInput,
  inventory: ServerOutputInventory,
  hiddenOwnerIds: ReadonlySet<string>,
): readonly Owner[] {
  const owners = serverOwnersByIdentity(root);
  const routeNodes = new Map(input.routeNodes.map((route) => [route.routeNodeId, route]));
  const outlets = new Map(input.outlets.map((outlet) => [outlet.id, outlet]));
  const visible: Owner[] = [];

  for (const instance of input.instances) {
    if (
      hiddenOwnerIds.has(instance.ownerId) ||
      !inventory.keyedRangeKeys.has(instance.parentOutletId)
    )
      continue;

    const route = routeNodes.get(instance.routeNodeId);
    const outlet = outlets.get(instance.parentOutletId);

    if (
      !route ||
      !outlet ||
      outlet.key !== instance.parentOutletId ||
      route.parentOutletId !== instance.parentOutletId ||
      (route.contentOwnerId !== instance.ownerId && route.ownerId !== instance.ownerId) ||
      instance.output.kind !== "component-output" ||
      instance.output.ownerId !== instance.ownerId
    )
      throw new RenderFault(
        "resume-route",
        "A visible filesystem instance has no exact role and outlet provenance",
      );

    const owner = owners.get(instance.ownerId);

    if (!owner || owner.parent?.identity !== instance.parentOwnerId)
      throw new RenderFault(
        "resume-route",
        "A visible filesystem instance has another actual Owner",
      );

    visible.push(owner);
  }

  return visible;
}

function visiblePendingRouteInstanceOwnerIds(
  root: Owner,
  input: FilesystemResumeCompositionInput,
  inventory: ServerOutputInventory,
  pendingContentOwnerIds: ReadonlySet<string>,
): ReadonlySet<string> {
  const owners = serverOwnersByIdentity(root);
  const routeNodes = new Map(input.routeNodes.map((route) => [route.routeNodeId, route]));
  const pending = new Set<string>();

  for (const instance of input.instances) {
    if (
      !pendingContentOwnerIds.has(instance.ownerId) ||
      !inventory.keyedRangeKeys.has(instance.parentOutletId)
    )
      continue;

    const route = routeNodes.get(instance.routeNodeId);
    const outlet = input.outlets.find((entry) => entry.id === instance.parentOutletId);
    const owner = owners.get(instance.ownerId);

    if (
      !route ||
      route.contentOwnerId !== instance.ownerId ||
      route.parentOutletId !== instance.parentOutletId ||
      !outlet ||
      outlet.key !== instance.parentOutletId ||
      instance.output.kind !== "component-output" ||
      instance.output.ownerId !== instance.ownerId ||
      !owner ||
      owner.parent?.identity !== instance.parentOwnerId
    )
      throw new RenderFault(
        "resume-route",
        "A pending filesystem route instance has no exact host, role and outlet provenance",
      );

    pending.add(instance.ownerId);
  }

  return pending;
}

/** @internal Resolve actual progressive anchors from a genuine native output tree. */
export function reachableServerProgressiveBoundaries(
  owner: Owner,
  output: Rendered,
): readonly ServerProgressiveBoundaryDescriptor[] {
  const descriptors = serverProgressiveControllerFor(owner).registeredBoundaries();
  const inventory = discoverServerOutput(owner, output, descriptors);

  return Object.freeze(
    descriptors.filter((descriptor) => inventory.boundaryKeys.has(descriptor.key)),
  );
}

/** @internal Resolve only actual error ranges visible in a genuine native output tree. */
export function reachableServerProgressiveErrorBoundaries(
  owner: Owner,
  output: Rendered,
): readonly ServerProgressiveErrorBoundaryState[] {
  const controller = serverProgressiveControllerFor(owner);
  const registrations = controller.registeredErrorBoundaries();
  const inventory = discoverServerOutput(
    owner,
    output,
    controller.registeredBoundaries(),
    registrations,
  );

  return Object.freeze(
    registrations
      .filter((registration) => inventory.errorBoundaryKeys.has(registration.descriptor.key))
      .map((registration) => registration.state()),
  );
}

/** @internal Resolve actual runtime hosts for only the async anchors in one output tree. */
export function reachableServerProgressiveBoundaryHosts(
  owner: Owner,
  output: Rendered,
): readonly ServerProgressiveBoundaryHost[] {
  const controller = serverProgressiveControllerFor(owner);
  const inventory = discoverServerOutput(owner, output, controller.registeredBoundaries());
  const visible = new Set(inventory.boundaryKeys);

  return Object.freeze(
    controller.registeredBoundaryHosts().filter((host) => visible.has(host.boundary.key)),
  );
}

/** @internal Resolve every visible async range with its actual selected host state. */
export function reachableServerProgressiveAsyncBoundaries(
  owner: Owner,
  output: Rendered,
): readonly AsyncBoundaryHostRecordV1[] {
  const controller = serverProgressiveControllerFor(owner);
  const descriptors = controller.registeredBoundaries();
  const inventory = discoverServerOutput(owner, output, descriptors);
  const visible = new Set(inventory.boundaryKeys);
  const records = new Map(
    controller.asyncBoundaryHostRecords().map((record) => [record.boundary.ownerId, record]),
  );
  const result = descriptors.flatMap((descriptor) => {
    if (!visible.has(descriptor.key)) return [];

    const record = records.get(descriptor.ownerId);

    if (!record || record.boundary !== descriptor)
      throw new RenderFault(
        "server-progressive-shell",
        "A visible async range has no actual selected host state",
      );

    return [record];
  });

  return Object.freeze(result);
}

interface ServerRangeSegmentIssuance {
  readonly ordinal: number;
  readonly envelope: ServerNode;
  /** Nearest already-keyed actual native ancestor; undefined means the registered root/staging target. */
  readonly parent?: ServerNode;
  /** Exact actual-child path from parent to the physical parent. */
  readonly parentPath?: readonly (number | "content")[];
}

interface PendingServerNativeSegment extends ServerRangeSegmentIssuance {
  readonly source: object;
  readonly owner: Owner;
  readonly region?: ServerStructuralRegionSource;
  readonly itemKeyId: string | null;
  readonly logicalKey: string;
  readonly kind: "item" | "range" | "empty";
  readonly order: number;
  readonly depth: number;
}

interface ServerStructuralOutputProjectionState {
  readonly output: Rendered;
  readonly segmentKeys: ReadonlySet<string>;
  readonly segmentsByRange: ReadonlyMap<object, readonly PendingServerNativeSegment[]>;
  readonly regionOutputs: ReadonlyMap<ServerStructuralRegionSource, ServerNode>;
  readonly regionSources: ReadonlySet<ServerStructuralRegionSource>;
  readonly expectedSegments: readonly NativeRangeSegmentReference[];
  finalized: boolean;
  validated: boolean;
}

export interface ServerStructuralOutputProjection {
  readonly source: Rendered;
  readonly output: Rendered;
  readonly segmentKeys: readonly string[];
}

const serverStructuralOutputProjections = new WeakMap<
  object,
  ServerStructuralOutputProjectionState
>();

/** @internal Attach only ranges issued by Host for one actual logical child range. */
function recordServerNativeRangeSegments(
  source: ServerNode,
  issued: readonly ServerRangeSegmentIssuance[],
): readonly NativeRangeSegmentReference[] {
  const sourceReference = serverRenderReferences.get(source);

  if (
    !sourceReference ||
    sourceReference.kind !== "native" ||
    sourceReference.nativeKind !== "child"
  )
    throw new RenderFault(
      "resume-structure",
      "A segmented output has no actual child-range source",
    );

  if (!issued.length)
    throw new RenderFault(
      "resume-structure",
      "A segmented output requires at least one actual segment",
    );

  const response = serverRenderReference(source);

  if (!response)
    throw new RenderFault("resume-structure", "A segmented output has no active response identity");

  const seenKeys = new Set<string>();
  const segments = issued.map((entry, index): NativeRangeSegmentReference => {
    const outputReference = serverRenderReference(entry.envelope);
    const parentReference = entry.parent ? serverRenderReference(entry.parent) : undefined;
    const parentPath = entry.parentPath;

    if (
      entry.ordinal !== index ||
      !outputReference ||
      outputReference.kind !== "native" ||
      outputReference.nativeKind !== "child" ||
      outputReference.owner !== sourceReference.owner ||
      !outputReference.key ||
      outputReference.response !== response.response ||
      seenKeys.has(outputReference.key) ||
      (entry.parent &&
        (!parentReference || parentReference.response !== response.response || !entry.parent.key))
    )
      throw new RenderFault(
        "resume-structure",
        "A segment address has no exact actual parent or logical range Owner",
      );

    if (parentPath?.some((part) => part !== "content" && (!Number.isSafeInteger(part) || part < 0)))
      throw new RenderFault("resume-structure", "A segment parent path is invalid");

    seenKeys.add(outputReference.key);

    return Object.freeze({
      ordinal: entry.ordinal,
      key: outputReference.key,
      parentKey: entry.parent?.key ?? null,
      ...(parentPath?.length ? { parentPath: Object.freeze([...parentPath]) } : {}),
    });
  });

  const frozen = Object.freeze(segments);

  serverRenderReferences.set(source, { ...sourceReference, segments: frozen });

  return frozen;
}

/** @internal Attach parser-derived physical paths to this exact Host-issued projection. */
function nearestCapturedStructuralSourceOwner(
  session: ServerSessionState,
  owner: Owner,
): Owner | undefined {
  for (let current: Owner | null = owner; current; current = current.parent)
    if (session.records.has(current)) return current;

  return undefined;
}

function finalizeServerStructuralOutput(projection: ServerStructuralOutputProjection): void {
  const state = serverStructuralOutputProjections.get(projection);

  if (!state || state.finalized)
    throw new RenderFault(
      "resume-structure",
      "A structural output projection has no unique Host preparation",
    );

  const expectedByKey = new Map(state.expectedSegments.map((segment) => [segment.key, segment]));

  if (
    expectedByKey.size !== state.segmentKeys.size ||
    [...state.segmentKeys].some((key) => !expectedByKey.has(key))
  )
    throw new RenderFault(
      "resume-structure",
      "A structural output projection lost its expected segment addresses",
    );

  const keyedNodes = serverOutputNodesByKey(state.output);

  for (const segment of state.expectedSegments)
    if (segment.parentKey !== null && !keyedNodes.has(segment.parentKey))
      throw new RenderFault(
        "resume-structure",
        "An expected segment parent is absent from the Host-issued output projection",
      );

  for (const [rangeSource, pending] of state.segmentsByRange) {
    const ordered = [...pending].sort((left, right) => left.ordinal - right.ordinal);
    const issued = ordered.map((entry): ServerRangeSegmentIssuance => {
      const key = entry.envelope.key;
      const expected = key === undefined ? undefined : expectedByKey.get(key);

      if (!expected || !key)
        throw new RenderFault(
          "resume-structure",
          "A Host-issued segment has no expected output address",
        );

      const parent = expected.parentKey === null ? undefined : keyedNodes.get(expected.parentKey);

      if (expected.parentKey !== null && !parent)
        throw new RenderFault(
          "resume-structure",
          "A Host-issued segment lost its actual keyed parent",
        );

      return {
        ordinal: entry.ordinal,
        envelope: entry.envelope,
        ...(parent ? { parent } : {}),
        ...(expected.parentPath?.length ? { parentPath: expected.parentPath } : {}),
      };
    });

    const sourceNode =
      typeof rangeSource === "object" && rangeSource !== null
        ? (rangeSource as ServerNode)
        : undefined;
    const sourceReference = sourceNode ? serverRenderReferences.get(sourceNode) : undefined;

    if (sourceReference?.kind === "native" && sourceReference.nativeKind === "child") {
      const references = recordServerNativeRangeSegments(sourceNode!, issued);
      const sourceKey = sourceNode!.key;

      if (sourceKey) {
        if (ordered.some((entry) => entry.logicalKey !== sourceKey))
          throw new RenderFault(
            "resume-structure",
            "A physical segment does not match its actual logical range key",
          );

        const projectedNode = keyedNodes.get(sourceKey);

        if (projectedNode && projectedNode !== sourceNode) {
          const projectedReference = serverRenderReferences.get(projectedNode);

          if (projectedReference?.kind === "native" && projectedReference.nativeKind === "child")
            recordServerNativeRangeSegments(projectedNode, issued);
        }

        if (!ordered.some((entry) => entry.region)) {
          const session = serverSessions.get(sourceReference.owner.context);
          const sourceOwner = session
            ? nearestCapturedStructuralSourceOwner(session, sourceReference.owner)
            : undefined;

          if (session && sourceOwner) {
            const sourceRanges = session.nativeRanges.get(sourceOwner.identity) ?? new Map();
            const parentOwner = sourceReference.owner.parent;

            sourceRanges.set(
              sourceKey,
              Object.freeze({
                ownerId: sourceReference.owner.identity,
                parentOwnerId: parentOwner?.identity ?? null,
                ancestry: actualOwnerAncestry(parentOwner),
                key: sourceKey,
                segments: references,
              }),
            );
            session.nativeRanges.set(sourceOwner.identity, sourceRanges);
          }
        }
      }
    } else if (sourceReference?.kind === "component" && ordered.length > 1) {
      throw new RenderFault(
        "resume-structure",
        "An authored component slot cannot be split into physical segments",
      );
    }
  }

  for (const source of state.regionSources) {
    source.segments = undefined;

    const output = state.regionOutputs.get(source) ?? source.envelope;

    source.projectedEnvelope = output;
    serverStructuralRegions.set(output, source);
  }

  for (const pending of state.segmentsByRange.values())
    for (const entry of pending) {
      if (!entry.region) continue;

      const expected = expectedByKey.get(entry.envelope.key!);

      if (!expected)
        throw new RenderFault(
          "resume-structure",
          "A structural region segment has no expected output path",
        );

      const segmentRecord: StructuralRegionSegmentRecord = Object.freeze({
        ordinal: entry.ordinal,
        order: entry.order,
        depth: entry.depth,
        key: entry.envelope.key!,
        parentKey: expected.parentKey,
        ...(expected.parentPath?.length ? { parentPath: expected.parentPath } : {}),
        ownerId: entry.owner.identity,
        logicalKey: entry.logicalKey,
        itemKeyId: entry.itemKeyId,
        kind: entry.kind,
      });
      const segments = entry.region.segments ?? [];

      entry.region.segments = Object.freeze([...segments, segmentRecord]);
    }

  for (const source of state.regionSources) {
    if (!source.segments?.length)
      throw new RenderFault(
        "resume-structure",
        "A structural region has no issued segment or empty insertion range",
      );

    source.segments = Object.freeze(
      [...source.segments].sort(
        (left, right) =>
          left.order - right.order || left.depth - right.depth || left.ordinal - right.ordinal,
      ),
    );
    source.revision++;
  }

  state.finalized = true;
}

/** @internal Verify HTML parsing preserved the Host-issued physical segment paths. */
export function completeServerStructuralOutput(
  projection: ServerStructuralOutputProjection,
  parsedSegments: readonly {
    readonly key: string;
    readonly parentKey: string | null;
    readonly parentPath?: readonly (number | "content")[];
  }[],
): void {
  const state = serverStructuralOutputProjections.get(projection);

  if (!state || !state.finalized || state.validated)
    throw new RenderFault(
      "resume-structure",
      "A parsed structural output has no unique prepared Host plan",
    );

  const parsedByKey = new Map<string, (typeof parsedSegments)[number]>();

  for (const segment of parsedSegments) {
    if (!segment.key || parsedByKey.has(segment.key))
      throw new RenderFault(
        "resume-structure",
        "A strict parsed segment projection has duplicate addresses",
      );

    parsedByKey.set(segment.key, segment);
  }

  const expectedByKey = new Map(state.expectedSegments.map((segment) => [segment.key, segment]));

  if (
    parsedByKey.size !== expectedByKey.size ||
    [...expectedByKey.keys()].some((key) => !parsedByKey.has(key))
  )
    throw new RenderFault(
      "resume-structure",
      "The strict parsed output changed the Host-issued segment addresses",
    );

  const logicalRangesByKey = new Map<
    string,
    { readonly logicalKey: string; readonly ordinal: number }
  >();

  for (const pending of state.segmentsByRange.values())
    for (const segment of pending) {
      const key = segment.envelope.key;

      if (!key || logicalRangesByKey.has(key))
        throw new RenderFault(
          "resume-structure",
          "The Host segment plan has duplicate or missing logical range sources",
        );

      logicalRangesByKey.set(key, { logicalKey: segment.logicalKey, ordinal: segment.ordinal });
    }

  if (logicalRangesByKey.size !== expectedByKey.size)
    throw new RenderFault(
      "resume-structure",
      "The Host segment plan lost its actual logical range sources",
    );

  const observedOrdinals = new Map<string, number>();

  for (const segment of parsedSegments) {
    const planned = logicalRangesByKey.get(segment.key);

    if (!planned)
      throw new RenderFault(
        "resume-structure",
        "A parsed segment has no actual Host logical range source",
      );

    const ordinal = observedOrdinals.get(planned.logicalKey) ?? 0;

    observedOrdinals.set(planned.logicalKey, ordinal + 1);

    if (ordinal !== planned.ordinal)
      throw new RenderFault(
        "resume-structure",
        "HTML parsing changed the actual sibling order of a logical range",
      );
  }

  for (const [key, expected] of expectedByKey) {
    const parsed = parsedByKey.get(key)!;

    if (
      parsed.parentKey !== expected.parentKey ||
      parsed.parentPath?.length !== expected.parentPath?.length ||
      parsed.parentPath?.some((part, index) => part !== expected.parentPath?.[index])
    )
      throw new RenderFault(
        "resume-structure",
        "HTML parsing changed an actual segment parent or path",
      );
  }

  state.validated = true;
  serverStructuralOutputProjections.delete(projection);

  const session = findServerStructuralOutputSession(projection.source);

  if (
    session &&
    !session.progressiveEnabled &&
    session.rootOutputSet &&
    Object.is(session.rootOutput, projection.source)
  )
    bufferedLayouts.set(session, state);
}

// Only the complete document that Hosting parsed can supply slot ranges for capture.
const bufferedLayouts = new WeakMap<ServerSessionState, ServerStructuralOutputProjectionState>();

function bufferedSlotOutputs(
  session: ServerSessionState,
  slots: ReadonlySet<object>,
  selected: ReadonlySet<Owner>,
) {
  const layout = bufferedLayouts.get(session);
  const ranges = new Map<string, NativeLayoutRangeResumeRecord[]>();
  const views = new Map<object, Rendered>();
  const segments = new Map(layout?.expectedSegments.map((entry) => [entry.key, entry]));

  for (const source of slots) {
    const slot = serverRenderReferences.get(source);
    const pending = layout?.segmentsByRange.get(source);

    if (!layout?.validated || !pending || slot?.kind !== "component")
      throw new RenderFault("resume-route", "A buffered slot has no selected parsed output");

    const item = slot.instances[0];
    const region = item?.parent;
    const parent = nearestCapturedStructuralSourceOwner(session, slot.owner);
    const part = pending[0];
    const outer = part?.envelope;
    const projected = outer && serverRenderReferences.get(outer);

    if (
      !item ||
      componentSlotRegions.get(source) !== region ||
      !region ||
      !parent ||
      !("type" in source) ||
      source.type !== "child" ||
      !("children" in source) ||
      !Array.isArray(source.children) ||
      source.children.length !== 1 ||
      !Object.is(source.children[0], slot.output) ||
      !selected.has(parent) ||
      !selected.has(item) ||
      slot.instances.length !== 1 ||
      region.parent !== slot.owner ||
      region.context !== session.owner.context ||
      region.identity !== slot.owner.identity + "/" + slot.slot ||
      !part ||
      pending.length !== 1 ||
      part.source !== source ||
      part.ordinal !== 0 ||
      !outer ||
      outer.type !== "child" ||
      outer === source ||
      outer.key !== resumeNodeKey(region, slot.slot) ||
      part.logicalKey !== outer.key ||
      projected?.kind !== "component" ||
      projected.owner !== slot.owner ||
      projected.slot !== slot.slot ||
      projected.instances !== slot.instances
    )
      throw new RenderFault("resume-route", "A buffered slot has no exact parsed region");

    slot.owner.assertActive();
    region.assertActive();

    const settled = readServerComponentResult(item);
    const segment = segments.get(outer.key);

    if (!settled || !segment || segment.ordinal !== 0)
      throw new RenderFault("resume-route", "A buffered slot lost its selected output");

    if (settled.asynchronous) {
      const inner = slot.output;
      const reference =
        typeof inner === "object" && inner !== null ? serverRenderReferences.get(inner) : undefined;

      const physical =
        typeof inner === "object" && inner !== null ? layout.segmentsByRange.get(inner) : undefined;

      if (
        reference?.kind !== "native" ||
        reference.owner !== item ||
        physical?.length !== 1 ||
        outer.children.length !== 1 ||
        outer.children[0] !== physical[0]?.envelope ||
        physical[0]?.envelope.key !== reference.key ||
        reference.nativeKind !== "child" ||
        reference.key !== resumeNodeKey(item, "region-output") ||
        !inner ||
        typeof inner !== "object" ||
        !("type" in inner) ||
        inner.type !== "child" ||
        inner.children.length !== 1 ||
        !Object.is(inner.children[0], settled.output)
      )
        throw new RenderFault("resume-route", "A buffered async slot lost its settled child");
    } else if (!Object.is(slot.output, settled.output))
      throw new RenderFault("resume-route", "A buffered slot lost its synchronous result");

    const owned = ranges.get(parent.identity) ?? [];

    owned.push(
      Object.freeze({
        ownerId: region.identity,
        parentOwnerId: slot.owner.identity,
        ancestry: actualOwnerAncestry(slot.owner),
        key: outer.key,
        segments: Object.freeze([segment]),
      }),
    );
    ranges.set(parent.identity, owned);

    // Only the component-output view gets the parsed envelope. A lexical capture of
    // the original JSX value keeps the ordinary render-reference and its child.
    views.set(source, recordNativeOutput(region, outer));
  }

  const visiting = new Set<object>();
  const project = (value: Rendered): Rendered => {
    if (!slots.size || value === null || typeof value !== "object") return value;
    if (views.has(value)) return views.get(value);
    if (!Array.isArray(value)) return value;

    if (visiting.has(value))
      throw new RenderFault("resume-route", "A buffered slot output contains a cycle");

    visiting.add(value);

    const items: Rendered[] = [];
    let changed = false;

    items.length = value.length;

    for (let i = 0; i < value.length; i++) {
      const field = Object.getOwnPropertyDescriptor(value, String(i));

      if (!field) continue;

      if (!("value" in field))
        throw new RenderFault("resume-route", "A buffered slot array requires data elements");

      const item = project(field.value);

      items[i] = item;
      if (!Object.is(item, field.value)) changed = true;
    }

    visiting.delete(value);

    const result = changed ? items : value;

    views.set(value, result);

    return result;
  };

  return { ranges, project };
}

function serverOutputNodesByKey(output: Rendered): Map<string, ServerNode> {
  const result = new Map<string, ServerNode>();
  const pending: unknown[] = [output];
  const seen = new WeakSet<object>();

  while (pending.length) {
    const value = pending.pop();

    if (Array.isArray(value)) {
      if (seen.has(value))
        throw new RenderFault("resume-structure", "A projected server output repeats an array");

      seen.add(value);

      for (const child of value) pending.push(child);

      continue;
    }

    if (typeof value !== "object" || value === null || seen.has(value)) continue;

    seen.add(value);

    const reference = serverRenderReference(value);

    if (!reference) continue;

    const node = value as ServerNode;

    if (node.key) {
      const existing = result.get(node.key);

      if (existing && existing !== node)
        throw new RenderFault("resume-structure", "A projected output repeats one native address");

      result.set(node.key, node);
    }

    if (reference.kind === "component") pending.push(reference.output);
    else if (node.type !== "text") for (const child of node.children) pending.push(child);
  }

  return result;
}

const serverHtmlNamespace = "http://www.w3.org/1999/xhtml";

interface ServerLayoutRangeInfo {
  readonly owner: Owner;
  readonly node?: ServerNode;
  readonly region?: ServerStructuralRegionSource;
  readonly itemKeyId: string | null;
  readonly logicalKey?: string;
  readonly kind: "item" | "range";
  readonly revision: number;
  readonly occurrence: number;
}

function serverTableContext(node: ServerNode): NativeTableContext {
  if (node.type !== "element" || (node.namespace ?? serverHtmlNamespace) !== serverHtmlNamespace)
    return "other";

  switch (node.tag.toLowerCase()) {
    case "table":
      return "table";
    case "thead":
      return "thead";
    case "tbody":
      return "tbody";
    case "tfoot":
      return "tfoot";
    case "tr":
      return "tr";
    case "colgroup":
      return "colgroup";
    default:
      return "other";
  }
}

function serverTableElementClassification(
  node: Extract<ServerNode, { readonly type: "element" }>,
): NativeTableElementClassification | undefined {
  if ((node.namespace ?? serverHtmlNamespace) !== serverHtmlNamespace) return undefined;

  const name = node.tag.toLowerCase();

  if (name === "script" || name === "style" || name === "template") return "script-supporting";

  if (name === "input" && typeof node.attributes.type === "string") {
    const type = node.attributes.type.replace(/[A-Z]/gu, (character) =>
      String.fromCharCode(character.charCodeAt(0) + 0x20),
    );

    if (type === "hidden") return "hidden-input";
  }

  return undefined;
}

/** @internal Prepare authenticated ServerNode placement without changing authored child arrays. */
export function prepareServerStructuralOutput(output: Rendered): ServerStructuralOutputProjection {
  const session = findServerStructuralOutputSession(output);
  const rangeInfo = new Map<object, ServerLayoutRangeInfo>();
  const leafOutput = new Map<object, Rendered>();
  const segmentsByRange = new Map<object, PendingServerNativeSegment[]>();
  const regionOutputs = new Map<ServerStructuralRegionSource, ServerNode>();
  const regionSources = new Set<ServerStructuralRegionSource>();
  const segmentKeys = new Set<string>();
  let rangeOccurrence = 0;
  let segmentOrder = 0;
  let layoutOccurrence = 0;

  const projectValue = (
    value: unknown,
    context: NativeTableContext,
    ownerHint: Owner,
    inheritedRegion?: {
      readonly source: ServerStructuralRegionSource;
      readonly itemKeyId: string;
      readonly logicalItemRoot?: boolean;
    },
  ): NativeLayoutPart[] => {
    if (value === null || value === undefined || typeof value === "boolean") return [];

    if (typeof value === "string" || typeof value === "number") {
      const text = serverText(ownerHint, () => value);

      leafOutput.set(text, text);

      return [{ kind: "text", source: text, value: text.value }];
    }

    if (Array.isArray(value))
      return value.flatMap((child) => projectValue(child, context, ownerHint, inheritedRegion));

    if (typeof value !== "object")
      throw new RenderFault("render-value", "A function cannot be native server output");

    const reference = serverRenderReference(value);

    if (!reference) return [{ kind: "opaque", source: value }];

    const node = value as ServerNode;

    if (reference.kind === "component" && node.type !== "child")
      throw new RenderFault(
        "resume-structure",
        "An actual component reference lost its native child envelope",
      );

    if (node.type === "text") {
      leafOutput.set(node, node);

      return [{ kind: "text", source: node, value: node.value }];
    }

    if (node.type === "element") {
      const childRegion = inheritedRegion?.logicalItemRoot
        ? { ...inheritedRegion, logicalItemRoot: false }
        : inheritedRegion;
      const children = projectChildren(
        node.children,
        serverTableContext(node),
        reference.owner,
        childRegion,
      );
      const projected =
        children.length === node.children.length &&
        children.every((child, index) => Object.is(child, node.children[index]))
          ? node
          : cloneServerOutputNode(node, children);

      leafOutput.set(node, projected);

      return [
        {
          kind: "element",
          source: node,
          name: node.tag,
          namespace: node.namespace ?? serverHtmlNamespace,
          ...(serverTableElementClassification(node)
            ? { classification: serverTableElementClassification(node) }
            : {}),
        },
      ];
    }

    const structural = serverStructuralRegions.get(node);

    if (structural) {
      const binding = readStructuralSiteBinding(structural.site, structural.parent);
      const sourceRecord = session?.records.get(structural.sourceOwner);
      const validRegionReference =
        reference.kind === "native"
          ? reference.owner === structural.owner
          : reference.owner === structural.parent &&
            reference.slot === structural.slot &&
            reference.instances.length === structural.items.length &&
            structural.items.every((item) => reference.instances.includes(item.owner));

      if (
        structural.envelope !== node ||
        !validRegionReference ||
        !session ||
        structural.sourceOwner.context !== session.owner.context ||
        binding.sourceOwner !== structural.sourceOwner ||
        binding.parent !== structural.parent ||
        !sourceRecord ||
        sourceRecord.componentId !== binding.componentId ||
        !binding.continuationIds.includes(sourceRecord.continuationId)
      )
        throw new RenderFault(
          "resume-structure",
          "A structural region has no exact reachable source frame and continuation",
        );

      regionSources.add(structural);

      const itemParts = structural.items.map((item): NativeLayoutPart => {
        const logicalEnvelope =
          item.logicalEnvelope ??
          serverChild(item.owner, () => [item.output], "native-layout/logical-item/" + item.keyId);

        item.logicalEnvelope = logicalEnvelope;
        rangeInfo.set(logicalEnvelope, {
          owner: item.owner,
          node: logicalEnvelope,
          region: structural,
          itemKeyId: item.keyId,
          logicalKey: logicalEnvelope.key,
          kind: "item",
          revision: structural.revision,
          occurrence: rangeOccurrence++,
        });

        const parts = projectValue(logicalEnvelope, context, item.owner, {
          source: structural,
          itemKeyId: item.keyId,
          logicalItemRoot: true,
        });

        if (parts.length !== 1 || parts[0]?.kind !== "range")
          throw new RenderFault(
            "resume-structure",
            "A logical item envelope did not produce one actual range source",
          );

        return parts[0];
      });

      rangeInfo.set(node, {
        owner: structural.owner,
        node,
        region: structural,
        itemKeyId: null,
        logicalKey: node.key,
        kind: "range",
        revision: structural.revision,
        occurrence: rangeOccurrence++,
      });

      return [
        {
          kind: "range",
          source: node,
          revision: structural.revision,
          parts: itemParts,
        },
      ];
    }

    const existingRange = rangeInfo.get(node);

    if (
      !existingRange &&
      !node.key &&
      reference.kind === "component" &&
      (inheritedRegion || context !== "other")
    )
      throw new RenderFault(
        "resume-structure",
        "An unkeyed component slot has no actual logical range address",
      );

    if (
      !existingRange &&
      !node.key &&
      reference.kind === "native" &&
      (inheritedRegion || context !== "other")
    ) {
      const occurrence = rangeOccurrence++;
      const logicalRange = serverChild(
        reference.owner,
        () => node.children,
        "native-layout/logical-range/" + String(occurrence),
      );
      const region = inheritedRegion
        ? { source: inheritedRegion.source, itemKeyId: inheritedRegion.itemKeyId }
        : undefined;

      rangeInfo.set(logicalRange, {
        owner: reference.owner,
        node: logicalRange,
        ...(region ?? { itemKeyId: null }),
        logicalKey: logicalRange.key,
        kind: inheritedRegion?.logicalItemRoot ? "item" : "range",
        revision: 0,
        occurrence,
      });
      serverLogicalRangeReferences.set(node, logicalRange);
      const childRegion = inheritedRegion?.logicalItemRoot
        ? { ...inheritedRegion, logicalItemRoot: false }
        : inheritedRegion;

      return projectValue(logicalRange, context, reference.owner, childRegion);
    }

    const range = existingRange ?? {
      owner: reference.owner,
      node,
      ...(inheritedRegion
        ? { region: inheritedRegion.source, itemKeyId: inheritedRegion.itemKeyId }
        : { itemKeyId: null }),
      logicalKey: node.key,
      kind: inheritedRegion?.logicalItemRoot ? ("item" as const) : ("range" as const),
      revision: 0,
      occurrence: rangeOccurrence++,
    };

    if (!existingRange) rangeInfo.set(node, range);

    const childRegion = inheritedRegion?.logicalItemRoot
      ? { ...inheritedRegion, logicalItemRoot: false }
      : inheritedRegion;

    const childParts = node.children.flatMap((child) =>
      projectValue(child, context, reference.owner, childRegion),
    );

    planTableLayout(context, childParts);

    return [
      {
        kind: "range",
        source: node,
        revision: range.revision,
        parts: childParts,
      },
    ];
  };

  const projectChildren = (
    values: readonly Rendered[],
    context: NativeTableContext,
    owner: Owner,
    inheritedRegion?: {
      readonly source: ServerStructuralRegionSource;
      readonly itemKeyId: string;
      readonly logicalItemRoot?: boolean;
    },
  ): readonly Rendered[] => {
    const parts = values.flatMap((value) => projectValue(value, context, owner, inheritedRegion));
    const plan = planTableLayout(context, parts);

    const emitSequence = (
      parent: object | null,
      groupToken: (typeof plan.groups)[number]["token"] | null,
    ): { readonly order: number; readonly output: Rendered }[] => {
      const events: {
        readonly order: number;
        readonly source: object;
        readonly kind: "leaf" | "range" | "empty";
        readonly placement?: (typeof plan.placements)[number];
        readonly range?: (typeof plan.ranges)[number];
      }[] = [];

      for (const placement of plan.placements) {
        const finalRange = placement.rangePath.at(-1) ?? null;

        if (placement.groupToken === groupToken && finalRange === parent)
          events.push({
            order: placement.order,
            source: placement.part.source,
            kind: "leaf",
            placement,
          });
      }

      for (const range of plan.ranges) {
        if (range.parent !== parent) continue;

        const segment = range.segments.find((candidate) => candidate.groupToken === groupToken);

        if (segment) {
          events.push({
            order:
              plan.placements.find(
                (placement) =>
                  placement.part.source === segment.first && placement.groupToken === groupToken,
              )?.order ?? range.order,
            source: range.source,
            kind: "range",
            range,
          });
        } else if (range.emptyPosition?.groupToken === groupToken) {
          events.push({
            order: range.emptyPosition.order,
            source: range.source,
            kind: "empty",
            range,
          });
        }
      }

      events.sort((left, right) => left.order - right.order);

      return events.map((event) => {
        if (event.kind === "leaf") {
          const output = leafOutput.get(event.source);

          if (output === undefined)
            throw new RenderFault(
              "resume-structure",
              "A native layout plan lost its actual ServerNode source",
            );

          return { order: event.order, output };
        }

        const range = event.range!;
        const rangeSource = rangeInfo.get(range.source);

        if (!rangeSource)
          throw new RenderFault(
            "resume-structure",
            "A native layout range has no actual Host or component source",
          );

        const matchingSegment = range.segments.find(
          (candidate) => candidate.groupToken === groupToken,
        );
        const ordinal = event.kind === "empty" ? 0 : matchingSegment?.ordinal;

        if (ordinal === undefined)
          throw new RenderFault(
            "resume-structure",
            "A nonempty native range has no planned physical segment",
          );

        const children = emitSequence(range.source, groupToken).map((child) => child.output);
        const originalReference = rangeSource.node
          ? serverRenderReferences.get(rangeSource.node)
          : undefined;
        const preserveExistingKey =
          rangeSource.node?.key !== undefined &&
          range.segments.length <= 1 &&
          (originalReference?.kind === "native" || originalReference?.kind === "component");
        let envelope: ServerNode;

        if (preserveExistingKey) {
          envelope = cloneServerOutputNode(rangeSource.node!, children);
        } else if (
          rangeSource.node &&
          !rangeSource.region &&
          range.segments.length === 1 &&
          !range.emptyPosition
        ) {
          envelope = cloneServerOutputNode(rangeSource.node, children);
        } else {
          const occurrenceBase =
            rangeSource.itemKeyId !== null
              ? "native-layout/item/" +
                rangeSource.itemKeyId +
                (rangeSource.kind === "item" ? "" : "/range/" + String(rangeSource.occurrence))
              : rangeSource.region
                ? "native-layout/region/" +
                  rangeSource.region.slot +
                  "/range/" +
                  String(rangeSource.occurrence)
                : "native-layout/range/" + String(rangeSource.occurrence);
          const occurrence = occurrenceBase + "/segment/" + String(ordinal);

          envelope = serverChild(rangeSource.owner, () => Object.freeze([...children]), occurrence);
        }

        const needsSegment =
          Boolean(rangeSource.region) ||
          rangeSource.kind === "item" ||
          rangeSource.node?.key !== undefined ||
          range.segments.length > 1 ||
          Boolean(range.emptyPosition);

        if (!needsSegment) return { order: event.order, output: envelope };

        if (!envelope.key)
          throw new RenderFault(
            "resume-structure",
            "A structural native segment has no actual response-scoped address",
          );

        const itemLogicalKey =
          rangeSource.region && rangeSource.itemKeyId !== null
            ? rangeSource.region.items.find((item) => item.keyId === rangeSource.itemKeyId)
                ?.logicalEnvelope?.key
            : undefined;
        const logicalKey = rangeSource.logicalKey ?? rangeSource.node?.key ?? itemLogicalKey;

        if (!logicalKey)
          throw new RenderFault(
            "resume-structure",
            "A physical segment has no actual logical range identity",
          );

        const segment: PendingServerNativeSegment = {
          source: range.source,
          owner: rangeSource.owner,
          ...(rangeSource.region ? { region: rangeSource.region } : {}),
          itemKeyId: rangeSource.itemKeyId,
          logicalKey,
          kind: event.kind === "empty" ? "empty" : rangeSource.kind,
          order: segmentOrder++,
          depth: range.depth,
          ordinal,
          envelope,
        };
        const existing = segmentsByRange.get(range.source) ?? [];

        existing.push(segment);
        segmentsByRange.set(range.source, existing);

        if (segment.region) {
          regionSources.add(segment.region);

          if (rangeSource.node && serverStructuralRegions.has(rangeSource.node)) {
            regionOutputs.set(
              segment.region,
              range.segments.length <= 1 ? envelope : rangeSource.node,
            );
          }
        }

        if (!envelope.key || segmentKeys.has(envelope.key))
          throw new RenderFault(
            "resume-structure",
            "A prepared native segment has a duplicate or missing address",
          );

        segmentKeys.add(envelope.key);

        return { order: event.order, output: envelope };
      });
    };

    const rootEvents: { readonly order: number; readonly output: Rendered }[] = emitSequence(
      null,
      null,
    );

    for (const group of plan.groups) {
      const placements = group.placements;
      const order = Math.min(...placements.map((placement) => placement.order));
      const children = emitSequence(null, group.token)
        .sort((left, right) => left.order - right.order)
        .map((child) => child.output);
      const groupOccurrence =
        "native-layout/" +
        String(layoutOccurrence++) +
        "/" +
        group.token.kind +
        "/" +
        String(group.token.ordinal);
      const wrapper = serverElement(
        owner,
        group.token.kind,
        {},
        Object.freeze(children),
        serverHtmlNamespace,
        groupOccurrence,
      );

      rootEvents.push({ order, output: wrapper });
    }

    rootEvents.sort((left, right) => left.order - right.order);

    return Object.freeze(rootEvents.map((event) => event.output));
  };

  const projectTopLevel = (value: unknown): readonly Rendered[] => {
    if (!session) {
      if (Array.isArray(value)) return Object.freeze([...value]) as readonly Rendered[];

      return Object.freeze([value as Rendered]);
    }

    const values = Array.isArray(value) ? value : [value as Rendered];

    return projectChildren(values, "other", session.owner);
  };

  const projected = projectTopLevel(output);
  const projectedOutput = Array.isArray(output)
    ? projected
    : projected.length === 1
      ? projected[0]!
      : projected;
  const targets = [...segmentsByRange.values()].flatMap((pending) =>
    pending.map((segment) => {
      if (!segment.envelope.key)
        throw new RenderFault(
          "resume-structure",
          "A Host-issued structural segment has no response-scoped address",
        );

      return { key: segment.envelope.key, ordinal: segment.ordinal };
    }),
  );
  const expectedSegments = expectedServerStructuralPaths(projectedOutput, targets);
  const projection: ServerStructuralOutputProjection = Object.freeze({
    source: output,
    output: projectedOutput,
    segmentKeys: Object.freeze([...segmentKeys]),
  });
  const state: ServerStructuralOutputProjectionState = {
    output: projectedOutput,
    segmentKeys,
    segmentsByRange,
    regionOutputs,
    regionSources,
    expectedSegments,
    finalized: false,
    validated: false,
  };

  serverStructuralOutputProjections.set(projection, state);
  finalizeServerStructuralOutput(projection);

  return projection;
}

function cloneServerOutputNode(node: ServerNode, children: readonly Rendered[]): ServerNode {
  const reference = serverRenderReferences.get(node);

  if (!reference || node.type === "text")
    throw new RenderFault(
      "resume-structure",
      "A projected native element or range has no actual Host reference",
    );

  const projected: ServerNode =
    node.type === "element"
      ? { ...node, children: Object.freeze([...children]) }
      : { ...node, children: Object.freeze([...children]) };

  serverRenderReferences.set(
    projected,
    reference.kind === "component" ? { ...reference, output: projected.children } : reference,
  );

  const region = serverStructuralRegions.get(node);

  if (region) serverStructuralRegions.set(projected, region);

  return projected;
}

function findServerStructuralOutputSession(value: unknown): ServerSessionState | undefined {
  const seen = new WeakSet<object>();
  const pending: unknown[] = [value];

  while (pending.length) {
    const current = pending.pop();

    if (Array.isArray(current)) {
      if (seen.has(current)) continue;
      seen.add(current);
      for (const child of current) pending.push(child);
      continue;
    }

    if (typeof current !== "object" || current === null || seen.has(current)) continue;
    seen.add(current);
    const reference = serverRenderReference(current);

    if (!reference) continue;

    const session = serverSessions.get(reference.owner.context);

    if (session) return session;

    if (reference.kind === "component") pending.push(reference.output);
    else {
      const node = current as ServerNode;

      if (node.type !== "text") for (const child of node.children) pending.push(child);
    }
  }

  return undefined;
}

interface ServerOutputPathContainer {
  readonly parentKey: string | null;
  readonly parentPath: readonly (number | "content")[];
  index: number;
  previousText: boolean;
}

function expectedServerStructuralPaths(
  output: Rendered,
  targets: readonly { readonly key: string; readonly ordinal: number }[],
): readonly NativeRangeSegmentReference[] {
  const expected = new Map(targets.map((target) => [target.key, target.ordinal]));
  const found = new Map<string, NativeRangeSegmentReference>();

  if (expected.size !== targets.length)
    throw new RenderFault(
      "resume-structure",
      "A Host output projection issued duplicate segment addresses",
    );

  const record = (key: string | undefined, container: ServerOutputPathContainer): void => {
    if (!key || !expected.has(key)) return;

    if (found.has(key))
      throw new RenderFault(
        "resume-structure",
        "A Host segment address occurs more than once in its output projection",
      );

    found.set(
      key,
      Object.freeze({
        key,
        ordinal: expected.get(key)!,
        parentKey: container.parentKey,
        ...(container.parentPath.length
          ? { parentPath: Object.freeze([...container.parentPath]) }
          : {}),
      }),
    );
  };

  const appendText = (container: ServerOutputPathContainer, value: string): void => {
    if (!value) return;

    if (!container.previousText) container.index++;

    container.previousText = true;
  };

  const appendComment = (container: ServerOutputPathContainer): void => {
    container.index++;
    container.previousText = false;
  };

  const visit = (value: unknown, container: ServerOutputPathContainer): void => {
    if (value === null || value === undefined || typeof value === "boolean") return;

    if (typeof value === "string" || typeof value === "number") {
      appendText(container, String(value));

      return;
    }

    if (Array.isArray(value)) {
      for (const child of value) visit(child, container);

      return;
    }

    if (typeof value !== "object")
      throw new RenderFault(
        "resume-structure",
        "A Host output path contains an unsupported rendered value",
      );

    const reference = serverRenderReference(value);

    if (!reference)
      throw new RenderFault(
        "resume-structure",
        "A Host output path contains an unissued native object",
      );

    const node = value as ServerNode;

    if (reference.kind === "component" && node.type !== "child")
      throw new RenderFault(
        "resume-structure",
        "A component output lost its actual child envelope",
      );

    if (node.type === "text") {
      if (node.key) {
        record(node.key, container);
        appendComment(container);
        appendText(container, node.value);
        appendComment(container);
      } else appendText(container, node.value);

      return;
    }

    if (node.type === "child") {
      if (!node.key) {
        for (const child of node.children) visit(child, container);

        return;
      }

      record(node.key, container);
      appendComment(container);

      const range: ServerOutputPathContainer = {
        parentKey: node.key,
        parentPath: [],
        index: 0,
        previousText: false,
      };

      for (const child of node.children) visit(child, range);

      container.index += range.index;
      container.previousText = false;
      appendComment(container);

      return;
    }

    const index = container.index;

    container.index++;
    container.previousText = false;
    const childParentKey = node.key ?? container.parentKey;
    const childParentPath = node.key ? [] : [...container.parentPath, index];

    if (
      (node.namespace ?? serverHtmlNamespace) === serverHtmlNamespace &&
      node.tag.toLowerCase() === "template"
    ) {
      const content: ServerOutputPathContainer = {
        parentKey: childParentKey,
        parentPath: [...childParentPath, "content"],
        index: 0,
        previousText: false,
      };

      for (const child of node.children) visit(child, content);

      return;
    }

    const children: ServerOutputPathContainer = {
      parentKey: childParentKey,
      parentPath: childParentPath,
      index: 0,
      previousText: false,
    };

    for (const child of node.children) visit(child, children);
  };

  visit(output, {
    parentKey: null,
    parentPath: [],
    index: 0,
    previousText: false,
  });

  if (found.size !== expected.size)
    throw new RenderFault(
      "resume-structure",
      "A Host output projection omitted an issued segment address",
    );

  return Object.freeze(targets.map((target) => found.get(target.key)!));
}

function recordNativeOutput<T extends ServerNode>(owner: Owner, node: T): T {
  const reference: ServerRenderReference =
    node.type === "child"
      ? { kind: "native", owner, nativeKind: "child", key: node.key }
      : { kind: "native", owner, nativeKind: node.type, key: node.key };

  serverRenderReferences.set(node, reference);

  return node;
}

/** @internal Original checked source-call location; its fields do not issue authority. */
export type ResumeSourceUse = CheckedResumeSourceUse;

/** @internal Actual client construction joined to its compiler-recorded use. */
export interface ActualResumeSource {
  readonly owner: Owner;
  readonly use: ResumeSourceUse;
  readonly actual: object;
  readonly reactive?: ActualReactiveConstruction;
  readonly query?: ActualQueryPreparationSnapshot;
  readonly feed?: ActualFeedPreparation;
  readonly channel?: ActualChannelPreparation;
}

const resumeSources = new WeakMap<object, ActualResumeSource>();
const ownerResumeSources = new WeakMap<Owner, ReadonlyMap<string, ActualResumeSource>>();
const ownerPerformedResumeSources = new WeakMap<Owner, readonly ActualResumeSource[]>();

declare const resumeBindingBridgeBrand: unique symbol;

/** @internal Opaque identity for one compiler-issued lexical binding activation. */
export interface ResumeBindingBridge {
  readonly [resumeBindingBridgeBrand]: true;
}

const resumeBindingBridges = new WeakMap<
  ResumeBindingBridge,
  {
    readonly owner: Owner;
    readonly token: object;
    readonly read: () => unknown;
    readonly write?: (value: unknown) => void;
  }
>();

/** @internal Retain lazy access to an authored binding without evaluating it. */
export function createResumeBindingBridge(
  owner: Owner,
  read: () => unknown,
  write?: (value: unknown) => void,
): ResumeBindingBridge {
  owner.assertActive();

  const bridge = Object.freeze({}) as ResumeBindingBridge;

  resumeBindingBridges.set(bridge, {
    owner,
    token: Object.freeze({}),
    read,
    ...(write ? { write } : {}),
  });

  return bridge;
}

/** @internal Capture one performed metadata call at its original lexical site. */
export interface MetadataResumeCaptureDescriptor {
  readonly occurrence: string;
  readonly captureBindings?: () => readonly {
    readonly bindingId: string;
    readonly bridge: ResumeBindingBridge;
    readonly sourceUseId?: string;
    readonly sourceComponentId?: string;
    readonly sourceUseAlias?: "awaited" | "base-feed" | "projected-feed" | "channel";
  }[];
  readonly expected?: { readonly rank: number; readonly nativeSlot: string };
}

/** @internal Optional compiler-issued information for one actual source call. */
export interface ResumeSourceCaptureDescriptor {
  readonly metadata?: MetadataResumeCaptureDescriptor;
  readonly feedProjection?: {
    readonly baseUseId: string;
    readonly baseComponentId: string;
    readonly policyKind: "reduce";
    readonly policyFields: readonly ["initial"];
    readonly stepField: "step";
    readonly policy: unknown;
    readonly captureBindingIds: readonly string[];
    readonly captureBindings: () => readonly {
      readonly bindingId: string;
      readonly bridge: ResumeBindingBridge;
    }[];
  };
  readonly derived?: {
    readonly readCompute: () => Function;
    readonly captureBindings: () => readonly {
      readonly bindingId: string;
      readonly bridge: ResumeBindingBridge;
      readonly sourceUseId?: string;
      readonly sourceComponentId?: string;
      readonly sourceUseAlias?: "awaited" | "base-feed" | "projected-feed" | "channel";
    }[];
  };
  readonly expectedSource?: { readonly nativeSlot: string };
}

interface PerformedMetadataResumeCall {
  readonly source: ActualResumeSource;
  readonly call: MetadataSourceCall;
  readonly descriptor: MetadataResumeCaptureDescriptor;
}

interface PerformedDerivedResumeCall {
  readonly source: ActualResumeSource;
  readonly receipt: ActualReactiveConstruction;
  readonly compute: Function;
  readonly descriptor: NonNullable<ResumeSourceCaptureDescriptor["derived"]>;
}
const performedDerivedResumeCalls = new WeakMap<object, PerformedDerivedResumeCall>();
const performedMetadataResumeCalls = new WeakMap<object, PerformedMetadataResumeCall>();
const receiverMetadataSlots = new WeakMap<
  Owner,
  ReadonlyMap<string, PerformedMetadataResumeCall>
>();
const receiverReactiveSlots = new WeakMap<Owner, ReadonlyMap<string, ActualResumeSource>>();

interface ValidatedRouteReactiveSources {
  readonly candidate: import("./resume.ts").ResumePreparationCandidate;
  readonly image: object;
  readonly sources: ReadonlyMap<string, ActualResumeSource>;
  readonly guard: () => boolean;
  committed: boolean;
}

const candidateReactiveAssociations = new WeakMap<object, Set<ValidatedRouteReactiveSources>>();
const validatedRouteReactiveSources = new WeakMap<
  object,
  Map<object, ValidatedRouteReactiveSources>
>();

interface PreparedSourceCaptureLink {
  readonly owner: Owner;
  readonly candidate: import("./resume.ts").ResumePreparationCandidate;
  readonly capture: ResumeCapture;
  readonly captureId: string;
  readonly slot: string;
  readonly useId: string;
  readonly componentId: string;
  readonly kind: "state" | "derived";
  readonly projection: "accessor" | "native";
  readonly source: ActualResumeSource;
  readonly retire: () => void;
  pending: boolean;
  sidecar?: object;
  association?: ValidatedRouteReactiveSources;
}
const preparedSourceCaptureLinks = new WeakMap<ResumeCapture, PreparedSourceCaptureLink>();
const preparedSourceCapturesByOwner = new WeakMap<Owner, Set<PreparedSourceCaptureLink>>();

interface MetadataResumeSnapshotBinding {
  readonly bindingId: string;
  readonly captureId: string;
  sourceSlot?: string;
  sourceProjection?: "accessor" | "native";
  sourceUseAlias?: "base-feed" | "projected-feed" | "channel";
  sourceOwnerId?: string;
  sourceConsumerOwnerId?: string;
  sourceUseId?: string;
  sourceComponentId?: string;
}

interface MetadataResumeSnapshotRow {
  readonly occurrence: string;
  readonly rank: number;
  nativeSlot: string;
  readonly input:
    | { readonly kind: "fixed"; readonly captureId: string }
    | { readonly kind: "reader" };
  readonly bindings: readonly MetadataResumeSnapshotBinding[];
}

type SourceCallSnapshotRow =
  | {
      readonly useId: string;
      readonly componentId: string;
      readonly argumentCount: number;
      nativeSlot: string;
      readonly kind: "state";
      readonly initial: unknown;
    }
  | {
      readonly useId: string;
      readonly componentId: string;
      readonly argumentCount: number;
      nativeSlot: string;
      readonly kind: "derived";
      readonly bindings: readonly {
        readonly bindingId: string;
        readonly captureId: string;
        sourceSlot?: string;
        sourceProjection?: "accessor" | "native";
      }[];
    }
  | {
      readonly ownerId: string;
      readonly useId: string;
      readonly componentId: string;
      readonly argumentCount: number;
      readonly kind: "feed" | "channel";
    };

type ReactiveSourceCallSnapshotRow = Extract<
  SourceCallSnapshotRow,
  { readonly kind: "state" | "derived" }
>;

interface PendingSourceBackedCapture {
  readonly source: ActualResumeSource;
  sourceCall?: ReactiveSourceCallSnapshotRow;
  readonly captures: Set<ResumeCapture>;
  readonly bindings: Set<{
    readonly bindingId: string;
    readonly captureId: string;
    sourceSlot?: string;
    sourceProjection?: "accessor" | "native";
  }>;
}
const sourceBackedCaptures = new WeakMap<ResumeCapture, ActualResumeSource>();
const capturedChannels = new WeakMap<ResumeCapture, ActualResumeSource>();
const routeRootsByRecord = new WeakMap<
  PendingComponentRecord,
  OrdinaryResumeCaptureInputs["sourceRoots"]
>();
const channelSourcesByRecord = new WeakMap<
  PendingComponentRecord,
  Map<object, ActualResumeSource>
>();
const sourceBackedFeedCaptures = new WeakMap<ResumeCapture, ActualResumeSource>();
const sourceBackedRecords = new WeakMap<
  PendingComponentRecord,
  Map<object, PendingSourceBackedCapture>
>();
const sourceBackedFeedRecords = new WeakMap<
  PendingComponentRecord,
  Map<object, ActualResumeSource>
>();

const metadataResumeSnapshots = new WeakMap<
  PendingComponentRecord,
  ReadonlyMap<object, MetadataResumeSnapshotRow>
>();

interface MetadataSnapshotBindingObservation {
  readonly bindingId: string;
  readonly bridge: ResumeBindingBridge;
  readonly value: unknown;
  readonly feedSource?: ActualResumeSource;
  readonly channelSource?: ActualResumeSource;
}
const metadataSnapshotBindings = new WeakMap<
  MetadataResumeSnapshotRow,
  readonly MetadataSnapshotBindingObservation[]
>();
const derivedSnapshotBindings = new WeakMap<
  SourceCallSnapshotRow,
  readonly {
    readonly bindingId: string;
    readonly bridge: ResumeBindingBridge;
    readonly value: unknown;
  }[]
>();

/** @internal Carry a lexical bridge to the actual component capture without reading it. */
export function captureResumeBinding(
  owner: Owner,
  bindingId: string,
  bridge: ResumeBindingBridge,
  kind: ResumeCapture["kind"],
  provenance?: {
    readonly sourceUseId: string;
    readonly sourceComponentId: string;
    readonly sourceUseAlias: "awaited" | "base-feed" | "projected-feed" | "channel";
  },
): ResumeCapture {
  owner.assertActive();
  const issued = resumeBindingBridges.get(bridge);

  if (!bindingId || !issued || issued.owner !== owner)
    throw new RenderFault("resume-capture", "A binding capture has no exact lexical bridge");

  if (
    provenance &&
    (kind !== "value" ||
      !provenance.sourceUseId ||
      !provenance.sourceComponentId ||
      (provenance.sourceUseAlias !== "awaited" &&
        provenance.sourceUseAlias !== "channel" &&
        provenance.sourceUseAlias !== "base-feed" &&
        provenance.sourceUseAlias !== "projected-feed"))
  )
    throw new RenderFault(
      "resume-capture",
      "A source binding has incomplete checked-use provenance",
    );

  return {
    id: bindingId,
    bindingId,
    kind,
    value: undefined,
    bridge,
    ...provenance,
    ...(provenance?.sourceUseAlias === "channel" ? { sourceKind: "channel" as const } : {}),
    ...(provenance?.sourceUseAlias === "base-feed" ||
    provenance?.sourceUseAlias === "projected-feed"
      ? {
          sourceKind: "feed" as const,
          sourceOwnerId: issued.owner.identity,
          sourceConsumerOwnerId: owner.identity,
        }
      : {}),
  };
}

interface ActualAwaitedQueryAliasCapture {
  readonly accessor: object;
  readonly query: ActualQueryPreparationSnapshot;
  readonly source: ActualResumeSource;
  readonly alias: NonNullable<ActualQueryPreparationSnapshot["awaitAlias"]>;
}

const capturedAwaitedQueryAliases = new WeakMap<ResumeCapture, ActualAwaitedQueryAliasCapture>();

function readActualAwaitedQueryAlias(
  consumer: Owner,
  capture: ResumeCapture,
  value: unknown,
): ActualAwaitedQueryAliasCapture {
  if (
    capture.kind !== "value" ||
    capture.sourceUseAlias !== "awaited" ||
    typeof capture.sourceUseId !== "string" ||
    !capture.sourceUseId ||
    typeof capture.sourceComponentId !== "string" ||
    !capture.sourceComponentId
  )
    throw new RenderFault("resume-source", "An awaited Query capture has no checked use identity");

  const query = readActualQueryPreparationInContext(consumer.context, value);
  const alias = query?.awaitAlias;
  const source = query ? resumeSources.get(query.view) : undefined;

  if (
    !query ||
    !alias ||
    alias.accessor !== value ||
    alias.owner !== consumer ||
    !source ||
    source.owner !== query.owner ||
    source.actual !== query.view ||
    source.use !== query.checkedUse ||
    source.use.kind !== "query" ||
    source.use.id !== capture.sourceUseId ||
    source.use.component !== capture.sourceComponentId ||
    query.view !== source.actual ||
    query.owner.context !== consumer.context ||
    serverSessions.get(query.owner.context) !== serverSessions.get(consumer.context) ||
    !Number.isSafeInteger(alias.id) ||
    alias.id < 0
  )
    throw new RenderFault(
      "resume-source",
      "An awaited Query capture lost its actual source or consumer receipt",
    );

  source.owner.assertActive();
  consumer.assertActive();
  alias.owner.assertActive();
  query.recheckSourceAliases();

  return { accessor: value as object, query, source, alias };
}

function normalizeAwaitedQueryCapture(
  consumer: Owner,
  original: ResumeCapture,
  value: unknown,
  route: boolean,
  id = original.id,
  bridge?: { readonly token: object; readonly mutable: boolean },
): ResumeCapture {
  const actual = readActualAwaitedQueryAlias(consumer, original, value);
  const captured: ResumeCapture = {
    id,
    ...(original.bindingId ? { bindingId: original.bindingId } : {}),
    kind: "value",
    value: route ? actual.accessor : undefined,
    sourceUseId: original.sourceUseId,
    sourceComponentId: original.sourceComponentId,
    sourceUseAlias: "awaited",
    sourceOwnerId: actual.source.owner.identity,
    sourceConsumerOwnerId: actual.alias.owner.identity,
    sourceAliasId: actual.alias.id,
    ...(bridge ? { bridgeToken: bridge.token, bridgeMutable: bridge.mutable } : {}),
  };

  capturedAwaitedQueryAliases.set(captured, actual);
  return captured;
}

function sameAwaitedQueryCapture(left: ResumeCapture, right: ResumeCapture): boolean {
  const a = capturedAwaitedQueryAliases.get(left);
  const b = capturedAwaitedQueryAliases.get(right);

  if (!a || !b) return a === b;
  return (
    a.accessor === b.accessor &&
    a.query.view === b.query.view &&
    a.source.owner === b.source.owner &&
    a.source.use === b.source.use &&
    a.alias.owner === b.alias.owner &&
    a.alias.id === b.alias.id
  );
}
interface PreparedAwaitedQueryCapture {
  readonly candidate: import("./resume.ts").ResumePreparationCandidate;
  readonly source: ActualResumeSource;
  readonly query: ActualQueryPreparationSnapshot;
  readonly consumer: Owner;
  readonly accessor: object;
  readonly alias: NonNullable<ActualQueryPreparationSnapshot["awaitAlias"]>;
  readonly captureId: string;
  readonly sourceAliasId: number;
}

const preparedAwaitedQueryCaptures = new WeakMap<ResumeCapture, PreparedAwaitedQueryCapture>();

/** @internal Reissue captured await aliases from the exact receiver Query and Owners. */
export function prepareResumeAwaitedQueryAliases(
  candidate: import("./resume.ts").ResumePreparationCandidate,
  records: readonly ComponentResumeRecord[],
  responseIdentity: string,
  route: boolean,
): void {
  candidate.assertCurrent();

  if (!responseIdentity || resumeIdentities.get(candidate.rootOwner.context) !== responseIdentity)
    throw new RenderFault("resume-source", "An awaited Query alias has another response identity");

  const aliases = new Map<string, PreparedAwaitedQueryCapture>();
  const prepareCaptures = (ownerId: string, rawCaptures: unknown): void => {
    const captures = readDenseOrdinaryResumeArray(
      materializePreparedResumeOperand(rawCaptures),
      "captures",
    );

    for (let index = 0; index < captures.length; index++) {
      const rawCapture = captures[index];

      if (typeof rawCapture !== "object" || rawCapture === null || Array.isArray(rawCapture))
        throw new RenderFault("resume-source", "An awaited Query capture is malformed");

      const marker = readOwnResumeField(rawCapture, "sourceUseAlias");

      if (!marker.present || marker.value !== "awaited") continue;
      const capture = rawCapture as ResumeCapture;
      const kind = readOwnResumeField(rawCapture, "kind").value;
      const captureId = readOwnResumeField(rawCapture, "id").value;
      const useId = readOwnResumeField(rawCapture, "sourceUseId").value;
      const componentId = readOwnResumeField(rawCapture, "sourceComponentId").value;
      const sourceOwnerId = readOwnResumeField(rawCapture, "sourceOwnerId").value;
      const consumerOwnerId = readOwnResumeField(rawCapture, "sourceConsumerOwnerId").value;
      const sourceAliasId = readOwnResumeField(rawCapture, "sourceAliasId").value;

      if (
        kind !== "value" ||
        typeof captureId !== "string" ||
        !captureId ||
        typeof useId !== "string" ||
        !useId ||
        typeof componentId !== "string" ||
        !componentId ||
        typeof sourceOwnerId !== "string" ||
        !sourceOwnerId ||
        typeof consumerOwnerId !== "string" ||
        consumerOwnerId !== ownerId ||
        typeof sourceAliasId !== "number" ||
        !Number.isSafeInteger(sourceAliasId) ||
        sourceAliasId < 0
      )
        throw new RenderFault(
          "resume-source",
          "An awaited Query capture lost its issued alias coordinates",
        );

      const sourceOwner = candidate.owners.get(sourceOwnerId);
      const consumer = candidate.owners.get(consumerOwnerId);

      if (
        !sourceOwner ||
        !consumer ||
        candidate.owners.get(ownerId) !== consumer ||
        sourceOwner.context !== candidate.rootOwner.context ||
        consumer.context !== sourceOwner.context
      )
        throw new RenderFault(
          "resume-source",
          "An awaited Query capture lost its exact receiver Owners",
        );

      const source = resolveActualResumeSource(sourceOwner, useId, componentId, "query");
      const query = readActualQueryPreparation(sourceOwner, source.actual);

      if (
        !query ||
        source.owner !== sourceOwner ||
        source.use !== query.checkedUse ||
        source.actual !== query.view ||
        query.owner !== sourceOwner ||
        source.use.id !== useId ||
        source.use.component !== componentId
      )
        throw new RenderFault(
          "resume-source",
          "An awaited Query capture has no same-candidate actual source",
        );

      sourceOwner.assertActive();
      consumer.assertActive();
      candidate.assertCurrent();
      query.recheckSourceAliases();
      const key = JSON.stringify([
        responseIdentity,
        sourceOwnerId,
        useId,
        componentId,
        consumerOwnerId,
        sourceAliasId,
      ]);
      const routeAccessor = route
        ? materializePreparedResumeOperand(readOwnResumeField(rawCapture, "value").value)
        : undefined;
      let prepared = aliases.get(key);

      if (!prepared) {
        const accessor = route
          ? routeAccessor
          : prepareResumeQueryAccessor(sourceOwner, query.view, consumer, key, sourceAliasId);
        const accessorQuery = readActualQueryPreparationInContext(consumer.context, accessor);
        const alias = accessorQuery?.awaitAlias;

        if (
          !accessorQuery ||
          accessorQuery.owner !== sourceOwner ||
          accessorQuery.view !== query.view ||
          accessorQuery.checkedUse !== source.use ||
          !alias ||
          alias.accessor !== accessor ||
          alias.owner !== consumer ||
          alias.id !== sourceAliasId
        )
          throw new RenderFault(
            "resume-source",
            "A receiver Query alias has no exact Data issuer receipt",
          );

        accessorQuery.recheckSourceAliases();
        prepared = {
          candidate,
          source,
          query: accessorQuery,
          consumer,
          accessor: accessor as object,
          alias,
          captureId,
          sourceAliasId,
        };
        aliases.set(key, prepared);
      } else if (
        prepared.source !== source ||
        prepared.consumer !== consumer ||
        (route && prepared.accessor !== routeAccessor) ||
        prepared.alias.id !== sourceAliasId ||
        prepared.alias.owner !== consumer ||
        prepared.accessor !== prepared.alias.accessor
      ) {
        throw new RenderFault(
          "resume-source",
          "An awaited Query alias key has conflicting actual identities",
        );
      }

      const previous = preparedAwaitedQueryCaptures.get(capture);

      if (
        previous &&
        (previous.candidate !== candidate ||
          previous.source !== source ||
          previous.consumer !== consumer ||
          previous.alias !== prepared.alias ||
          previous.accessor !== prepared.accessor ||
          previous.captureId !== captureId)
      )
        throw new RenderFault(
          "resume-source",
          "An awaited Query capture changed its receiver alias",
        );

      preparedAwaitedQueryCaptures.set(capture, prepared);
    }
  };

  for (let recordIndex = 0; recordIndex < records.length; recordIndex++) {
    const record = records[recordIndex]!;

    prepareCaptures(record.owner, record.captures);
    const effects = readDenseOrdinaryResumeArray(
      materializePreparedResumeOperand(record.effects),
      "effects",
    );

    for (let effectIndex = 0; effectIndex < effects.length; effectIndex++) {
      const effect = effects[effectIndex];

      if (typeof effect !== "object" || effect === null || Array.isArray(effect))
        throw new RenderFault("resume-source", "An awaited Query effect capture is malformed");

      const effectOwner = readOwnResumeField(effect, "owner").value;

      if (typeof effectOwner !== "string" || !effectOwner)
        throw new RenderFault("resume-source", "An awaited Query effect lost its receiver Owner");

      prepareCaptures(effectOwner, readOwnResumeField(effect, "captures").value);
    }
  }
}

const preparedResumeInputs = new WeakMap<
  object,
  { readonly owner: Owner; readonly entries: ReadonlyMap<string, unknown> }
>();
const preparingResumeSourceOwners = new WeakMap<Owner, number>();
const preparingOrdinarySourceOwners = new WeakMap<Owner, number>();

/** @internal Reject authored source replay before ordinary Native adoption. */
export function assertNoOrdinaryResumeSourceReplay(owner: Owner): void {
  owner.assertActive();

  if (preparingOrdinarySourceOwners.has(owner))
    throw new RenderFault(
      "resume-source",
      "An ordinary source requires its actual captured construction",
    );
}

const preparingSourceCandidates = new WeakMap<
  Owner,
  import("./resume.ts").ResumePreparationCandidate
>();
const sourceCandidatesByOwners = new WeakMap<
  ReadonlyMap<string, Owner>,
  import("./resume.ts").ResumePreparationCandidate
>();
const sourceCandidatesByOwner = new WeakMap<
  Owner,
  import("./resume.ts").ResumePreparationCandidate
>();
const candidateSourceOwners = new WeakMap<
  import("./resume.ts").ResumePreparationCandidate,
  Set<Owner>
>();

function retainSourceCandidateOwner(
  owner: Owner,
  candidate: import("./resume.ts").ResumePreparationCandidate,
): void {
  const previous = sourceCandidatesByOwner.get(owner);

  if (previous && previous !== candidate)
    throw new RenderFault("resume-source", "An Owner is associated with another source candidate");

  sourceCandidatesByOwner.set(owner, candidate);
  let retained = candidateSourceOwners.get(candidate);

  if (retained) {
    retained.add(owner);
    return;
  }

  retained = new Set([owner]);
  candidateSourceOwners.set(candidate, retained);
  const owned = retained;

  candidate.rootOwner.onRelease(() => {
    if (candidateSourceOwners.get(candidate) !== owned) return;

    for (const current of owned)
      if (sourceCandidatesByOwner.get(current) === candidate)
        sourceCandidatesByOwner.delete(current);

    candidateSourceOwners.delete(candidate);
    owned.clear();
  });
}

interface CandidateQueryCapabilityWitness {
  readonly candidate: import("./resume.ts").ResumePreparationCandidate;
  readonly source: ActualResumeSource;
  readonly owner: Owner;
  readonly use: ResumeSourceUse;
  readonly view: object;
  readonly callFacts: NonNullable<ActualQueryPreparationSnapshot["callFacts"]>;
  readonly apiReceipt: object;
  readonly capability: ProjectorFreeImportedApiMember;
}

const candidateQueryCapabilityWitnesses = new WeakMap<
  import("./resume.ts").ResumePreparationCandidate,
  Map<ActualResumeSource, CandidateQueryCapabilityWitness>
>();
const candidatesWithQueryCapabilityCleanup = new WeakSet<
  import("./resume.ts").ResumePreparationCandidate
>();

function retainCandidateQueryCapabilityWitness(
  candidate: import("./resume.ts").ResumePreparationCandidate,
  source: ActualResumeSource,
  query: ActualQueryPreparationSnapshot,
  capability: ProjectorFreeImportedApiMember,
): CandidateQueryCapabilityWitness {
  candidate.assertCurrent();
  const callFacts = query.callFacts;

  if (
    candidate.kind !== "ordinary" ||
    candidate.owners.get(source.owner.identity) !== source.owner ||
    source.owner !== capability.owner ||
    source.use !== capability.checkedUse ||
    source.actual !== query.view ||
    source.query?.callFacts !== callFacts ||
    resumeSources.get(query.view) !== source ||
    query.owner !== source.owner ||
    query.checkedUse !== source.use ||
    !callFacts ||
    callFacts.owner !== source.owner ||
    callFacts.member !== capability.nativeMember ||
    callFacts.receiver !== capability.receiver ||
    query.graph !== capability.graph ||
    query.definition !== capability.definition ||
    query.registration !== capability.registration
  )
    throw new RenderFault(
      "resume-source",
      "A Query capability has no exact retained candidate source",
    );

  const existingBySource = candidateQueryCapabilityWitnesses.get(candidate);
  const existing = existingBySource?.get(source);

  if (existing) {
    if (
      existing.capability !== capability ||
      existing.callFacts !== callFacts ||
      existing.apiReceipt !== capability.receipt ||
      existing.owner !== source.owner ||
      existing.use !== source.use ||
      existing.view !== source.actual
    )
      throw new RenderFault(
        "resume-source",
        "A candidate Query source changed its issuer capability",
      );

    return existing;
  }

  const witness: CandidateQueryCapabilityWitness = Object.freeze({
    candidate,
    source,
    owner: source.owner,
    use: source.use,
    view: source.actual,
    callFacts,
    apiReceipt: capability.receipt,
    capability,
  });
  const bySource =
    existingBySource ?? new Map<ActualResumeSource, CandidateQueryCapabilityWitness>();

  bySource.set(source, witness);
  candidateQueryCapabilityWitnesses.set(candidate, bySource);

  if (!candidatesWithQueryCapabilityCleanup.has(candidate)) {
    candidatesWithQueryCapabilityCleanup.add(candidate);
    candidate.rootOwner.onRelease(() => {
      candidateQueryCapabilityWitnesses.delete(candidate);
      candidatesWithQueryCapabilityCleanup.delete(candidate);
    });
  }

  candidate.assertCurrent();
  capability.recheck();
  return witness;
}

function recheckCandidateQueryCapabilityWitness(
  candidate: import("./resume.ts").ResumePreparationCandidate,
  witness: CandidateQueryCapabilityWitness,
): void {
  candidate.assertCurrent();
  const source = witness.source;

  if (
    candidate.kind !== "ordinary" ||
    candidateQueryCapabilityWitnesses.get(candidate)?.get(source) !== witness ||
    witness.candidate !== candidate ||
    candidate.owners.get(witness.owner.identity) !== witness.owner ||
    source.owner !== witness.owner ||
    source.use !== witness.use ||
    source.actual !== witness.view ||
    resumeSources.get(witness.view) !== source ||
    witness.capability.owner !== witness.owner ||
    witness.capability.checkedUse !== witness.use ||
    witness.capability.receipt !== witness.apiReceipt
  )
    throw new RenderFault(
      "resume-source",
      "The candidate Query capability lost its exact source join",
    );

  const current = readActualQueryPreparation(witness.owner, witness.view);

  if (
    !current ||
    current.owner !== witness.owner ||
    current.view !== witness.view ||
    current.checkedUse !== witness.use ||
    current.callFacts !== witness.callFacts ||
    current.graph !== witness.capability.graph ||
    current.definition !== witness.capability.definition ||
    current.registration !== witness.capability.registration ||
    source.query?.callFacts !== witness.callFacts
  )
    throw new RenderFault(
      "resume-source",
      "The candidate Query Data receipt changed before adoption",
    );

  current.recheckSourceAliases();
  witness.capability.recheck();
  candidate.assertCurrent();
}

/** @internal Bind one synchronous receiver preparation to its actual candidate. */
export type CandidatePositionedFeedCapability = NonNullable<
  ReturnType<typeof resolveProjectorFreeImportedPositionedFeedMember>
>;

interface CandidateFeedCapabilityWitness {
  readonly candidate: import("./resume.ts").ResumePreparationCandidate;
  readonly source: ActualResumeSource;
  readonly owner: Owner;
  readonly use: ResumeSourceUse;
  readonly view: object;
  readonly receipt: object;
  readonly facts: ActualFeedPreparation["facts"];
  readonly groupIdentity: ActualFeedPreparation["baseGroup"]["identity"];
  readonly stageIdentity: ActualFeedPreparation["baseGroup"]["stageIdentity"];
  readonly baseView: ActualFeedPreparation["baseGroup"]["baseView"];
  readonly baseController: ActualFeedPreparation["baseGroup"]["baseController"];
  readonly capability: CandidatePositionedFeedCapability;
}

type FeedProjectionCallDescriptor = NonNullable<ResumeSourceCaptureDescriptor["feedProjection"]>;
interface PerformedFeedProjectionCall {
  readonly owner: Owner;
  readonly source: ActualResumeSource;
  readonly descriptor: FeedProjectionCallDescriptor;
  readonly policy: object;
  readonly initial: unknown;
  readonly step: Function;
  bindings?: readonly { readonly bindingId: string; readonly bridge: ResumeBindingBridge }[];
}
interface CandidateFeedProjectionCapabilityWitness {
  readonly candidate: import("./resume.ts").ResumePreparationCandidate;
  readonly source: ActualResumeSource;
  readonly baseSource: ActualResumeSource;
  readonly owner: Owner;
  readonly projectUse: ResumeSourceUse;
  readonly baseUse: ResumeSourceUse;
  readonly view: object;
  readonly receipt: object;
  readonly projectionReceipt: object;
  readonly groupIdentity: object;
  readonly projectMember: Function;
  readonly receiver: object;
  readonly policy: object;
  readonly initial: unknown;
  readonly step: Function;
  readonly projectionOrdinal: number;
  readonly recipe: object;
  readonly record: ComponentResumeRecord;
  readonly bindings: readonly OrdinaryResumeFeedProjectionBinding[];
  readonly sourceCaptures: readonly OrdinaryResumeFeedProjectionBinding[];
}
const performedFeedProjectionCalls = new WeakMap<object, PerformedFeedProjectionCall>();
const candidateFeedProjectionCapabilityWitnesses = new WeakMap<
  import("./resume.ts").ResumePreparationCandidate,
  Map<ActualResumeSource, CandidateFeedProjectionCapabilityWitness>
>();

const candidateFeedCapabilityWitnesses = new WeakMap<
  import("./resume.ts").ResumePreparationCandidate,
  Map<ActualResumeSource, CandidateFeedCapabilityWitness>
>();
const candidatesWithFeedCapabilityCleanup = new WeakSet<
  import("./resume.ts").ResumePreparationCandidate
>();

function retainCandidateFeedCapabilityWitness(
  candidate: import("./resume.ts").ResumePreparationCandidate,
  source: ActualResumeSource,
  feed: ActualFeedPreparation,
  capability: CandidatePositionedFeedCapability,
): CandidateFeedCapabilityWitness {
  candidate.assertCurrent();

  if (
    candidate.kind !== "ordinary" ||
    candidate.owners.get(source.owner.identity) !== source.owner ||
    source.owner !== capability.owner ||
    source.use !== capability.checkedUse ||
    source.actual !== feed.view ||
    source.feed?.receipt !== feed.receipt ||
    source.feed.facts !== feed.facts ||
    source.feed.view !== feed.view ||
    resumeSources.get(feed.view) !== source ||
    feed.checkedUse !== source.use ||
    feed.facts.owner !== source.owner ||
    feed.facts.graph !== capability.graph ||
    feed.facts.declaration !== capability.definition ||
    feed.facts.member !== capability.nativeMember ||
    feed.facts.receiver !== capability.receiver ||
    feed.facts.source !== capability.source ||
    feed.baseGroup.baseView !== feed.view ||
    feed.baseGroup.projections.length !== 0
  )
    throw new RenderFault(
      "resume-source",
      "A Feed capability has no exact retained base candidate source",
    );

  const existingBySource = candidateFeedCapabilityWitnesses.get(candidate);
  const existing = existingBySource?.get(source);

  if (existing) {
    if (
      existing.capability !== capability ||
      existing.receipt !== feed.receipt ||
      existing.facts !== feed.facts ||
      existing.owner !== source.owner ||
      existing.use !== source.use ||
      existing.view !== source.actual ||
      existing.groupIdentity !== feed.baseGroup.identity ||
      existing.stageIdentity !== feed.baseGroup.stageIdentity ||
      existing.baseView !== feed.baseGroup.baseView ||
      existing.baseController !== feed.baseGroup.baseController
    )
      throw new RenderFault(
        "resume-source",
        "A candidate Feed source changed its issuer capability",
      );

    return existing;
  }

  const witness: CandidateFeedCapabilityWitness = Object.freeze({
    candidate,
    source,
    owner: source.owner,
    use: source.use,
    view: source.actual,
    receipt: feed.receipt,
    facts: feed.facts,
    groupIdentity: feed.baseGroup.identity,
    stageIdentity: feed.baseGroup.stageIdentity,
    baseView: feed.baseGroup.baseView,
    baseController: feed.baseGroup.baseController,
    capability,
  });
  const bySource =
    existingBySource ?? new Map<ActualResumeSource, CandidateFeedCapabilityWitness>();

  bySource.set(source, witness);
  candidateFeedCapabilityWitnesses.set(candidate, bySource);

  if (!candidatesWithFeedCapabilityCleanup.has(candidate)) {
    candidatesWithFeedCapabilityCleanup.add(candidate);
    candidate.rootOwner.onRelease(() => {
      candidateFeedCapabilityWitnesses.delete(candidate);
      candidateFeedProjectionCapabilityWitnesses.delete(candidate);
      candidatesWithFeedCapabilityCleanup.delete(candidate);
    });
  }

  candidate.assertCurrent();
  feed.recheck();
  capability.recheck();
  return witness;
}

function retainCandidateFeedProjectionCapabilityWitness(
  candidate: import("./resume.ts").ResumePreparationCandidate,
  source: ActualResumeSource,
  baseSource: ActualResumeSource,
  feed: ActualFeedPreparation,
  baseFeed: ActualFeedPreparation,
  evidence: ActualFeedPreparation["projectionCalls"][number],
  args: OrdinaryResumeFeedProjectionInvocationArguments,
  step: Function,
  recipe: object,
): CandidateFeedProjectionCapabilityWitness {
  candidate.assertCurrent();

  if (
    candidate.kind !== "ordinary" ||
    candidate.owners.get(source.owner.identity) !== source.owner ||
    source.owner !== baseSource.owner ||
    source.use.kind !== "feed" ||
    baseSource.use.kind !== "feed" ||
    source.actual !== feed.view ||
    baseSource.actual !== baseFeed.view ||
    source.use !== feed.checkedUse ||
    baseSource.use !== baseFeed.checkedUse ||
    resumeSources.get(source.actual) !== source ||
    resumeSources.get(baseSource.actual) !== baseSource ||
    args.ownerId !== source.owner.identity ||
    args.useId !== source.use.id ||
    args.componentId !== source.use.component ||
    args.baseUseId !== baseSource.use.id ||
    args.baseComponentId !== baseSource.use.component ||
    args.projectionOrdinal < 0 ||
    !Number.isSafeInteger(args.projectionOrdinal) ||
    feed.receipt !== baseFeed.receipt ||
    feed.facts !== baseFeed.facts ||
    feed.baseGroup.identity !== baseFeed.baseGroup.identity ||
    feed.baseGroup.baseView !== baseFeed.view ||
    evidence.baseView !== baseFeed.view ||
    evidence.baseUse !== baseSource.use ||
    evidence.view !== feed.view ||
    evidence.use !== source.use ||
    evidence.owner !== source.owner ||
    evidence.policy !== evidence.args[0] ||
    evidence.args.length !== 1 ||
    evidence.receiver !== baseFeed.view
  )
    throw new RenderFault(
      "resume-source",
      "A candidate Feed projection lost its exact same-Owner source join",
    );

  const bySource =
    candidateFeedProjectionCapabilityWitnesses.get(candidate) ??
    new Map<ActualResumeSource, CandidateFeedProjectionCapabilityWitness>();
  const existing = bySource.get(source);

  if (existing) {
    if (
      existing.baseSource !== baseSource ||
      existing.projectionReceipt !== evidence.receipt ||
      existing.projectionOrdinal !== args.projectionOrdinal ||
      existing.recipe !== recipe ||
      existing.record !== args.record ||
      existing.bindings !== args.bindings ||
      existing.sourceCaptures !== args.sourceCaptures
    )
      throw new RenderFault(
        "resume-source",
        "A candidate Feed projection changed its recipe or receipt",
      );

    return existing;
  }

  const witness: CandidateFeedProjectionCapabilityWitness = Object.freeze({
    candidate,
    source,
    baseSource,
    owner: source.owner,
    projectUse: source.use,
    baseUse: baseSource.use,
    view: source.actual,
    receipt: feed.receipt,
    projectionReceipt: evidence.receipt,
    groupIdentity: feed.baseGroup.identity,
    projectMember: evidence.projectMember,
    receiver: evidence.receiver as object,
    policy: evidence.policy as object,
    initial: args.initial,
    step,
    projectionOrdinal: args.projectionOrdinal,
    recipe,
    record: args.record,
    bindings: args.bindings,
    sourceCaptures: args.sourceCaptures,
  });

  bySource.set(source, witness);
  candidateFeedProjectionCapabilityWitnesses.set(candidate, bySource);

  if (!candidatesWithFeedCapabilityCleanup.has(candidate)) {
    candidatesWithFeedCapabilityCleanup.add(candidate);
    candidate.rootOwner.onRelease(() => {
      candidateFeedCapabilityWitnesses.delete(candidate);
      candidateFeedProjectionCapabilityWitnesses.delete(candidate);
      candidatesWithFeedCapabilityCleanup.delete(candidate);
    });
  }

  candidate.assertCurrent();
  baseFeed.recheck();
  feed.recheck();
  return witness;
}

function recheckCandidateFeedProjectionCapabilityWitness(
  candidate: import("./resume.ts").ResumePreparationCandidate,
  witness: CandidateFeedProjectionCapabilityWitness,
  requireHandle = false,
): void {
  candidate.assertCurrent();
  const source = witness.source;

  if (
    candidate.kind !== "ordinary" ||
    candidateFeedProjectionCapabilityWitnesses.get(candidate)?.get(source) !== witness ||
    witness.candidate !== candidate ||
    candidate.owners.get(witness.owner.identity) !== witness.owner ||
    source.owner !== witness.owner ||
    source.use !== witness.projectUse ||
    source.actual !== witness.view ||
    resumeSources.get(witness.view) !== source ||
    witness.baseSource.owner !== witness.owner ||
    witness.baseSource.use !== witness.baseUse ||
    resumeSources.get(witness.baseSource.actual) !== witness.baseSource
  )
    throw new RenderFault(
      "resume-source",
      "The candidate Feed projection lost its actual source join",
    );

  const supplied = ordinaryResumeFeedProjectionArguments
    .get(candidate)
    ?.get(ordinaryResumeQueryArgumentKey(witness.owner.identity, witness.projectUse.id));

  if (
    !supplied ||
    supplied.ownerId !== witness.owner.identity ||
    supplied.componentId !== witness.projectUse.component ||
    supplied.baseUseId !== witness.baseUse.id ||
    supplied.baseComponentId !== witness.baseUse.component ||
    supplied.projectionOrdinal !== witness.projectionOrdinal ||
    supplied.record !== witness.record ||
    supplied.bindings !== witness.bindings ||
    supplied.sourceCaptures !== witness.sourceCaptures ||
    !Object.is(supplied.initial, witness.initial)
  )
    throw new RenderFault(
      "resume-source",
      "The candidate Feed projection lost its Native policy row",
    );

  recheckOrdinaryFeedProjectionCaptureBindings(witness.record, witness.bindings);
  recheckOrdinaryFeedProjectionCaptureBindings(witness.record, witness.sourceCaptures);

  const baseFeed = readActualFeedPreparation(
    witness.owner,
    witness.baseSource.actual,
    witness.baseUse,
  );
  const feed = readActualFeedPreparation(witness.owner, witness.view, witness.projectUse);

  if (
    !baseFeed ||
    !feed ||
    baseFeed.view !== witness.baseSource.actual ||
    baseFeed.checkedUse !== witness.baseUse ||
    feed.view !== witness.view ||
    feed.checkedUse !== witness.projectUse ||
    feed.receipt !== baseFeed.receipt ||
    feed.facts !== baseFeed.facts ||
    baseFeed.baseGroup.identity !== witness.groupIdentity ||
    feed.baseGroup.identity !== witness.groupIdentity ||
    feed.baseGroup.baseView !== baseFeed.view
  )
    throw new RenderFault("resume-source", "The candidate Feed projection changed its Data group");

  const rows = baseFeed.projectionCalls.filter(
    (entry) =>
      entry.receipt === witness.projectionReceipt &&
      entry.use === witness.projectUse &&
      entry.view === witness.view &&
      entry.baseView === baseFeed.view,
  );

  if (rows.length !== 1)
    throw new RenderFault(
      "resume-source",
      "The candidate Feed projection Data receipt is no longer live",
    );

  const evidence = rows[0]!;
  const projection = baseFeed.baseGroup.projections.find(
    (entry) => entry.checkedUse === witness.projectUse && entry.view === witness.view,
  );

  if (
    !projection ||
    evidence.owner !== witness.owner ||
    evidence.baseUse !== witness.baseUse ||
    evidence.projectMember !== witness.projectMember ||
    evidence.receiver !== witness.receiver ||
    evidence.policy !== witness.policy ||
    evidence.policy !== evidence.args[0] ||
    evidence.args.length !== 1 ||
    evidence.controller !== projection.controller ||
    evidence.policy !== projection.policy ||
    evidence.backingProjection !== projection.backingProjection
  )
    throw new RenderFault(
      "resume-source",
      "The candidate Feed projection changed its call or controller identity",
    );

  const currentKind = readFeedProjectionOwnData(evidence.policy, "kind");
  const currentInitial = readFeedProjectionOwnData(evidence.policy, "initial");
  const currentStep = readFeedProjectionOwnData(evidence.policy, "step");

  if (
    currentKind !== "reduce" ||
    !Object.is(currentInitial, witness.initial) ||
    currentStep !== witness.step
  )
    throw new RenderFault("resume-source", "The candidate Feed projection policy changed");

  readFeedProjectionPolicyReads(evidence, witness.initial, witness.step, false);

  if (
    requireHandle &&
    ((typeof evidence.backingProjection !== "object" &&
      typeof evidence.backingProjection !== "function") ||
      evidence.backingProjection === null)
  )
    throw new RenderFault(
      "resume-source",
      "The candidate Feed projection has no actual Native handle",
    );

  baseFeed.recheck();
  feed.recheck();
  candidate.assertCurrent();
}

function assertCandidateFeedProjectionCoverage(
  candidate: import("./resume.ts").ResumePreparationCandidate,
  source: ActualResumeSource,
  feed: ActualFeedPreparation,
  requireHandle = false,
): void {
  if (source.actual !== feed.baseGroup.baseView)
    throw new RenderFault(
      "resume-source",
      "Projection coverage requires the exact actual base Feed",
    );

  for (const projection of feed.baseGroup.projections) {
    const use = projection.checkedUse;

    if (use === undefined) continue;
    const projectedSource = resumeSources.get(projection.view);
    const witness = projectedSource
      ? candidateFeedProjectionCapabilityWitnesses.get(candidate)?.get(projectedSource)
      : undefined;

    if (
      !projectedSource ||
      projectedSource.owner !== source.owner ||
      projectedSource.use !== use ||
      projectedSource.actual !== projection.view ||
      !witness
    )
      throw new RenderFault(
        "resume-source",
        "A Feed group has an unrepresented or failed projection call",
      );

    recheckCandidateFeedProjectionCapabilityWitness(candidate, witness, requireHandle);
  }
}

function recheckCandidateFeedCapabilityWitness(
  candidate: import("./resume.ts").ResumePreparationCandidate,
  witness: CandidateFeedCapabilityWitness,
  requireNativeHandles = false,
): void {
  candidate.assertCurrent();
  const source = witness.source;

  if (
    candidate.kind !== "ordinary" ||
    candidateFeedCapabilityWitnesses.get(candidate)?.get(source) !== witness ||
    witness.candidate !== candidate ||
    candidate.owners.get(witness.owner.identity) !== witness.owner ||
    source.owner !== witness.owner ||
    source.use !== witness.use ||
    source.actual !== witness.view ||
    resumeSources.get(witness.view) !== source ||
    witness.capability.owner !== witness.owner ||
    witness.capability.checkedUse !== witness.use ||
    witness.capability.receipt === undefined
  )
    throw new RenderFault(
      "resume-source",
      "The candidate Feed capability lost its exact source join",
    );

  const current = readActualFeedPreparation(witness.owner, witness.view, witness.use);

  if (
    !current ||
    current.receipt !== witness.receipt ||
    current.facts !== witness.facts ||
    current.view !== witness.view ||
    current.checkedUse !== witness.use ||
    current.facts.owner !== witness.owner ||
    current.baseGroup.identity !== witness.groupIdentity ||
    current.baseGroup.stageIdentity !== witness.stageIdentity ||
    current.baseGroup.baseView !== witness.baseView ||
    current.baseGroup.baseController !== witness.baseController
  )
    throw new RenderFault(
      "resume-source",
      "The candidate Feed Data receipt changed before adoption",
    );

  assertCandidateFeedProjectionCoverage(candidate, source, current, requireNativeHandles);
  current.recheck();
  witness.capability.recheck();
  candidate.assertCurrent();
}

export function withResumeSourceCandidate<T>(
  owner: Owner,
  candidate: import("./resume.ts").ResumePreparationCandidate,
  prepare: () => T,
): T {
  candidate.assertCurrent();

  if (
    candidate.owners.get(owner.identity) !== owner ||
    owner.context !== candidate.rootOwner.context
  )
    throw new RenderFault("resume-source", "A source preparation has another candidate Owner");

  const mappedCandidate = sourceCandidatesByOwners.get(candidate.owners);

  if (mappedCandidate && mappedCandidate !== candidate)
    throw new RenderFault("resume-source", "An Owner map belongs to another source candidate");

  sourceCandidatesByOwners.set(candidate.owners, candidate);
  const previous = preparingSourceCandidates.get(owner);

  if (previous && previous !== candidate)
    throw new RenderFault("resume-source", "An Owner cannot prepare two source candidates at once");

  preparingSourceCandidates.set(owner, candidate);

  try {
    return prepare();
  } finally {
    if (previous) preparingSourceCandidates.set(owner, previous);
    else preparingSourceCandidates.delete(owner);
  }
}

const dormantMutationSenderCaptures = new WeakMap<
  ResumeCapture,
  { readonly owner: Owner; readonly recheck: () => void }
>();

interface DormantMutationReceiver {
  candidate: import("./resume.ts").ResumePreparationCandidate | undefined;
  readonly tasks: Map<
    string,
    {
      readonly importedMarker: unknown;
      readonly memberName: string;
      readonly task: unknown;
      readonly recheck: () => void;
    }
  >;
  readonly captures: WeakMap<ResumeCapture, { readonly task: unknown }>;
  readonly registerRelease: import("../data/task.ts").TaskReleaseRegistrar;
  release(reason: unknown): void;
}

const dormantMutationReceivers = new WeakMap<Owner, { current?: DormantMutationReceiver }>();

/** @internal Capture the selected occurrence without transferring its controller. */
export function captureDormantMutationTask(
  owner: Owner,
  id: string,
  componentId: string,
  useId: string,
  importedMarker: unknown,
  memberName: string,
  task: unknown,
): ResumeCapture {
  const member = resolveProjectorFreeImportedMutationMember(owner, importedMarker, memberName);

  if (!member)
    throw new RenderFault("resume-source", "A Mutation capture has no direct Data member");

  const recheck = () => member.assertDormant(task);

  recheck();

  const capture: ResumeCapture = Object.freeze({
    id,
    kind: "value",
    value: undefined,
    dormantMutation: Object.freeze({ ownerId: owner.identity, componentId, useId }),
  });

  dormantMutationSenderCaptures.set(capture, { owner, recheck });
  return capture;
}

function recheckDormantMutationCapture(owner: Owner, capture: ResumeCapture): void {
  const sender = dormantMutationSenderCaptures.get(capture);

  if (!sender || sender.owner !== owner)
    throw new RenderFault("resume-source", "A Mutation capture has another sender Owner");

  sender.recheck();
}

const preparingSidecarFreeMutations = new WeakMap<
  Owner,
  {
    readonly candidate: import("./resume.ts").ResumePreparationCandidate;
    readonly component: ComponentResumeRecord;
  }
>();

/** @internal Bind only dormant Mutation preparation for a descriptor without a Native image. */
export function prepareSidecarFreeResumeDescriptor(
  owner: Owner,
  component: ComponentResumeRecord,
  descriptor: ComponentResumeDescriptor,
  candidate: import("./resume.ts").ResumePreparationCandidate,
  observationCohort?: PassiveQueryObservationCohort,
): void {
  candidate.assertCurrent();

  if (
    candidate.owners.get(owner.identity) !== owner ||
    candidate.rootOwner.context !== owner.context ||
    preparingSidecarFreeMutations.has(owner)
  )
    throw new RenderFault("resume-source", "A sidecar-free descriptor has another candidate Owner");

  preparingSidecarFreeMutations.set(owner, { candidate, component });

  try {
    descriptor.prepare?.(owner, component, observationCohort);
  } finally {
    preparingSidecarFreeMutations.delete(owner);
  }
}

/** @internal Prepare one dormant controller for a selected checked receiver binding. */
export function prepareDormantMutationTask(
  owner: Owner,
  component: ComponentResumeRecord,
  record: ComponentResumeRecord | ResumeEffectRecord,
  id: string,
  componentId: string,
  useId: string,
  importedMarker: unknown,
  memberName: string,
): void {
  owner.assertActive();
  const sidecarFree = preparingSidecarFreeMutations.get(owner);
  const candidate =
    preparingSourceCandidates.get(owner) ??
    (sidecarFree?.component === component ? sidecarFree.candidate : undefined);
  const captures = record.captures.filter((entry) => entry.id === id);
  const capture = captures[0];
  const reference = capture?.dormantMutation;

  if (
    !candidate ||
    candidate.owners.get(owner.identity) !== owner ||
    candidate.rootOwner.context !== owner.context ||
    component.owner !== owner.identity ||
    component.componentId !== componentId ||
    record.owner !== owner.identity ||
    (record !== component && !component.effects.some((effect) => effect === record)) ||
    captures.length !== 1 ||
    !capture ||
    capture.kind !== "value" ||
    capture.value !== undefined ||
    !reference ||
    reference.ownerId !== owner.identity ||
    reference.componentId !== componentId ||
    reference.useId !== useId
  )
    throw new RenderFault("resume-source", "A Mutation capture has no exact checked receiver");

  candidate.assertCurrent();
  let slot = dormantMutationReceivers.get(owner);

  if (!slot) {
    const owned: { current?: DormantMutationReceiver } = {};

    owner.onRelease(() => {
      dormantMutationReceivers.delete(owner);
      owned.current?.release(owner.signal.reason);
    });
    dormantMutationReceivers.set(owner, owned);
    slot = owned;
  }

  let prepared = slot.current;

  if (prepared && prepared.candidate !== candidate)
    throw new RenderFault("resume-source", "A Mutation capture belongs to another candidate");

  if (!prepared) {
    const owned = slot;
    const releases: ((reason: unknown, revoked?: true) => void)[] = [];
    let releaseReason: unknown;
    let revoked: true | undefined;
    const receiver: DormantMutationReceiver = {
      candidate,
      tasks: new Map(),
      captures: new WeakMap(),
      registerRelease(release) {
        if (owned.current === receiver) releases.push(release);
        else release(releaseReason, revoked);
      },
      release(reason) {
        if (owned.current !== receiver) return;

        delete owned.current;
        releaseReason = reason;
        revoked = receiver.candidate === undefined ? undefined : true;
        const failures: unknown[] = [];

        for (const release of releases.splice(0).reverse()) {
          try {
            release(reason, revoked);
          } catch (failure) {
            failures.push(failure);
          }
        }

        receiver.tasks.clear();

        if (failures.length === 1) throw failures[0];

        if (failures.length > 1)
          throw new AggregateError(failures, "Mutation receiver cleanup failed");
      },
    };

    candidate.registerDormantMutationReceiver(
      () => {
        receiver.candidate = undefined;
      },
      (reason) => receiver.release(reason),
    );
    owned.current = receiver;
    prepared = receiver;
  }

  let entry = prepared.tasks.get(useId);

  if (entry) {
    if (entry.importedMarker !== importedMarker || entry.memberName !== memberName)
      throw new RenderFault("resume-source", "A Mutation capture changed its checked member");

    entry.recheck();
  } else {
    const member = resolveProjectorFreeImportedMutationMember(owner, importedMarker, memberName);

    if (!member)
      throw new RenderFault("resume-source", "A Mutation receiver has no direct Data member");

    const task = member.construct(prepared.registerRelease);

    candidate.assertCurrent();
    entry = { importedMarker, memberName, task, recheck: () => member.assertDormant(task) };
    prepared.tasks.set(useId, entry);
  }

  candidate.assertCurrent();
  prepared.captures.set(capture, entry);
}

/** @internal Identify the active issuer-owned ordinary or route candidate before source operand evaluation. */
export function resumeSourceCandidateKind(owner: Owner): "ordinary" | "route" | undefined {
  owner.assertActive();
  const candidate = preparingSourceCandidates.get(owner);

  if (!candidate) return undefined;

  if (
    candidate.owners.get(owner.identity) !== owner ||
    candidate.rootOwner.context !== owner.context
  )
    throw new RenderFault("resume-source", "The source candidate has another exact Owner");

  candidate.assertCurrent();
  return candidate.kind;
}

interface OrdinaryResumeQueryInvocationArguments {
  readonly role: "raw";
  readonly ownerId: string;
  readonly useId: string;
  readonly componentId: string;
  readonly values: readonly unknown[];
  readonly argumentArity: number;
  readonly inputSupplied: boolean;
  readonly optionsSupplied: boolean;
}

const ordinaryResumeQueryArguments = new WeakMap<
  import("./resume.ts").ResumePreparationCandidate,
  ReadonlyMap<string, OrdinaryResumeQueryInvocationArguments>
>();

function ordinaryResumeQueryArgumentKey(ownerId: string, useId: string): string {
  return JSON.stringify([ownerId, useId]);
}

function readOwnResumeField(
  record: object,
  name: string,
): { readonly present: boolean; readonly value?: unknown } {
  const descriptor = Object.getOwnPropertyDescriptor(record, name);

  if (!descriptor) return { present: false };

  if (!("value" in descriptor))
    throw new RenderFault(
      "resume-source",
      "An ordinary Query sidecar field is not own data: " + name,
    );

  return { present: true, value: descriptor.value };
}

function readDenseOrdinaryResumeArray(value: unknown, label: string): readonly unknown[] {
  if (!Array.isArray(value))
    throw new RenderFault("resume-source", "An ordinary Query " + label + " is not an array");

  const lengthField = Object.getOwnPropertyDescriptor(value, "length");

  if (
    !lengthField ||
    !("value" in lengthField) ||
    typeof lengthField.value !== "number" ||
    !Number.isSafeInteger(lengthField.value) ||
    lengthField.value < 0 ||
    lengthField.value > 0xffffffff
  )
    throw new RenderFault(
      "resume-source",
      "An ordinary Query " + label + " has no valid own length",
    );

  const length = lengthField.value;
  const result: unknown[] = [];

  for (let index = 0; index < length; index++) {
    const field = Object.getOwnPropertyDescriptor(value, String(index));

    if (!field || !("value" in field))
      throw new RenderFault(
        "resume-source",
        "An ordinary Query " + label + " contains a hole or accessor",
      );

    result[index] = field.value;
  }

  return result;
}

function readRawWatchRoster(sidecar: object): readonly unknown[] | undefined {
  const field = readOwnResumeField(sidecar, "rawWatch");

  if (!field.present) return undefined;

  const rows = readDenseOrdinaryResumeArray(field.value, "raw Watch enrollments");

  if (Reflect.ownKeys(field.value as object).length !== rows.length + 1)
    throw new RenderFault("resume-source", "A raw Watch enrollment array has extra own fields");

  return rows;
}

function assertQueryTransferShape(sidecar: object, kind?: "ordinary" | "route"): void {
  if (readRawWatchRoster(sidecar)?.length)
    throw new RenderFault("resume-source", "A secondary raw Watch roster cannot be adopted");

  const queries = readOwnResumeField(sidecar, "queries").value;

  if (Array.isArray(queries))
    for (const row of readDenseOrdinaryResumeArray(queries, "rows")) {
      if (typeof row !== "object" || row === null) continue;

      if (readOwnResumeField(row, "role").value === "bound")
        throw new RenderFault("resume-source", "A bound Query row cannot be adopted");

      // The compiled route supplies its own operands. Only ordinary resume replays a tuple.
      if (
        kind === "route" &&
        (Object.hasOwn(row, "callArguments") ||
          Object.hasOwn(row, "argumentArity") ||
          Object.hasOwn(row, "inputSupplied") ||
          Object.hasOwn(row, "optionsSupplied"))
      )
        throw new RenderFault("resume-source", "A route Query cannot replay ordinary arguments");
    }

  const image = readOwnResumeField(sidecar, "image").value;
  const stores =
    typeof image === "object" && image !== null
      ? readOwnResumeField(image, "stores").value
      : undefined;

  if (Array.isArray(stores))
    for (const row of readDenseOrdinaryResumeArray(stores, "Native Stores"))
      if (
        typeof row === "object" &&
        row !== null &&
        readOwnResumeField(row, "bound").value === true
      )
        throw new RenderFault("resume-source", "A bound Native Store cannot be adopted");
}

/** @internal Bind primitive original Query arguments to one actual ordinary candidate. */
export function prepareOrdinaryResumeQueryArguments(
  candidate: import("./resume.ts").ResumePreparationCandidate,
  sidecar: unknown,
  decode: (value: unknown) => unknown,
  records: readonly ComponentResumeRecord[],
  definitions: ReadonlyMap<string, ComponentResumeDescriptor>,
): void {
  candidate.assertCurrent();

  if (candidate.kind !== "ordinary")
    throw new RenderFault(
      "resume-source",
      "Ordinary Query arguments require an ordinary receiver candidate",
    );

  if (ordinaryResumeQueryArguments.has(candidate))
    throw new RenderFault(
      "resume-source",
      "Ordinary Query arguments were already bound to this candidate",
    );

  const expected = new Map<string, string>();

  for (let recordIndex = 0; recordIndex < records.length; recordIndex++) {
    const record = records[recordIndex]!;

    if (candidate.owners.get(record.owner) === undefined)
      throw new RenderFault(
        "resume-source",
        "An ordinary Query descriptor has no exact receiver Owner",
      );

    const descriptor = definitions.get(record.componentId);

    if (!descriptor)
      throw new RenderFault(
        "resume-source",
        "An ordinary Query descriptor has no exact component definition",
      );

    const uses = descriptor.sourceUses;

    if (uses === undefined) continue;

    if (!Array.isArray(uses))
      throw new RenderFault(
        "resume-source",
        "An ordinary Query descriptor has malformed checked uses",
      );

    for (let useIndex = 0; useIndex < uses.length; useIndex++) {
      const use = uses[useIndex]!;

      if (use.kind !== "query") continue;

      if (typeof use.id !== "string" || !use.id || use.component !== record.componentId)
        throw new RenderFault(
          "resume-source",
          "An ordinary Query descriptor lost its exact checked use",
        );

      const key = ordinaryResumeQueryArgumentKey(record.owner, use.id);

      if (expected.has(key))
        throw new RenderFault("resume-source", "An ordinary Query checked use is duplicated");

      expected.set(key, record.componentId);
    }
  }

  const values = new Map<string, OrdinaryResumeQueryInvocationArguments>();
  const queryKeys = new Set<string>();

  if (sidecar !== undefined) {
    if (typeof sidecar !== "object" || sidecar === null || Array.isArray(sidecar))
      throw new RenderFault(
        "resume-source",
        "Ordinary Query arguments require their captured source sidecar",
      );

    assertQueryTransferShape(sidecar);
    const queriesField = readOwnResumeField(sidecar, "queries");

    if (!queriesField.present)
      throw new RenderFault("resume-source", "Ordinary Query sidecar has no query rows");

    const queryRows = readDenseOrdinaryResumeArray(queriesField.value, "rows");
    const imageField = readOwnResumeField(sidecar, "image");

    if (
      !imageField.present ||
      typeof imageField.value !== "object" ||
      imageField.value === null ||
      Array.isArray(imageField.value)
    )
      throw new RenderFault("resume-source", "Ordinary Query sidecar has no own Native image");

    const imageGraphsField = readOwnResumeField(imageField.value, "graphs");

    if (!imageGraphsField.present)
      throw new RenderFault("resume-source", "Ordinary Query image has no graph table");

    const imageGraphs = readDenseOrdinaryResumeArray(imageGraphsField.value, "graph table");

    const rowFacts = new Map<
      string,
      {
        readonly componentId: string;
        readonly graph: number;
        readonly phase: unknown;
        readonly hasFailure: unknown;
        readonly coordinates: Set<string>;
        callArgumentsSeen: boolean;
        resultSeen: boolean;
      }
    >();

    for (let rowIndex = 0; rowIndex < queryRows.length; rowIndex++) {
      const row = queryRows[rowIndex];

      if (typeof row !== "object" || row === null || Array.isArray(row))
        throw new RenderFault("resume-source", "An ordinary Query row is malformed");

      const ownerId = readOwnResumeField(row, "ownerId").value;
      const useId = readOwnResumeField(row, "useId").value;
      const componentId = readOwnResumeField(row, "componentId").value;
      const graph = readOwnResumeField(row, "graph").value;
      const phase = readOwnResumeField(row, "phase").value;
      const hasFailure = readOwnResumeField(row, "hasFailure").value;
      const role = readOwnResumeField(row, "role").value;
      const expectedComponent =
        typeof ownerId === "string" && typeof useId === "string"
          ? expected.get(ordinaryResumeQueryArgumentKey(ownerId, useId))
          : undefined;

      if (
        typeof ownerId !== "string" ||
        !ownerId ||
        typeof useId !== "string" ||
        !useId ||
        typeof componentId !== "string" ||
        !componentId ||
        expectedComponent !== componentId ||
        !candidate.owners.has(ownerId) ||
        typeof graph !== "number" ||
        !Number.isSafeInteger(graph) ||
        graph < 0 ||
        graph >= imageGraphs.length ||
        (phase !== "acquired" && phase !== "failed") ||
        typeof hasFailure !== "boolean" ||
        role !== "raw"
      )
        throw new RenderFault(
          "resume-source",
          "An ordinary Query row lost its exact checked image identity",
        );

      const storeSlot = readOwnResumeField(row, "storeSlot");
      const callerSlot = readOwnResumeField(row, "callerSlot");

      if (
        (storeSlot.present && (typeof storeSlot.value !== "string" || !storeSlot.value)) ||
        (callerSlot.present && (typeof callerSlot.value !== "string" || !callerSlot.value)) ||
        (storeSlot.present && callerSlot.present)
      )
        throw new RenderFault(
          "resume-source",
          "An ordinary Query row has conflicting Native slot coordinates",
        );

      const coordinate = storeSlot.present
        ? "store:" + String(storeSlot.value)
        : callerSlot.present
          ? "caller:" + String(callerSlot.value)
          : "none";
      const key = ordinaryResumeQueryArgumentKey(ownerId, useId);
      let facts = rowFacts.get(key);

      if (!facts) {
        facts = {
          componentId,
          graph,
          phase,
          hasFailure,
          coordinates: new Set(),
          callArgumentsSeen: false,
          resultSeen: false,
        };
        rowFacts.set(key, facts);
      } else if (
        facts.componentId !== componentId ||
        facts.graph !== graph ||
        facts.phase !== phase ||
        facts.hasFailure !== hasFailure
      )
        throw new RenderFault("resume-source", "An ordinary Query use has inconsistent image rows");

      if (facts.coordinates.has(coordinate))
        throw new RenderFault(
          "resume-source",
          "An ordinary Query image repeats one Native slot row",
        );

      facts.coordinates.add(coordinate);
      queryKeys.add(key);

      const argsField = readOwnResumeField(row, "callArguments");
      const resultSlot = readOwnResumeField(row, "resultSlot");
      const primaryWatch = readOwnResumeField(row, "primaryWatch");

      if (
        primaryWatch.present &&
        (primaryWatch.value !== true || !argsField.present || !callerSlot.present || role !== "raw")
      )
        throw new RenderFault("resume-source", "A primary raw Watch lost its caller row");

      if (resultSlot.present) {
        if (
          facts.resultSeen ||
          !argsField.present ||
          role !== "raw" ||
          typeof resultSlot.value !== "string" ||
          !resultSlot.value
        )
          throw new RenderFault("resume-source", "A Query result lost its primary source slot");

        facts.resultSeen = true;
      }

      if (!argsField.present) continue;

      if (facts.callArgumentsSeen)
        throw new RenderFault("resume-source", "An ordinary Query use repeats its argument row");

      const encodedArgs = readDenseOrdinaryResumeArray(argsField.value, "arguments");
      const arity = readOwnResumeField(row, "argumentArity").value;
      const inputSupplied = readOwnResumeField(row, "inputSupplied").value;
      const optionsSupplied = readOwnResumeField(row, "optionsSupplied").value;

      if (
        typeof arity !== "number" ||
        !Number.isSafeInteger(arity) ||
        arity < 0 ||
        arity > 2 ||
        arity !== encodedArgs.length ||
        typeof inputSupplied !== "boolean" ||
        inputSupplied !== arity > 0 ||
        typeof optionsSupplied !== "boolean" ||
        optionsSupplied !== arity > 1
      )
        throw new RenderFault(
          "resume-source",
          "An ordinary Query argument row lost its call arity or flags",
        );

      const valuesDecoded: unknown[] = [];

      for (let argumentIndex = 0; argumentIndex < encodedArgs.length; argumentIndex++) {
        valuesDecoded[argumentIndex] = decode(encodedArgs[argumentIndex]);
      }

      const frozenValues = Object.freeze(valuesDecoded);

      values.set(
        key,
        Object.freeze({
          ownerId,
          useId,
          componentId,
          role,
          values: frozenValues,
          argumentArity: arity,
          inputSupplied,
          optionsSupplied,
        }),
      );
      facts.callArgumentsSeen = true;
    }

    for (const key of queryKeys) {
      const facts = rowFacts.get(key)!;

      if (!facts.callArgumentsSeen || !values.has(key))
        throw new RenderFault(
          "resume-source",
          "An ordinary Query source has no authentic call-argument row",
        );
    }

    assertQueryTransferShape(sidecar);
  }

  ordinaryResumeQueryArguments.set(candidate, values);

  candidate.rootOwner.onRelease(() => {
    ordinaryResumeQueryArguments.delete(candidate);
  });
}

interface OrdinaryResumeFeedInvocationArguments {
  readonly ownerId: string;
  readonly useId: string;
  readonly componentId: string;
  readonly values: readonly unknown[];
  readonly argumentArity: number;
  readonly inputSupplied: boolean;
  readonly optionsSupplied: boolean;
  readonly primary: boolean;
}

const ordinaryResumeFeedArguments = new WeakMap<
  import("./resume.ts").ResumePreparationCandidate,
  ReadonlyMap<string, OrdinaryResumeFeedInvocationArguments>
>();

interface OrdinaryResumeFeedProjectionInvocationArguments {
  readonly ownerId: string;
  readonly useId: string;
  readonly componentId: string;
  readonly baseUseId: string;
  readonly baseComponentId: string;
  readonly projectionOrdinal: number;
  readonly argumentArity: number;
  readonly policyKind: "reduce";
  readonly initial: unknown;
  readonly record: ComponentResumeRecord;
  readonly bindings: readonly OrdinaryResumeFeedProjectionBinding[];
  readonly sourceCaptures: readonly OrdinaryResumeFeedProjectionBinding[];
}

interface OrdinaryResumeFeedProjectionBinding {
  readonly bindingId: string;
  readonly captureId: string;
  readonly bridgeToken: object;
  readonly bridgeMutable: boolean;
}

const ordinaryResumeFeedProjectionArguments = new WeakMap<
  import("./resume.ts").ResumePreparationCandidate,
  ReadonlyMap<string, OrdinaryResumeFeedProjectionInvocationArguments>
>();

function readOrdinaryFeedProjectionCaptureBindings(
  records: readonly ComponentResumeRecord[],
  ownerId: string,
  componentId: string,
  rawBindings: unknown,
): {
  readonly record: ComponentResumeRecord;
  readonly bindings: readonly OrdinaryResumeFeedProjectionBinding[];
} {
  let record: ComponentResumeRecord | undefined;

  for (let index = 0; index < records.length; index++) {
    const candidate = records[index]!;

    if (candidate.owner !== ownerId || candidate.componentId !== componentId) continue;

    if (record)
      throw new RenderFault("resume-source", "A projected Feed has duplicate component records");

    record = candidate;
  }

  if (!record)
    throw new RenderFault("resume-source", "A projected Feed has no exact component record");

  const captureField = readOwnResumeField(record as object, "captures");

  if (!captureField.present)
    throw new RenderFault("resume-capture", "A projected Feed component has no own capture table");

  const captures = readDenseOrdinaryResumeArray(
    captureField.value,
    "projected Feed component captures",
  );
  const rows = readDenseOrdinaryResumeArray(rawBindings, "projected Feed bridge rows");
  const bindingIds = new Set<string>();
  const captureIds = new Set<string>();
  const bindings: OrdinaryResumeFeedProjectionBinding[] = [];

  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];

    if (typeof row !== "object" || row === null || Array.isArray(row))
      throw new RenderFault("resume-capture", "A projected Feed bridge row is malformed");

    const bindingId = readOwnResumeField(row, "bindingId").value;
    const captureId = readOwnResumeField(row, "captureId").value;

    if (
      typeof bindingId !== "string" ||
      !bindingId ||
      typeof captureId !== "string" ||
      !captureId ||
      bindingIds.has(bindingId) ||
      captureIds.has(captureId)
    )
      throw new RenderFault(
        "resume-capture",
        "A projected Feed bridge row has duplicate or invalid identity",
      );

    bindingIds.add(bindingId);
    captureIds.add(captureId);
    let match: object | undefined;
    let bindingCount = 0;

    for (let captureIndex = 0; captureIndex < captures.length; captureIndex++) {
      const capture = captures[captureIndex];

      if (typeof capture !== "object" || capture === null || Array.isArray(capture)) continue;

      if (readOwnResumeField(capture, "bindingId").value === bindingId) {
        bindingCount++;
        if (readOwnResumeField(capture, "id").value === captureId) match = capture;
      }
    }

    if (bindingCount !== 1 || !match)
      throw new RenderFault(
        "resume-capture",
        "A projected Feed bridge row has no unique exact capture",
      );

    const token = readOwnResumeField(match, "bridgeToken");
    const mutable = readOwnResumeField(match, "bridgeMutable");

    if (
      !token.present ||
      token.value === null ||
      typeof token.value !== "object" ||
      !mutable.present ||
      typeof mutable.value !== "boolean"
    )
      throw new RenderFault("resume-capture", "A projected Feed capture has no bridge identity");

    bindings.push(
      Object.freeze({
        bindingId,
        captureId,
        bridgeToken: token.value,
        bridgeMutable: mutable.value,
      }),
    );
  }

  return Object.freeze({ record, bindings: Object.freeze(bindings) });
}

function readOrdinaryFeedProjectionSourceCaptures(
  records: readonly ComponentResumeRecord[],
  ownerId: string,
  componentId: string,
  useId: string,
  rawBindings: unknown,
): {
  readonly record: ComponentResumeRecord;
  readonly sourceCaptures: readonly OrdinaryResumeFeedProjectionBinding[];
} {
  const association = readOrdinaryFeedProjectionCaptureBindings(
    records,
    ownerId,
    componentId,
    rawBindings,
  );

  for (const binding of association.bindings) {
    let found: object | undefined;

    for (const capture of readDenseOrdinaryResumeArray(
      readOwnResumeField(association.record as object, "captures").value,
      "projected Feed component captures",
    )) {
      if (
        typeof capture !== "object" ||
        capture === null ||
        Array.isArray(capture) ||
        readOwnResumeField(capture, "id").value !== binding.captureId ||
        readOwnResumeField(capture, "bindingId").value !== binding.bindingId
      )
        continue;

      if (found)
        throw new RenderFault("resume-capture", "A projected Feed source capture is duplicated");

      found = capture;
    }

    if (
      !found ||
      readOwnResumeField(found, "kind").value !== "value" ||
      readOwnResumeField(found, "value").value !== undefined ||
      readOwnResumeField(found, "sourceUseAlias").value !== "projected-feed" ||
      readOwnResumeField(found, "sourceKind").value !== "feed" ||
      readOwnResumeField(found, "sourceOwnerId").value !== ownerId ||
      readOwnResumeField(found, "sourceConsumerOwnerId").value !== ownerId ||
      readOwnResumeField(found, "sourceUseId").value !== useId ||
      readOwnResumeField(found, "sourceComponentId").value !== componentId
    )
      throw new RenderFault(
        "resume-capture",
        "A projected Feed source capture changed its exact marker coordinates",
      );
  }

  return Object.freeze({ record: association.record, sourceCaptures: association.bindings });
}

function recheckOrdinaryFeedProjectionCaptureBindings(
  record: ComponentResumeRecord,
  bindings: readonly OrdinaryResumeFeedProjectionBinding[],
): void {
  const captureField = readOwnResumeField(record as object, "captures");

  if (!captureField.present)
    throw new RenderFault("resume-capture", "A projected Feed component lost its capture table");

  const captures = readDenseOrdinaryResumeArray(
    captureField.value,
    "projected Feed component captures",
  );
  const bindingIds = new Set<string>();
  const captureIds = new Set<string>();

  for (let index = 0; index < bindings.length; index++) {
    const binding = bindings[index]!;

    if (
      !binding.bindingId ||
      !binding.captureId ||
      bindingIds.has(binding.bindingId) ||
      captureIds.has(binding.captureId)
    )
      throw new RenderFault("resume-capture", "A projected Feed bridge recipe changed identity");

    bindingIds.add(binding.bindingId);
    captureIds.add(binding.captureId);
    let bindingCount = 0;
    let exactCount = 0;

    for (let captureIndex = 0; captureIndex < captures.length; captureIndex++) {
      const capture = captures[captureIndex];

      if (typeof capture !== "object" || capture === null || Array.isArray(capture)) continue;
      if (readOwnResumeField(capture, "bindingId").value !== binding.bindingId) continue;
      bindingCount++;
      if (readOwnResumeField(capture, "id").value !== binding.captureId) continue;
      const token = readOwnResumeField(capture, "bridgeToken");
      const mutable = readOwnResumeField(capture, "bridgeMutable");

      if (
        token.present &&
        token.value === binding.bridgeToken &&
        mutable.present &&
        mutable.value === binding.bridgeMutable
      )
        exactCount++;
    }

    if (bindingCount !== 1 || exactCount !== 1)
      throw new RenderFault(
        "resume-capture",
        "A projected Feed bridge no longer matches its capture row",
      );
  }
}

/** @internal Bind original base Feed arguments to one ordinary candidate and its decoder arena. */
/** @internal Bind original base arguments and reduce-policy values through one ordinary decoder arena. */
export function prepareOrdinaryResumeFeedArguments(
  candidate: import("./resume.ts").ResumePreparationCandidate,
  sidecar: unknown,
  decode: (value: unknown) => unknown,
  records: readonly ComponentResumeRecord[],
  definitions: ReadonlyMap<string, ComponentResumeDescriptor>,
): void {
  candidate.assertCurrent();

  if (candidate.kind !== "ordinary")
    throw new RenderFault(
      "resume-source",
      "Ordinary Feed arguments require an ordinary receiver candidate",
    );

  if (
    ordinaryResumeFeedArguments.has(candidate) ||
    ordinaryResumeFeedProjectionArguments.has(candidate)
  )
    throw new RenderFault(
      "resume-source",
      "Ordinary Feed arguments were already bound to this candidate",
    );

  const expected = new Map<string, string>();

  for (let recordIndex = 0; recordIndex < records.length; recordIndex++) {
    const record = records[recordIndex]!;

    if (!candidate.owners.has(record.owner))
      throw new RenderFault(
        "resume-source",
        "An ordinary Feed descriptor has no exact receiver Owner",
      );

    const descriptor = definitions.get(record.componentId);

    if (!descriptor)
      throw new RenderFault(
        "resume-source",
        "An ordinary Feed descriptor has no exact component definition",
      );

    const uses = descriptor.sourceUses;

    if (uses === undefined) continue;

    if (!Array.isArray(uses))
      throw new RenderFault(
        "resume-source",
        "An ordinary Feed descriptor has malformed checked uses",
      );

    for (let useIndex = 0; useIndex < uses.length; useIndex++) {
      const use = uses[useIndex]!;

      if (use.kind !== "feed") continue;

      if (typeof use.id !== "string" || !use.id || use.component !== record.componentId)
        throw new RenderFault(
          "resume-source",
          "An ordinary Feed descriptor lost its exact checked use",
        );

      const key = ordinaryResumeQueryArgumentKey(record.owner, use.id);

      if (expected.has(key))
        throw new RenderFault("resume-source", "An ordinary Feed checked use is duplicated");

      expected.set(key, record.componentId);
    }
  }

  const rowsByGroup = new Map<
    string,
    {
      baseRows: number;
      projectionRows: number;
      primaryRows: number;
      readonly baseUseKeys: Set<string>;
      readonly projectionOrdinals: Set<number>;
      readonly projectionBaseKeys: string[];
    }
  >();
  const values = new Map<string, OrdinaryResumeFeedInvocationArguments>();
  const projectedValues = new Map<string, OrdinaryResumeFeedProjectionInvocationArguments>();
  const encodedBaseRows: {
    readonly key: string;
    readonly ownerId: string;
    readonly useId: string;
    readonly componentId: string;
    readonly arguments: readonly unknown[];
    readonly argumentArity: number;
    readonly inputSupplied: boolean;
    readonly optionsSupplied: boolean;
    readonly primary: boolean;
  }[] = [];
  const encodedProjectionRows: {
    readonly key: string;
    readonly ownerId: string;
    readonly useId: string;
    readonly componentId: string;
    readonly baseUseId: string;
    readonly baseComponentId: string;
    readonly group: string;
    readonly ordinal: number;
    readonly policyKind: "reduce";
    readonly initial: unknown;
    readonly record: ComponentResumeRecord;
    readonly bindings: readonly OrdinaryResumeFeedProjectionBinding[];
    readonly sourceCaptures: readonly OrdinaryResumeFeedProjectionBinding[];
  }[] = [];

  if (sidecar !== undefined) {
    if (typeof sidecar !== "object" || sidecar === null || Array.isArray(sidecar))
      throw new RenderFault("resume-source", "Ordinary Feed sidecar is malformed");

    const imageField = readOwnResumeField(sidecar, "image");

    if (
      !imageField.present ||
      typeof imageField.value !== "object" ||
      imageField.value === null ||
      Array.isArray(imageField.value)
    )
      throw new RenderFault("resume-source", "Ordinary Feed sidecar has no own Native image");

    const image = imageField.value as object;
    const graphRowsField = readOwnResumeField(image, "graphs");
    const storeRowsField = readOwnResumeField(image, "stores");
    const positionRowsField = readOwnResumeField(image, "positioned");
    const feedRowsField = readOwnResumeField(sidecar, "feeds");

    if (
      !graphRowsField.present ||
      !storeRowsField.present ||
      (feedRowsField.present &&
        feedRowsField.value !== undefined &&
        !Array.isArray(feedRowsField.value))
    )
      throw new RenderFault(
        "resume-source",
        "Ordinary Feed sidecar has incomplete Native correspondence",
      );

    const graphRows = readDenseOrdinaryResumeArray(graphRowsField.value, "graph table");
    const storeRows = readDenseOrdinaryResumeArray(storeRowsField.value, "store table");
    const positionRows =
      !positionRowsField.present || positionRowsField.value === undefined
        ? []
        : readDenseOrdinaryResumeArray(positionRowsField.value, "position table");
    const feedRows =
      feedRowsField.value === undefined
        ? []
        : readDenseOrdinaryResumeArray(feedRowsField.value, "Feed rows");

    const stores = new Map<string, { kind: unknown; graph: unknown }>();

    for (let index = 0; index < storeRows.length; index++) {
      const row = storeRows[index];

      if (typeof row !== "object" || row === null || Array.isArray(row))
        throw new RenderFault("resume-source", "An ordinary Feed Store row is malformed");

      const slot = readOwnResumeField(row, "slot").value;
      const kind = readOwnResumeField(row, "kind").value;
      const graph = readOwnResumeField(row, "graph").value;

      if (
        typeof slot !== "string" ||
        !slot ||
        typeof graph !== "number" ||
        !Number.isSafeInteger(graph) ||
        graph < 0 ||
        graph >= graphRows.length ||
        stores.has(slot)
      )
        throw new RenderFault(
          "resume-source",
          "An ordinary Feed Store row has invalid Native coordinates",
        );

      stores.set(slot, { kind, graph });
    }

    const positions = new Map<string, { store: string; projections: number }>();

    for (let index = 0; index < positionRows.length; index++) {
      const row = positionRows[index];

      if (typeof row !== "object" || row === null || Array.isArray(row))
        throw new RenderFault("resume-source", "An ordinary Feed position row is malformed");

      const slot = readOwnResumeField(row, "slot").value;
      const store = readOwnResumeField(row, "store").value;
      const projections = readOwnResumeField(row, "projections").value;

      if (
        typeof slot !== "string" ||
        !slot ||
        typeof store !== "string" ||
        !store ||
        typeof projections !== "number" ||
        !Number.isSafeInteger(projections) ||
        projections < 0 ||
        positions.has(slot)
      )
        throw new RenderFault(
          "resume-source",
          "An ordinary Feed position row has invalid Native coordinates",
        );

      const nativeStore = stores.get(store);

      if (!nativeStore || nativeStore.kind !== "stream")
        throw new RenderFault(
          "resume-source",
          "An ordinary Feed position has no actual StreamStore row",
        );

      positions.set(slot, { store, projections });
    }

    for (let index = 0; index < feedRows.length; index++) {
      const row = feedRows[index];

      if (typeof row !== "object" || row === null || Array.isArray(row))
        throw new RenderFault("resume-source", "An ordinary Feed row is malformed");

      const ownerId = readOwnResumeField(row, "ownerId").value;
      const useId = readOwnResumeField(row, "useId").value;
      const componentId = readOwnResumeField(row, "componentId").value;
      const graph = readOwnResumeField(row, "graph").value;
      const group = readOwnResumeField(row, "group").value;
      const storeSlot = readOwnResumeField(row, "storeSlot").value;
      const primary = readOwnResumeField(row, "primary").value;
      const projection = readOwnResumeField(row, "projection");

      if (
        typeof ownerId !== "string" ||
        !ownerId ||
        typeof useId !== "string" ||
        !useId ||
        typeof componentId !== "string" ||
        !componentId ||
        !candidate.owners.has(ownerId) ||
        typeof graph !== "number" ||
        !Number.isSafeInteger(graph) ||
        graph < 0 ||
        graph >= graphRows.length ||
        typeof group !== "string" ||
        !group ||
        typeof storeSlot !== "string" ||
        !storeSlot ||
        typeof primary !== "boolean"
      )
        throw new RenderFault(
          "resume-source",
          "An ordinary Feed row has invalid own-data metadata",
        );

      const expectedComponent = expected.get(ordinaryResumeQueryArgumentKey(ownerId, useId));

      if (expectedComponent !== componentId)
        throw new RenderFault(
          "resume-source",
          "An ordinary Feed row has no exact compiled component/use pair",
        );

      const position = positions.get(group);
      const store = stores.get(storeSlot);

      if (
        !position ||
        position.store !== storeSlot ||
        !store ||
        store.kind !== "stream" ||
        store.graph !== graph
      )
        throw new RenderFault(
          "resume-source",
          "An ordinary Feed row does not match its Native group and Store",
        );

      const groupState = rowsByGroup.get(group) ?? {
        baseRows: 0,
        projectionRows: 0,
        primaryRows: 0,
        baseUseKeys: new Set<string>(),
        projectionOrdinals: new Set<number>(),
        projectionBaseKeys: [],
      };

      if (primary) {
        if (projection.present)
          throw new RenderFault(
            "resume-source",
            "An ordinary Feed primary row cannot be a projection",
          );

        groupState.primaryRows++;
      }

      const key = ordinaryResumeQueryArgumentKey(ownerId, useId);

      if (projection.present) {
        const ordinal = projection.value;
        const baseUseId = readOwnResumeField(row, "baseUseId");
        const baseComponentId = readOwnResumeField(row, "baseComponentId");
        const policyKind = readOwnResumeField(row, "policyKind");
        const policyInitial = readOwnResumeField(row, "policyInitial");

        if (
          typeof ordinal !== "number" ||
          !Number.isSafeInteger(ordinal) ||
          ordinal < 0 ||
          ordinal >= position.projections ||
          groupState.projectionOrdinals.has(ordinal) ||
          !baseUseId.present ||
          typeof baseUseId.value !== "string" ||
          !baseUseId.value ||
          baseUseId.value === useId ||
          !baseComponentId.present ||
          baseComponentId.value !== componentId ||
          expected.get(ordinaryResumeQueryArgumentKey(ownerId, baseUseId.value)) !== componentId ||
          policyKind.value !== "reduce" ||
          !policyInitial.present ||
          readOwnResumeField(row, "callArguments").present ||
          readOwnResumeField(row, "argumentArity").present ||
          readOwnResumeField(row, "inputSupplied").present ||
          readOwnResumeField(row, "optionsSupplied").present
        )
          throw new RenderFault(
            "resume-source",
            "An ordinary Feed projection has no exact reduce-policy row",
          );

        const captureBindingsField = readOwnResumeField(row, "captureBindings");

        if (!captureBindingsField.present)
          throw new RenderFault(
            "resume-capture",
            "An ordinary Feed projection has no bridge-to-capture rows",
          );

        const captureAssociation = readOrdinaryFeedProjectionCaptureBindings(
          records,
          ownerId,
          componentId,
          captureBindingsField.value,
        );
        const sourceCapturesField = readOwnResumeField(row, "sourceCaptures");

        if (!sourceCapturesField.present)
          throw new RenderFault(
            "resume-capture",
            "An ordinary Feed projection has no source-capture rows",
          );

        const sourceCaptureAssociation = readOrdinaryFeedProjectionSourceCaptures(
          records,
          ownerId,
          componentId,
          useId,
          sourceCapturesField.value,
        );

        if (sourceCaptureAssociation.record !== captureAssociation.record)
          throw new RenderFault(
            "resume-capture",
            "Projection source and step captures use different component records",
          );

        groupState.projectionRows++;
        groupState.projectionOrdinals.add(ordinal);
        groupState.projectionBaseKeys.push(
          ordinaryResumeQueryArgumentKey(ownerId, baseUseId.value),
        );

        if (projectedValues.has(key) || encodedProjectionRows.some((entry) => entry.key === key))
          throw new RenderFault("resume-source", "An ordinary Feed projection use is duplicated");

        encodedProjectionRows.push({
          key,
          ownerId,
          useId,
          componentId,
          baseUseId: baseUseId.value,
          baseComponentId: baseComponentId.value,
          group,
          ordinal,
          policyKind: "reduce",
          initial: policyInitial.value,
          record: captureAssociation.record,
          bindings: captureAssociation.bindings,
          sourceCaptures: sourceCaptureAssociation.sourceCaptures,
        });
      } else {
        groupState.baseRows++;
        groupState.baseUseKeys.add(key);

        if (encodedBaseRows.some((entry) => entry.key === key))
          throw new RenderFault(
            "resume-source",
            "An ordinary Feed checked use has duplicate argument rows",
          );

        const argumentsField = readOwnResumeField(row, "callArguments");
        const arity = readOwnResumeField(row, "argumentArity").value;
        const inputSupplied = readOwnResumeField(row, "inputSupplied").value;
        const optionsSupplied = readOwnResumeField(row, "optionsSupplied").value;

        if (
          !argumentsField.present ||
          typeof arity !== "number" ||
          !Number.isSafeInteger(arity) ||
          arity < 0 ||
          arity > 2 ||
          typeof inputSupplied !== "boolean" ||
          inputSupplied !== arity > 0 ||
          typeof optionsSupplied !== "boolean" ||
          optionsSupplied !== arity > 1 ||
          readOwnResumeField(row, "policyInitial").present ||
          readOwnResumeField(row, "policyKind").present ||
          readOwnResumeField(row, "baseUseId").present ||
          readOwnResumeField(row, "baseComponentId").present ||
          readOwnResumeField(row, "captureBindings").present ||
          readOwnResumeField(row, "sourceCaptures").present
        )
          throw new RenderFault(
            "resume-source",
            "An ordinary base Feed row lost its exact original call arity",
          );

        const encoded = readDenseOrdinaryResumeArray(argumentsField.value, "Feed arguments");

        if (encoded.length !== arity)
          throw new RenderFault("resume-source", "An ordinary Feed argument tuple changed arity");

        encodedBaseRows.push({
          key,
          ownerId,
          useId,
          componentId,
          arguments: encoded,
          argumentArity: arity,
          inputSupplied,
          optionsSupplied,
          primary,
        });
      }

      rowsByGroup.set(group, groupState);
    }

    for (const [group, position] of positions) {
      const groupRows = rowsByGroup.get(group);

      if (
        !groupRows ||
        groupRows.baseRows === 0 ||
        groupRows.primaryRows !== 1 ||
        groupRows.projectionRows !== position.projections ||
        groupRows.projectionOrdinals.size !== position.projections
      )
        throw new RenderFault(
          "resume-source",
          "An ordinary positioned Feed group has incomplete base/projection rows",
        );

      for (const baseKey of groupRows.projectionBaseKeys)
        if (!groupRows.baseUseKeys.has(baseKey))
          throw new RenderFault(
            "resume-source",
            "A projected Feed row has no exact selected base-use row",
          );

      for (let ordinal = 0; ordinal < position.projections; ordinal++)
        if (!groupRows.projectionOrdinals.has(ordinal))
          throw new RenderFault(
            "resume-source",
            "A projected Feed row lost its actual Native ordinal",
          );
    }

    for (let rowIndex = 0; rowIndex < encodedBaseRows.length; rowIndex++) {
      const entry = encodedBaseRows[rowIndex]!;
      const decoded: unknown[] = [];

      for (let argumentIndex = 0; argumentIndex < entry.arguments.length; argumentIndex++)
        decoded[argumentIndex] = decode(entry.arguments[argumentIndex]);

      values.set(
        entry.key,
        Object.freeze({
          ownerId: entry.ownerId,
          useId: entry.useId,
          componentId: entry.componentId,
          values: Object.freeze(decoded),
          argumentArity: entry.argumentArity,
          inputSupplied: entry.inputSupplied,
          optionsSupplied: entry.optionsSupplied,
          primary: entry.primary,
        }),
      );
    }

    for (const entry of encodedProjectionRows) {
      const initial = decode(entry.initial);

      projectedValues.set(
        entry.key,
        Object.freeze({
          ownerId: entry.ownerId,
          useId: entry.useId,
          componentId: entry.componentId,
          baseUseId: entry.baseUseId,
          baseComponentId: entry.baseComponentId,
          projectionOrdinal: entry.ordinal,
          argumentArity: 1,
          policyKind: entry.policyKind,
          initial,
          record: entry.record,
          bindings: entry.bindings,
          sourceCaptures: entry.sourceCaptures,
        }),
      );
    }
  }

  candidate.assertCurrent();
  ordinaryResumeFeedArguments.set(candidate, values);
  ordinaryResumeFeedProjectionArguments.set(candidate, projectedValues);
  candidate.rootOwner.onRelease(() => {
    ordinaryResumeFeedArguments.delete(candidate);
    ordinaryResumeFeedProjectionArguments.delete(candidate);
  });
}

type ChannelAddress = RequiredChannelRow & {
  readonly key: string;
  readonly reference: string;
};

interface PageChannelCall {
  readonly candidate: import("./resume.ts").ResumePreparationCandidate;
  readonly row: ChannelAddress;
  readonly opening: unknown;
  readonly owner: Owner;
  source?: ActualResumeSource;
  recheck?: () => void;
  claimed: boolean;
}

const pageChannels = new WeakMap<Owner, Map<string, PageChannelCall>>();
const pageChannelReads = new WeakMap<object, { entry: PageChannelCall; store: object }>();

/** @internal Limit the temporary read scope to Owners with prepared page Channels. */
export function hasPageChannelCalls(owner: Owner): boolean {
  return pageChannels.has(owner);
}

/** @internal Match the exact signal and Store submitted in this ordinary candidate's native cut. */
export function matchesPageChannelRead(owner: Owner, target: object, store: object): boolean {
  const read = pageChannelReads.get(target);

  if (!read || read.store !== store) return false;
  const { entry } = read;

  return (
    entry.owner === owner &&
    entry.candidate === sourceCandidatesByOwner.get(owner) &&
    entry.candidate.kind === "ordinary" &&
    entry.candidate.owners.get(owner.identity) === owner &&
    pageChannels.get(owner)?.get(entry.row.useId) === entry
  );
}
const channelRowsByCandidate = new WeakMap<
  object,
  WeakMap<object, ReadonlyMap<string, PageChannelCall>>
>();

function channelAddressId(graph: number, reference: string, key: string): string {
  return JSON.stringify([graph, reference, key]);
}

function channelRows(sidecar: object): ChannelAddress[] {
  const image = readOwnResumeField(sidecar, "image").value;
  const fields = readOwnResumeField(sidecar, "channels");

  if (typeof image !== "object" || !image || Array.isArray(image))
    throw new RenderFault("resume-source", "Missing the native image for Channel adoption");

  const version = readOwnResumeField(image, "version").value;
  const streams = readOwnResumeField(image, "scopedStreams");

  if (version !== 3 && !streams.present && !fields.present) return [];

  if (version !== 3 || !streams.present || !fields.present)
    throw new RenderFault("resume-source", "Scoped Channels require a version three transfer");

  const graphs = readDenseOrdinaryResumeArray(readOwnResumeField(image, "graphs").value, "graphs");
  const slots = new Map<string, { graph: number; key: string; reference: string }>();
  const addresses = new Set<string>();

  for (const item of readDenseOrdinaryResumeArray(streams.value, "scoped Streams")) {
    if (!item || typeof item !== "object" || Array.isArray(item))
      throw new RenderFault("resume-source", "Invalid scoped Stream");

    const slot = readOwnResumeField(item, "slot").value;
    const graph = readOwnResumeField(item, "graph").value;
    const address = readOwnResumeField(item, "address").value;

    if (
      typeof slot !== "string" ||
      !slot ||
      slots.has(slot) ||
      typeof graph !== "number" ||
      !Number.isSafeInteger(graph) ||
      graph < 0 ||
      graph >= graphs.length ||
      !address ||
      typeof address !== "object" ||
      Array.isArray(address) ||
      readOwnResumeField(address, "kind").value !== "stream-binding"
    )
      throw new RenderFault("resume-source", "Invalid Channel Store address");

    const key = readOwnResumeField(address, "key").value;
    const reference = readOwnResumeField(address, "reference").value;

    if (typeof key !== "string" || !key || typeof reference !== "string" || !reference)
      throw new RenderFault("resume-source", "Missing the original Channel binding or key");

    const id = channelAddressId(graph, reference, key);

    if (addresses.has(id))
      throw new RenderFault("resume-source", "A Channel address has two native Store slots");

    addresses.add(id);
    slots.set(slot, { graph, key, reference });
  }

  const result: ChannelAddress[] = [];
  const covered = new Set<string>();
  const uses = new Set<string>();

  for (const entry of readDenseOrdinaryResumeArray(fields.value, "Channel uses")) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry))
      throw new RenderFault("resume-source", "Invalid Channel use");

    const required = (field: string): string => {
      const value = readOwnResumeField(entry, field).value;

      if (typeof value !== "string" || !value)
        throw new RenderFault("resume-source", "Missing a checked Channel use field");

      return value;
    };
    const ownerId = required("ownerId");
    const useId = required("useId");
    const componentId = required("componentId");
    const memberName = required("memberName");
    const storeSlot = required("storeSlot");
    const slot = slots.get(storeSlot);
    const opening = readOwnResumeField(entry, "opening");
    const id = ordinaryResumeQueryArgumentKey(ownerId, useId);

    if (
      !slot ||
      slot.graph !== readOwnResumeField(entry, "graph").value ||
      !opening.present ||
      uses.has(id)
    )
      throw new RenderFault("resume-source", "A Channel use lost its unique Store correspondence");

    uses.add(id);
    covered.add(storeSlot);
    result.push(
      Object.freeze({
        ownerId,
        useId,
        componentId,
        memberName,
        storeSlot,
        opening: opening.value as ResumeValue,
        ...slot,
      }),
    );
  }

  if (!slots.size || covered.size !== slots.size)
    throw new RenderFault("resume-source", "Each scoped Store needs an actual checked Channel use");

  return result;
}

/** Bind saved openings to this exact page candidate before running any source factory. @internal */
export function prepareResumeChannelArguments(
  candidate: import("./resume.ts").ResumePreparationCandidate,
  sidecar: unknown,
  decode: (value: unknown) => unknown,
  records: readonly ComponentResumeRecord[],
  definitions: ReadonlyMap<string, ComponentResumeDescriptor>,
): void {
  if (typeof sidecar !== "object" || sidecar === null) return;

  const rows = channelRows(sidecar);

  if (rows.length === 0) return;

  candidate.assertCurrent();
  const stages = channelRowsByCandidate.get(candidate) ?? new WeakMap();
  const entries = new Map<string, PageChannelCall>();

  if (stages.has(sidecar))
    throw new RenderFault("resume-source", "This Channel handoff has already been prepared");

  for (const row of rows) {
    const owner = candidate.owners.get(row.ownerId);
    const descriptor = definitions.get(row.componentId);
    const matching = descriptor?.sourceUses?.filter(
      (use) => use.id === row.useId && use.component === row.componentId && use.kind === "channel",
    );

    if (
      !owner ||
      owner.identity !== row.ownerId ||
      matching?.length !== 1 ||
      !records.some(
        (record) => record.owner === row.ownerId && record.componentId === row.componentId,
      ) ||
      pageChannels.get(owner)?.has(row.useId)
    )
      throw new RenderFault("resume-source", "A Channel has no unique local component and use");

    const opening = decode(row.opening);

    candidate.assertCurrent();
    entries.set(ordinaryResumeQueryArgumentKey(row.ownerId, row.useId), {
      candidate,
      row,
      opening,
      owner,
      claimed: false,
    });
  }

  for (const entry of entries.values()) {
    let roster = pageChannels.get(entry.owner);

    if (!roster) {
      roster = new Map();
      pageChannels.set(entry.owner, roster);
      entry.owner.onRelease(() => pageChannels.delete(entry.owner));
    }

    if (roster.has(entry.row.useId))
      throw new RenderFault("resume-source", "A Channel use was rebound during decoding");

    roster.set(entry.row.useId, entry);
  }

  stages.set(sidecar, entries);
  channelRowsByCandidate.set(candidate, stages);
}

/** Prepare the original imported Channel member using the saved argument and key. @internal */
export function prepareResumeChannelFromCandidate<T>(
  owner: Owner,
  use: ResumeSourceUse,
  rawImportedMarker: unknown,
  literalMemberName: string,
  construct: (member: Function, receiver: unknown, capturedArgs: readonly unknown[]) => T,
  observationCohort?: PassiveQueryObservationCohort,
): T {
  const candidate = preparingSourceCandidates.get(owner);
  const entry = pageChannels.get(owner)?.get(use.id);

  if (
    !candidate ||
    !entry ||
    entry.candidate !== candidate ||
    entry.claimed ||
    candidate.owners.get(owner.identity) !== owner ||
    use.kind !== "channel" ||
    entry.row.componentId !== use.component ||
    entry.row.memberName !== literalMemberName
  )
    throw new RenderFault("resume-source", "The Channel call has no matching page candidate");

  entry.claimed = true;
  candidate.assertCurrent();
  const capability = resolveProjectorFreeImportedChannelMember(
    owner,
    rawImportedMarker,
    literalMemberName,
  );

  if (
    !capability ||
    channelBindingReference(capability.member.graph, literalMemberName) !== entry.row.reference
  )
    throw new RenderFault("resume-source", "The original Channel Graph or member changed");

  const { graph, receiver, nativeMember, apiMember } = capability.member;
  const expected: ExpectedPassiveChannelCall = {
    graph,
    receiver,
    memberName: literalMemberName,
    nativeMember,
    opening: entry.opening,
    key: entry.row.key,
  };

  candidate.assertCurrent();
  capability.recheck();
  const value = recordResumeSourceAttempt(
    owner,
    use,
    () => construct(apiMember, receiver, Object.freeze([entry.opening])),
    undefined,
    expected,
    observationCohort,
  );
  const source = resolveActualResumeSource(owner, use.id, use.component, "channel");
  const channel = checkedChannelPreparation(source);
  const recheck = () => {
    candidate.assertCurrent();
    capability.recheck();

    if (
      pageChannels.get(owner)?.get(use.id) !== entry ||
      entry.source !== source ||
      source.use !== use ||
      source.actual !== value ||
      checkedChannelPreparation(source) !== channel ||
      channel.graph !== graph ||
      channel.receiver !== receiver ||
      channel.nativeMember !== nativeMember ||
      channel.memberName !== literalMemberName ||
      !Object.is(channel.opening, entry.opening) ||
      channel.key !== entry.row.key
    )
      throw new RenderFault(
        "resume-source",
        "A prepared Channel no longer matches the checked call",
      );
  };

  entry.source = source;
  entry.recheck = recheck;
  recheck();
  retainSourceCandidateOwner(owner, candidate);

  return value;
}

/** @internal Invoke one issuer-authenticated base Feed with its original arguments. */
export function prepareResumeFeedFromCandidate<T>(
  owner: Owner,
  use: ResumeSourceUse,
  rawImportedMarker: unknown,
  literalMemberName: string,
  construct: (member: Function, receiver: unknown, capturedArgs: readonly unknown[]) => T,
  observationCohort?: PassiveQueryObservationCohort,
): T {
  void observationCohort;
  owner.assertActive();
  const candidate = preparingSourceCandidates.get(owner);

  if (!candidate || candidate.kind !== "ordinary" || use.kind !== "feed")
    throw new RenderFault("resume-source", "A Feed call has no active ordinary source candidate");

  candidate.assertCurrent();

  if (
    candidate.owners.get(owner.identity) !== owner ||
    !use.id ||
    typeof use.component !== "string" ||
    !use.component
  )
    throw new RenderFault("resume-source", "A Feed call lost its exact candidate use");

  const supplied = ordinaryResumeFeedArguments
    .get(candidate)
    ?.get(ordinaryResumeQueryArgumentKey(owner.identity, use.id));

  if (!supplied || supplied.componentId !== use.component)
    throw new RenderFault(
      "resume-source",
      "A Feed call has no selected same-candidate base arguments",
    );

  const capability = resolveProjectorFreeImportedPositionedFeedMember(
    owner,
    use,
    rawImportedMarker,
    literalMemberName,
  );

  if (
    !capability ||
    capability.owner !== owner ||
    capability.checkedUse !== use ||
    typeof capability.member !== "function" ||
    capability.receiver === null ||
    typeof capability.receiver !== "object"
  )
    throw new RenderFault("resume-source", "A Feed member has no projector-free issuer capability");

  candidate.assertCurrent();
  capability.recheck();
  let value: T;

  try {
    value = recordResumeSourceAttempt(owner, use, () =>
      construct(capability.member, capability.receiver, supplied.values),
    );
  } catch (reason) {
    try {
      capability.recheck();
    } catch (cleanup) {
      throw new AggregateError([reason, cleanup], "Feed call and issuer recheck failed", {
        cause: reason,
      });
    }

    throw reason;
  }

  try {
    const feed = readActualFeedPreparation(owner, value, use);

    capability.recheck();
    candidate.assertCurrent();
    const facts = feed?.facts;

    if (
      !feed ||
      !facts ||
      feed.checkedUse !== use ||
      feed.view !== value ||
      facts.owner !== owner ||
      facts.graph !== capability.graph ||
      facts.declaration !== capability.definition ||
      facts.member !== capability.nativeMember ||
      facts.receiver !== capability.receiver ||
      facts.source !== capability.source ||
      !Array.isArray(facts.args) ||
      !Object.isFrozen(facts.args) ||
      facts.args.length !== supplied.argumentArity ||
      facts.inputSupplied !== supplied.inputSupplied ||
      facts.optionsSupplied !== supplied.optionsSupplied
    )
      throw new RenderFault(
        "resume-source",
        "The actual Feed call does not match its issuer capability and captured arguments",
      );

    for (let index = 0; index < facts.args.length; index++)
      if (!Object.is(facts.args[index], supplied.values[index]))
        throw new RenderFault(
          "resume-source",
          "The actual Feed call changed an original argument reference",
        );

    feed.recheck();
    capability.recheck();
    candidate.assertCurrent();
    const source = resumeSources.get(feed.view);

    if (!source || source.owner !== owner || source.use !== use || source.actual !== feed.view)
      throw new RenderFault("resume-source", "A Feed call has no exact retained candidate source");

    retainCandidateFeedCapabilityWitness(candidate, source, feed, capability);
    retainSourceCandidateOwner(owner, candidate);
  } catch (reason) {
    try {
      capability.recheck();
    } catch (cleanup) {
      throw new AggregateError([reason, cleanup], "Feed validation and issuer recheck failed", {
        cause: reason,
      });
    }

    throw reason;
  }

  return value;
}

/** @internal Invoke one checked Feed.project use over its actual prepared base view. */
export function prepareResumeFeedProjectionFromCandidate<T>(
  owner: Owner,
  preparedRecord: Pick<ComponentResumeRecord, "owner" | "componentId" | "captures">,
  projectUse: ResumeSourceUse,
  baseUse: ResumeSourceUse,
  baseView: unknown,
  onceReadMember: unknown,
  actualReceiver: unknown,
  recipe: object,
  construct: (
    member: Function,
    receiver: unknown,
    initial: unknown,
    bindingRows: readonly { readonly bindingId: string; readonly captureId: string }[],
  ) => T,
): T {
  owner.assertActive();
  const candidate = preparingSourceCandidates.get(owner);

  if (
    !candidate ||
    candidate.kind !== "ordinary" ||
    candidate.owners.get(owner.identity) !== owner ||
    projectUse.kind !== "feed" ||
    baseUse.kind !== "feed" ||
    typeof projectUse.id !== "string" ||
    !projectUse.id ||
    typeof baseUse.id !== "string" ||
    !baseUse.id ||
    !projectUse.component ||
    projectUse.component !== baseUse.component ||
    readOwnResumeField(preparedRecord as object, "owner").value !== owner.identity ||
    readOwnResumeField(preparedRecord as object, "componentId").value !== projectUse.component
  )
    throw new RenderFault(
      "resume-source",
      "A Feed projection has no exact active ordinary candidate use",
    );

  candidate.assertCurrent();

  if (
    baseView === null ||
    (typeof baseView !== "object" && typeof baseView !== "function") ||
    actualReceiver !== baseView ||
    typeof onceReadMember !== "function"
  )
    throw new RenderFault(
      "resume-source",
      "A Feed projection lost its once-read base member or receiver",
    );

  const baseSource = resolveActualResumeSource(owner, baseUse.id, baseUse.component, "feed");
  const baseFeed = readActualFeedPreparation(owner, baseView, baseUse);
  const baseWitness = candidateFeedCapabilityWitnesses.get(candidate)?.get(baseSource);

  if (
    !baseSource ||
    baseSource.owner !== owner ||
    baseSource.use !== baseUse ||
    baseSource.actual !== baseView ||
    !baseFeed ||
    baseFeed.view !== baseView ||
    baseFeed.checkedUse !== baseUse ||
    baseFeed.baseGroup.baseView !== baseView ||
    baseFeed.baseGroup.projectMember !== onceReadMember ||
    !baseWitness ||
    baseWitness.source !== baseSource ||
    baseWitness.owner !== owner
  )
    throw new RenderFault(
      "resume-source",
      "A Feed projection has no exact actual candidate base member",
    );

  recheckCandidateFeedCapabilityWitness(candidate, baseWitness, false);

  const supplied = ordinaryResumeFeedProjectionArguments
    .get(candidate)
    ?.get(ordinaryResumeQueryArgumentKey(owner.identity, projectUse.id));

  if (
    !supplied ||
    supplied.ownerId !== owner.identity ||
    supplied.useId !== projectUse.id ||
    supplied.componentId !== projectUse.component ||
    supplied.baseUseId !== baseUse.id ||
    supplied.baseComponentId !== baseUse.component ||
    supplied.policyKind !== "reduce" ||
    supplied.argumentArity !== 1
  )
    throw new RenderFault(
      "resume-source",
      "A Feed projection has no selected same-candidate reduce row",
    );

  const recipeKind = readOwnResumeField(recipe, "policyKind").value;
  const recipeFields = readDenseOrdinaryResumeArray(
    readOwnResumeField(recipe, "policyFields").value,
    "Feed projection recipe fields",
  );
  const recipeStepField = readOwnResumeField(recipe, "stepField").value;
  const recipeBindingIds = readDenseOrdinaryResumeArray(
    readOwnResumeField(recipe, "captureBindingIds").value,
    "Feed projection recipe bindings",
  );

  if (
    recipeKind !== "reduce" ||
    recipeFields.length !== 1 ||
    recipeFields[0] !== "initial" ||
    recipeStepField !== "step" ||
    recipeBindingIds.some((id) => typeof id !== "string" || !id) ||
    recipeBindingIds.length !== new Set(recipeBindingIds).size
  )
    throw new RenderFault(
      "resume-source",
      "A Feed projection recipe is outside the canonical reduce subset",
    );

  if (
    supplied.record !== preparedRecord ||
    supplied.record.owner !== owner.identity ||
    supplied.record.componentId !== projectUse.component ||
    supplied.bindings.length !== recipeBindingIds.length ||
    !Object.isFrozen(supplied.bindings)
  )
    throw new RenderFault(
      "resume-capture",
      "A Feed projection recipe has no exact admitted response record",
    );

  recheckOrdinaryFeedProjectionCaptureBindings(supplied.record, supplied.bindings);
  recheckOrdinaryFeedProjectionCaptureBindings(supplied.record, supplied.sourceCaptures);
  const bindingRows: { readonly bindingId: string; readonly captureId: string }[] = [];

  for (let index = 0; index < recipeBindingIds.length; index++) {
    const bindingId = recipeBindingIds[index] as string;
    const binding = supplied.bindings[index]!;

    if (binding.bindingId !== bindingId)
      throw new RenderFault(
        "resume-capture",
        "A Feed projection recipe changed its admitted binding order",
      );

    bindingRows.push(Object.freeze({ bindingId, captureId: binding.captureId }));
  }

  const frozenBindingRows = Object.freeze(bindingRows);

  candidate.assertCurrent();
  baseFeed.recheck();
  recheckOrdinaryFeedProjectionCaptureBindings(supplied.record, supplied.bindings);
  let value: T;

  try {
    value = recordResumeSourceAttempt(owner, projectUse, () =>
      construct(onceReadMember, baseView, supplied.initial, frozenBindingRows),
    );
  } catch (reason) {
    try {
      recheckCandidateFeedCapabilityWitness(candidate, baseWitness, false);
    } catch (cleanup) {
      throw new AggregateError([reason, cleanup], "Feed projection and base recheck failed", {
        cause: reason,
      });
    }

    throw reason;
  }

  try {
    const source =
      (typeof value === "object" && value !== null) || typeof value === "function"
        ? resumeSources.get(value as object)
        : undefined;
    const feed = source ? readActualFeedPreparation(owner, value, projectUse) : undefined;

    if (
      !source ||
      source.owner !== owner ||
      source.use !== projectUse ||
      source.actual !== value ||
      !feed ||
      feed.view !== value ||
      feed.checkedUse !== projectUse ||
      feed.baseGroup.baseView !== baseView ||
      feed.baseGroup.identity !== baseFeed.baseGroup.identity
    )
      throw new RenderFault(
        "resume-source",
        "The actual Feed.project call has no exact same-group result",
      );

    const currentBaseFeed = readActualFeedPreparation(owner, baseView, baseUse);

    if (
      !currentBaseFeed ||
      currentBaseFeed.receipt !== baseFeed.receipt ||
      currentBaseFeed.facts !== baseFeed.facts ||
      currentBaseFeed.view !== baseView ||
      currentBaseFeed.checkedUse !== baseUse
    )
      throw new RenderFault(
        "resume-source",
        "The base Feed preparation changed during projection construction",
      );

    const evidenceRows = currentBaseFeed.projectionCalls.filter(
      (entry) => entry.use === projectUse && entry.view === value && entry.baseView === baseView,
    );

    if (evidenceRows.length !== 1)
      throw new RenderFault(
        "resume-source",
        "The actual Feed.project call has no unique Data call receipt",
      );

    const evidence = evidenceRows[0]!;

    if (
      evidence.owner !== owner ||
      evidence.baseUse !== baseUse ||
      evidence.projectMember !== onceReadMember ||
      evidence.receiver !== baseView ||
      !Array.isArray(evidence.args) ||
      !Object.isFrozen(evidence.args) ||
      evidence.args.length !== 1 ||
      evidence.args[0] !== evidence.policy ||
      evidence.groupIdentity !== currentBaseFeed.baseGroup.identity ||
      evidence.backingProjection !==
        feed.baseGroup.projections.find(
          (entry) => entry.checkedUse === projectUse && entry.view === value,
        )?.backingProjection
    )
      throw new RenderFault(
        "resume-source",
        "The actual Feed.project call changed its receiver, arguments, or group",
      );

    const kind = readFeedProjectionOwnData(evidence.policy, "kind");
    const initial = readFeedProjectionOwnData(evidence.policy, "initial");
    const step = readFeedProjectionOwnData(evidence.policy, "step");

    if (kind !== "reduce" || !Object.is(initial, supplied.initial) || typeof step !== "function")
      throw new RenderFault(
        "resume-source",
        "The actual Feed.project policy does not match its reduce row",
      );

    readFeedProjectionPolicyReads(evidence, supplied.initial, step, false);
    const projection = currentBaseFeed.baseGroup.projections.find(
      (entry) => entry.checkedUse === projectUse && entry.view === value,
    );

    if (
      !projection ||
      projection.controller !== evidence.controller ||
      projection.policy !== evidence.policy ||
      projection.backingProjection !== evidence.backingProjection
    )
      throw new RenderFault(
        "resume-source",
        "The actual Feed.project result lost its controller entry",
      );

    const witness = retainCandidateFeedProjectionCapabilityWitness(
      candidate,
      source,
      baseSource,
      feed,
      currentBaseFeed,
      evidence,
      supplied,
      step,
      recipe,
    );

    recheckCandidateFeedProjectionCapabilityWitness(candidate, witness, false);
    recheckCandidateFeedCapabilityWitness(candidate, baseWitness, false);
    retainSourceCandidateOwner(owner, candidate);
  } catch (reason) {
    try {
      recheckCandidateFeedCapabilityWitness(candidate, baseWitness, false);
    } catch (cleanup) {
      throw new AggregateError(
        [reason, cleanup],
        "Feed projection validation and base recheck failed",
        {
          cause: reason,
        },
      );
    }

    throw reason;
  }

  return value;
}

/** @internal Invoke one issuer-authenticated Query with its original captured arguments. */
export function prepareResumeQueryFromCandidate<T>(
  owner: Owner,
  use: ResumeSourceUse,
  rawImportedMarker: unknown,
  literalMemberName: string,
  construct: (member: Function, receiver: unknown, capturedArgs: readonly unknown[]) => T,
  observationCohort?: PassiveQueryObservationCohort,
): T {
  owner.assertActive();
  const candidate = preparingSourceCandidates.get(owner);

  if (!candidate || candidate.kind !== "ordinary" || use.kind !== "query")
    throw new RenderFault("resume-source", "A Query call has no active ordinary source candidate");

  candidate.assertCurrent();

  if (
    candidate.owners.get(owner.identity) !== owner ||
    !use.id ||
    typeof use.component !== "string" ||
    !use.component
  )
    throw new RenderFault("resume-source", "A Query call lost its exact candidate use");

  const argumentsByUse = ordinaryResumeQueryArguments.get(candidate);
  const supplied = argumentsByUse?.get(ordinaryResumeQueryArgumentKey(owner.identity, use.id));

  if (!supplied || supplied.componentId !== use.component)
    throw new RenderFault("resume-source", "A Query call has no same-candidate captured arguments");

  const capability = resolveProjectorFreeImportedApiMember(
    owner,
    use,
    rawImportedMarker,
    literalMemberName,
  );

  if (
    !capability ||
    capability.owner !== owner ||
    capability.checkedUse !== use ||
    typeof capability.member !== "function" ||
    capability.receiver === null ||
    typeof capability.receiver !== "object"
  )
    throw new RenderFault(
      "resume-source",
      "A Query member has no projector-free issuer capability",
    );

  candidate.assertCurrent();
  capability.recheck();
  let value: T;

  try {
    value = prepareResumeQuery(
      owner,
      use,
      () => construct(capability.member, capability.receiver, supplied.values),
      observationCohort,
    );
  } catch (reason) {
    try {
      capability.recheck();
    } catch (cleanup) {
      throw new AggregateError([reason, cleanup], "Query call and issuer recheck failed", {
        cause: reason,
      });
    }

    throw reason;
  }

  const query = readActualQueryPreparation(owner, value);
  const source = query ? resumeSources.get(query.view) : undefined;
  const facts = query?.callFacts;

  if (
    !query ||
    !facts ||
    !source ||
    query.owner !== owner ||
    query.checkedUse !== use ||
    source.owner !== owner ||
    source.use !== use ||
    source.actual !== query.view ||
    query.graph !== capability.graph ||
    query.definition !== capability.definition ||
    query.registration !== capability.registration ||
    facts.owner !== owner ||
    facts.definition !== capability.definition ||
    facts.registration !== capability.registration ||
    facts.member !== capability.nativeMember ||
    facts.receiver !== capability.receiver ||
    !Array.isArray(facts.args) ||
    facts.args.length !== supplied.argumentArity ||
    facts.inputSupplied !== supplied.inputSupplied ||
    facts.optionsSupplied !== supplied.optionsSupplied ||
    facts.args.some((argument, index) => !Object.is(argument, supplied.values[index]))
  )
    throw new RenderFault(
      "resume-source",
      "The actual Query call does not match its issuer capability and captured arguments",
    );

  query.recheckSourceAliases();
  capability.recheck();
  candidate.assertCurrent();
  retainCandidateQueryCapabilityWitness(candidate, source, query, capability);
  return value;
}

function bindPreparedSourceCaptures(owner: Owner, record: ComponentResumeRecord): void {
  const records = [record, ...record.effects];

  for (const entry of records) {
    if (entry.owner !== owner.identity || !Array.isArray(entry.captures))
      throw new RenderFault("resume-source", "A source capture belongs to another receiver Owner");

    for (const capture of entry.captures) {
      if (capture.sourceSlot === undefined) continue;
      const candidate = preparingSourceCandidates.get(owner);

      if (!candidate || candidate.owners.get(owner.identity) !== owner)
        throw new RenderFault(
          "resume-source",
          "A source capture has no actual preparation candidate",
        );

      candidate.assertCurrent();
      const {
        sourceSlot: slot,
        sourceUseId: useId,
        sourceComponentId: componentId,
        sourceKind: kind,
        sourceProjection: projection,
      } = capture;

      if (
        typeof slot !== "string" ||
        !slot ||
        typeof useId !== "string" ||
        !useId ||
        typeof componentId !== "string" ||
        !componentId ||
        (kind !== "state" && kind !== "derived") ||
        (projection !== "accessor" && projection !== "native")
      )
        throw new RenderFault("resume-source", "A source capture lost its checked slot identity");

      const value = readPreparedResumeSourceSlot(owner, slot, useId, componentId, kind);
      const source = readActualResumeSource(owner.context, value);

      if (!source || source.owner !== owner || source.actual !== value)
        throw new RenderFault("resume-source", "A source capture has no exact actual receiver");

      const existing = preparedSourceCaptureLinks.get(capture);

      if (existing) {
        if (
          existing.owner !== owner ||
          existing.candidate !== candidate ||
          existing.slot !== slot ||
          existing.useId !== useId ||
          existing.componentId !== componentId ||
          existing.kind !== kind ||
          existing.projection !== projection ||
          existing.source !== source
        )
          throw new RenderFault("resume-source", "A source capture changed its receiver identity");

        existing.pending = true;
        continue;
      }

      let links = preparedSourceCapturesByOwner.get(owner);

      if (!links) {
        links = new Set();
        const owned = links;

        owner.onRelease(() => {
          if (preparedSourceCapturesByOwner.get(owner) === owned)
            preparedSourceCapturesByOwner.delete(owner);

          const retiring = [...owned];

          for (const link of retiring) link.retire();
          owned.clear();
        });
        preparedSourceCapturesByOwner.set(owner, links);
      }

      const owned = links;
      const retire = (): void => {
        candidate.signal.removeEventListener("abort", retire);

        if (preparedSourceCaptureLinks.get(capture) === link)
          preparedSourceCaptureLinks.delete(capture);

        owned.delete(link);
      };
      const link: PreparedSourceCaptureLink = {
        owner,
        candidate,
        capture,
        captureId: capture.id,
        slot,
        useId,
        componentId,
        kind,
        projection,
        source,
        pending: true,
        retire,
      };

      links.add(link);
      preparedSourceCaptureLinks.set(capture, link);
      candidate.signal.addEventListener("abort", retire, { once: true });

      if (candidate.signal.aborted) {
        retire();
        candidate.assertCurrent();
      }
    }
  }
}

export function assertPreparedSourceCapturesBound(owners: ReadonlyMap<string, Owner>): void {
  for (const owner of owners.values())
    for (const link of preparedSourceCapturesByOwner.get(owner) ?? []) {
      if (link.pending || !link.association || !link.sidecar)
        throw new RenderFault(
          "resume-source",
          "A prepared lexical source has no same-candidate Native image",
        );

      readValidatedCapturedReactiveSource(owner, link.capture);
      const token = link.capture.bridgeToken;
      const cell = token
        ? (
            candidateBridgeCells.get(link.candidate.identity)?.owners.get(owner)?.next ??
            restoredBridgeCells.get(owner)?.current
          )?.get(token)
        : undefined;

      if (cell) {
        const original = restoredCellSourceCaptures.get(cell);
        const before = original && preparedSourceCaptureLinks.get(original);

        if (
          !before ||
          before.owner !== link.owner ||
          before.source !== link.source ||
          before.sidecar !== link.sidecar ||
          before.association !== link.association ||
          before.slot !== link.slot ||
          before.useId !== link.useId ||
          before.componentId !== link.componentId ||
          before.kind !== link.kind ||
          before.projection !== link.projection
        )
          throw new RenderFault(
            "resume-source",
            "A prepared lexical cell cannot change its Native image or source",
          );
      }
    }
}

const routeOrderId = "hesperia:route-source-order";

function prepareRouteSourceOrder(
  owner: Owner,
  record: ComponentResumeRecord,
  descriptor: ComponentResumeDescriptor,
) {
  const orders = record.captures.filter((capture) => capture.id === routeOrderId);

  if (
    record.effects.some((effect) => effect.captures.some((capture) => capture.id === routeOrderId))
  )
    throw new RenderFault(
      "resume-source",
      "A component route order cannot be supplied by an effect",
    );

  if (!orders.length) return;

  const order = orders[0]!;
  const calls = record.captures.filter((capture) => capture.id === "hesperia:source-calls");

  if (
    resumeSourceCandidateKind(owner) !== "route" ||
    orders.length !== 1 ||
    order.kind !== "value" ||
    calls.length !== 1 ||
    calls[0]!.kind !== "value"
  )
    throw new RenderFault("resume-source", "A route source order has no unique checked record");

  const keys = readDenseOrdinaryResumeArray(
    readResumeCapture(owner, record, routeOrderId),
    "route source order",
  );
  const entries = readDenseOrdinaryResumeArray(
    readResumeCapture(owner, record, "hesperia:source-calls"),
    "route State calls",
  );
  const byId = new Map((descriptor.sourceUses ?? []).map((use) => [use.id, use] as const));
  const expected = keys.map((key) => {
    const use = typeof key === "string" && byId.get(key);

    if (
      !use ||
      use.component !== record.componentId ||
      (use.kind !== "query" && use.kind !== "state" && use.kind !== "derived")
    )
      throw new RenderFault("resume-source", "A route source order has an unknown checked use");

    return use;
  });

  const states = expected.filter((use) => use.kind === "state");

  if (
    byId.size !== descriptor.sourceUses?.length ||
    new Set(expected).size !== expected.length ||
    expected.at(-1)?.kind !== "state" ||
    expected.length === states.length ||
    states.length !== entries.length ||
    states.some((use, index) => {
      const entry = entries[index];

      return (
        !entry ||
        typeof entry !== "object" ||
        readOwnResumeField(entry, "kind").value !== "state" ||
        readOwnResumeField(entry, "useId").value !== use.id
      );
    })
  )
    throw new RenderFault("resume-source", "A route State has an inconsistent checked call order");

  const verify = prepareCheckedRouteOrder(owner, expected);
  const start = ownerPerformedResumeSources.get(owner)?.length ?? 0;

  return () => {
    const actual = ownerPerformedResumeSources.get(owner) ?? [];

    verify();

    if (actual.length !== start + expected.length)
      throw new RenderFault("resume-source", "Route preparation changed the number of sources");

    for (const [index, use] of expected.entries()) {
      const source = actual[start + index];

      if (
        !source ||
        source.owner !== owner ||
        source.use !== use ||
        readActualResumeSource(owner.context, source.actual) !== source
      )
        throw new RenderFault("resume-source", "Route preparation changed checked source order");
    }
  };
}

/** @internal Construct one actual descriptor's targets from its admitted candidate input values. */
export function prepareResumeComponentSources(
  owner: Owner,
  record: ComponentResumeRecord,
  descriptor: ComponentResumeDescriptor,
  inputs: PreparedComponent,
  observationCohort?: PassiveQueryObservationCohort,
): void {
  owner.assertActive();

  if (
    record.owner !== owner.identity ||
    record.componentId !== descriptor.componentId ||
    inputs.definition !== descriptor.definition ||
    preparedResumeInputs.has(record)
  )
    throw new RenderFault(
      "resume-input",
      "A receiver preparation has no exact component input relation",
    );

  const entries = new Map(inputs.entries);
  const records = [record, ...record.effects];

  for (const candidate of records) {
    if (candidate.owner !== owner.identity || preparedResumeInputs.has(candidate))
      throw new RenderFault(
        "resume-input",
        "A prepared effect has another actual component occurrence",
      );
  }

  for (const candidate of records) preparedResumeInputs.set(candidate, { owner, entries });

  const preparationDepth = preparingResumeSourceOwners.get(owner) ?? 0;

  preparingResumeSourceOwners.set(owner, preparationDepth + 1);

  try {
    const verifyOrder = prepareRouteSourceOrder(owner, record, descriptor);

    descriptor.prepare?.(owner, record, observationCohort);
    verifyOrder?.();
    bindPreparedSourceCaptures(owner, record);
  } finally {
    if (preparationDepth === 0) preparingResumeSourceOwners.delete(owner);
    else preparingResumeSourceOwners.set(owner, preparationDepth);

    for (const candidate of records) preparedResumeInputs.delete(candidate);
  }
}

/** @internal Pin the complete actual population for a progressive candidate without a Native image. */
export function prepareResumeSourcePopulationCheck(
  candidate: import("./resume.ts").ResumePreparationCandidate,
): () => void {
  candidate.assertCurrent();
  const check = prepareCheckedResumeSourceGuard(candidate.rootOwner, []);

  return () => {
    candidate.assertCurrent();

    if (!check())
      throw new RenderFault("resume-source", "The progressive checked source population changed");
  };
}

/** @internal Prepare ordinary receiver sources while retaining the actual Owner and descriptor. */
export function prepareOrdinaryResumeComponentSources(
  owner: Owner,
  record: ComponentResumeRecord,
  descriptor: ComponentResumeDescriptor,
  observationCohort?: PassiveQueryObservationCohort,
): void {
  owner.assertActive();

  if (record.owner !== owner.identity || record.componentId !== descriptor.componentId)
    throw new RenderFault("resume-input", "An ordinary receiver has another component occurrence");

  const preparationDepth = preparingResumeSourceOwners.get(owner) ?? 0;
  const ordinaryDepth = preparingOrdinarySourceOwners.get(owner) ?? 0;

  preparingResumeSourceOwners.set(owner, preparationDepth + 1);
  preparingOrdinarySourceOwners.set(owner, ordinaryDepth + 1);

  try {
    const verifyOrder = prepareRouteSourceOrder(owner, record, descriptor);

    descriptor.prepare?.(owner, record, observationCohort);
    verifyOrder?.();
    bindPreparedSourceCaptures(owner, record);
  } finally {
    if (preparationDepth === 0) preparingResumeSourceOwners.delete(owner);
    else preparingResumeSourceOwners.set(owner, preparationDepth);

    if (ordinaryDepth === 0) preparingOrdinarySourceOwners.delete(owner);
    else preparingOrdinarySourceOwners.set(owner, ordinaryDepth);
  }
}

/** @internal Read a checked constructor operand from the exact pending component inputs. */
export function readPreparedResumeInput(
  owner: Owner,
  record: ComponentResumeRecord | ResumeEffectRecord,
  name: string,
): unknown {
  owner.assertActive();

  const prepared = preparedResumeInputs.get(record);

  if (!prepared || prepared.owner !== owner || !prepared.entries.has(name))
    throw new RenderFault("resume-input", "A constructor operand has no admitted prepared input");

  return materializePreparedResumeOperand(prepared.entries.get(name));
}

interface CheckedResumeCallAttempt {
  readonly owner: Owner;
  readonly use: ResumeSourceUse;
  readonly parent?: CheckedResumeCallAttempt;
  readonly entered: number;
  completed?: number;
  source?: ActualResumeSource;
  failure?: { readonly reason: unknown };
}

const checkedResumeCallLedgers = new WeakMap<
  Owner,
  {
    next: number;
    readonly calls: CheckedResumeCallAttempt[];
    readonly active: CheckedResumeCallAttempt[];
  }
>();

function checkedResumeCallLedger(owner: Owner) {
  let ledger = checkedResumeCallLedgers.get(owner);

  if (!ledger) {
    ledger = { next: 0, calls: [], active: [] };
    const issued = ledger;

    owner.onRelease(() => {
      if (checkedResumeCallLedgers.get(owner) === issued) checkedResumeCallLedgers.delete(owner);
    });
    checkedResumeCallLedgers.set(owner, ledger);
  }

  return ledger;
}

/** @internal Snapshot actual checked-call entry, nesting, completion and source identities. */
export function readActualCheckedResumeSourceCalls(owner: Owner): readonly {
  readonly use: ResumeSourceUse;
  readonly entered: number;
  readonly completed?: number;
  readonly parentEntered?: number;
  readonly source?: ActualResumeSource;
  readonly failure?: { readonly reason: unknown };
}[] {
  owner.assertActive();
  return Object.freeze(
    (checkedResumeCallLedgers.get(owner)?.calls ?? []).map((call) =>
      Object.freeze({
        use: call.use,
        entered: call.entered,
        ...(call.completed === undefined ? {} : { completed: call.completed }),
        ...(call.parent ? { parentEntered: call.parent.entered } : {}),
        ...(call.source ? { source: call.source } : {}),
        ...(call.failure ? { failure: call.failure } : {}),
      }),
    ),
  );
}

/**
 * @internal Retain the actual generated source call without reading its value.
 * A checked location describes the use; only the client receipt authenticates
 * the native construction. The admitted server/resume pair supplies the later
 * source-plan correspondence.
 */
export function recordResumeSource<T>(
  owner: Owner,
  use: ResumeSourceUse,
  construct: () => T,
  descriptor?: ResumeSourceCaptureDescriptor,
): T {
  owner.assertActive();
  const ledger = checkedResumeCallLedger(owner);
  const parent = ledger.active.at(-1);
  const attempt: CheckedResumeCallAttempt = {
    owner,
    use,
    entered: ledger.next++,
    ...(parent ? { parent } : {}),
  };

  ledger.calls.push(attempt);
  ledger.active.push(attempt);
  let failed = false;
  let failure: unknown;
  let outcome:
    | { readonly ok: true; readonly value: T }
    | { readonly ok: false; readonly reason: unknown };
  let nesting: RenderFault | undefined;

  try {
    try {
      const value = recordResumeSourceAttempt(owner, use, construct, descriptor);
      const source = readActualResumeSource(owner.context, value);

      if (!source || source.owner !== owner || source.use !== use)
        throw new RenderFault("resume-source", "A checked call lost its exact returned source");

      attempt.source = source;
      attempt.completed = ledger.next++;
      outcome = { ok: true, value };
    } catch (reason) {
      failed = true;
      failure = reason;
      attempt.failure = { reason };
      attempt.completed = ledger.next++;
      throw reason;
    }
  } catch (reason) {
    outcome = { ok: false, reason };
  } finally {
    if (ledger.active.pop() !== attempt)
      nesting = new RenderFault("resume-source", "Checked source call nesting changed");
  }

  if (nesting !== undefined) {
    if (failed)
      throw new AggregateError(
        [failure, nesting],
        "Checked source call and nesting cleanup failed",
      );

    throw nesting;
  }

  if (!outcome.ok) throw outcome.reason;
  return outcome.value;
}

function readFeedProjectionOwnData(policy: unknown, field: "kind" | "initial" | "step"): unknown {
  if (policy === null || typeof policy !== "object" || Array.isArray(policy))
    throw new RenderFault(
      "resume-source",
      "A Feed projection policy is not the compiler-proven literal object",
    );

  const descriptor = nativeHostGetOwnPropertyDescriptor(policy, field);

  if (!descriptor || !("value" in descriptor))
    throw new RenderFault(
      "resume-source",
      "A Feed projection policy field is not own data: " + field,
    );

  return descriptor.value;
}

function retainPerformedFeedProjectionCall(
  owner: Owner,
  source: ActualResumeSource,
  descriptor: FeedProjectionCallDescriptor,
): void {
  if (
    source.owner !== owner ||
    source.use.kind !== "feed" ||
    source.actual === null ||
    (typeof source.actual !== "object" && typeof source.actual !== "function")
  )
    throw new RenderFault(
      "resume-source",
      "A Feed projection descriptor has no exact actual source",
    );

  const policyField = readOwnResumeField(descriptor as object, "policy");

  if (!policyField.present)
    throw new RenderFault(
      "resume-source",
      "A Feed projection descriptor has no actual policy argument",
    );

  const policy = policyField.value;
  const initial = readFeedProjectionOwnData(policy, "initial");
  const step = readFeedProjectionOwnData(policy, "step");

  if (readFeedProjectionOwnData(policy, "kind") !== "reduce" || typeof step !== "function")
    throw new RenderFault(
      "resume-source",
      "A Feed projection descriptor is outside the reduce literal subset",
    );

  const performed: PerformedFeedProjectionCall = {
    owner,
    source,
    descriptor,
    policy: policy as object,
    initial,
    step,
  };

  performedFeedProjectionCalls.set(source.actual as object, performed);
  owner.onRelease(() => {
    if (performedFeedProjectionCalls.get(source.actual) === performed)
      performedFeedProjectionCalls.delete(source.actual);
  });
}

function readFeedProjectionPolicyReads(
  evidence: ActualFeedPreparation["projectionCalls"][number],
  initial: unknown,
  step: Function,
  requireConnection: boolean,
): unknown {
  const policyReads = evidence.policyReads;

  if (
    !policyReads ||
    !Array.isArray(policyReads.reads) ||
    !Object.isFrozen(policyReads.reads) ||
    !Array.isArray(policyReads.changedFields) ||
    !Object.isFrozen(policyReads.changedFields) ||
    policyReads.changedFields.length !== 0
  )
    throw new RenderFault(
      "resume-source",
      "A Feed projection has no stable Data policy-read receipt",
    );

  const rows = readDenseOrdinaryResumeArray(policyReads.reads, "Feed projection policy reads");
  const seen = new Set<string>();
  let observedInitial: unknown;

  for (const row of rows) {
    if (typeof row !== "object" || row === null || Array.isArray(row))
      throw new RenderFault("resume-source", "A Feed projection policy-read row is malformed");

    const phase = readOwnResumeField(row, "phase").value;
    const field = readOwnResumeField(row, "field").value;
    const first = readOwnResumeField(row, "first");
    const last = readOwnResumeField(row, "last");
    const count = readOwnResumeField(row, "count").value;
    const changed = readOwnResumeField(row, "changed").value;

    if (
      (phase !== "creation" &&
        phase !== "connection" &&
        phase !== "emission" &&
        phase !== "reset") ||
      (field !== "kind" && field !== "initial" && field !== "step") ||
      !first.present ||
      !last.present ||
      typeof count !== "number" ||
      !Number.isSafeInteger(count) ||
      count < 1 ||
      typeof changed !== "boolean" ||
      changed ||
      !Object.is(first.value, last.value)
    )
      throw new RenderFault(
        "resume-source",
        "A Feed projection policy read changed or has an unsupported field",
      );

    const key = phase + ":" + field;

    if (seen.has(key))
      throw new RenderFault("resume-source", "A Feed projection repeats a policy phase receipt");

    seen.add(key);
    const expected = field === "kind" ? "reduce" : field === "initial" ? initial : step;

    if (!Object.is(first.value, expected))
      throw new RenderFault(
        "resume-source",
        "A Feed projection policy read changed its selected value",
      );

    if (phase === "creation" && field === "initial") observedInitial = first.value;
  }

  if (
    !seen.has("creation:kind") ||
    !seen.has("creation:initial") ||
    (requireConnection && (!seen.has("connection:kind") || !seen.has("connection:step")))
  )
    throw new RenderFault(
      "resume-source",
      "A Feed projection is missing a required Data policy phase read",
    );

  return observedInitial;
}

function readPerformedFeedProjectionCall(
  owner: Owner,
  value: unknown,
  requireConnection: boolean,
  requireHandle: boolean,
): {
  readonly performed: PerformedFeedProjectionCall;
  readonly source: ActualResumeSource;
  readonly baseSource: ActualResumeSource;
  readonly baseFeed: ActualFeedPreparation;
  readonly feed: ActualFeedPreparation;
  readonly evidence: ActualFeedPreparation["projectionCalls"][number];
  readonly projection: ActualFeedPreparation["baseGroup"]["projections"][number];
  readonly attempt: ReturnType<typeof readActualCheckedResumeSourceCalls>[number];
  readonly baseAttempt: ReturnType<typeof readActualCheckedResumeSourceCalls>[number];
} {
  if (value === null || (typeof value !== "object" && typeof value !== "function"))
    throw new RenderFault("resume-source", "A Feed projection has no actual returned view");

  const view = value as object;
  const performed = performedFeedProjectionCalls.get(view);
  const source = resumeSources.get(view);

  if (
    !performed ||
    !source ||
    performed.owner !== owner ||
    performed.source !== source ||
    source.owner !== owner ||
    source.actual !== view ||
    source.use.kind !== "feed"
  )
    throw new RenderFault("resume-source", "A Feed projection lost its performed call receipt");

  const descriptor = performed.descriptor;
  const descriptorPolicy = readOwnResumeField(descriptor as object, "policy");
  const policyKind = readOwnResumeField(descriptor as object, "policyKind");
  const policyFields = readDenseOrdinaryResumeArray(
    readOwnResumeField(descriptor as object, "policyFields").value,
    "Feed projection recipe fields",
  );
  const stepField = readOwnResumeField(descriptor as object, "stepField");
  const baseUseId = readOwnResumeField(descriptor as object, "baseUseId");
  const baseComponentId = readOwnResumeField(descriptor as object, "baseComponentId");
  const captureBindingIds = readDenseOrdinaryResumeArray(
    readOwnResumeField(descriptor as object, "captureBindingIds").value,
    "Feed projection recipe bindings",
  );

  if (
    !descriptorPolicy.present ||
    descriptorPolicy.value !== performed.policy ||
    policyKind.value !== "reduce" ||
    policyFields.length !== 1 ||
    policyFields[0] !== "initial" ||
    stepField.value !== "step" ||
    !baseUseId.present ||
    typeof baseUseId.value !== "string" ||
    !baseUseId.value ||
    !baseComponentId.present ||
    typeof baseComponentId.value !== "string" ||
    !baseComponentId.value ||
    baseComponentId.value !== source.use.component ||
    !Array.isArray(captureBindingIds) ||
    captureBindingIds.some((id) => typeof id !== "string" || !id) ||
    captureBindingIds.length !== new Set(captureBindingIds).size
  )
    throw new RenderFault("resume-source", "A Feed projection lost its checked reduce recipe");

  const currentKind = readFeedProjectionOwnData(performed.policy, "kind");
  const currentInitial = readFeedProjectionOwnData(performed.policy, "initial");
  const currentStep = readFeedProjectionOwnData(performed.policy, "step");

  if (
    currentKind !== "reduce" ||
    !Object.is(currentInitial, performed.initial) ||
    currentStep !== performed.step
  )
    throw new RenderFault(
      "resume-source",
      "A Feed projection policy changed after its checked call",
    );

  const feed = readActualFeedPreparation(owner, view, source.use);

  if (
    !feed ||
    feed.receipt !== source.feed?.receipt ||
    feed.facts !== source.feed.facts ||
    feed.checkedUse !== source.use ||
    feed.view !== view ||
    feed.facts.owner !== owner
  )
    throw new RenderFault("resume-source", "A Feed projection lost its actual Data preparation");

  const projectedEvidenceRows = feed.projectionCalls.filter(
    (entry) => entry.use === source.use && entry.view === view,
  );

  if (projectedEvidenceRows.length !== 1)
    throw new RenderFault(
      "resume-source",
      "A Feed projection has no unique exact-view Data receipt",
    );

  const projectedEvidence = projectedEvidenceRows[0]!;
  const baseView = projectedEvidence.baseView;
  const baseUse = projectedEvidence.baseUse;
  const baseSource = resumeSources.get(baseView);
  const baseReceipt = readActualFeedPreparation(owner, baseView, baseUse);

  if (
    !baseReceipt ||
    !baseSource ||
    baseSource.owner !== owner ||
    baseSource.actual !== baseView ||
    baseSource.use !== baseUse ||
    baseSource.use.id !== baseUseId.value ||
    baseSource.use.component !== baseComponentId.value ||
    baseSource.use.kind !== "feed" ||
    baseReceipt.view !== baseView ||
    baseReceipt.checkedUse !== baseUse ||
    baseReceipt.receipt !== feed.receipt ||
    baseReceipt.facts !== feed.facts ||
    baseReceipt.baseGroup.baseView !== baseView ||
    baseReceipt.baseGroup.identity !== feed.baseGroup.identity
  )
    throw new RenderFault(
      "resume-source",
      "A Feed projection lost its exact base source and group",
    );

  const evidenceRows = baseReceipt.projectionCalls.filter(
    (entry) =>
      entry.receipt === projectedEvidence.receipt &&
      entry.use === source.use &&
      entry.view === view &&
      entry.baseView === baseReceipt.view,
  );

  if (evidenceRows.length !== 1)
    throw new RenderFault(
      "resume-source",
      "A Feed projection has no unique live Data call witness",
    );

  const evidence = evidenceRows[0]!;

  if (
    evidence.owner !== owner ||
    evidence.baseUse !== baseSource.use ||
    evidence.projectMember !== baseReceipt.baseGroup.projectMember ||
    evidence.receiver !== baseReceipt.view ||
    evidence.policy !== performed.policy ||
    !Array.isArray(evidence.args) ||
    !Object.isFrozen(evidence.args) ||
    evidence.args.length !== 1 ||
    evidence.args[0] !== evidence.policy ||
    evidence.controller === null ||
    typeof evidence.controller !== "object" ||
    evidence.groupIdentity !== baseReceipt.baseGroup.identity
  )
    throw new RenderFault(
      "resume-source",
      "A Feed projection changed its actual receiver, member, tuple, or group",
    );

  const projection = baseReceipt.baseGroup.projections.find(
    (entry) => entry.checkedUse === source.use && entry.view === view,
  );

  if (
    !projection ||
    projection.controller !== evidence.controller ||
    projection.policy !== evidence.policy ||
    projection.backingProjection !== evidence.backingProjection ||
    feed.baseGroup.identity !== baseReceipt.baseGroup.identity ||
    feed.baseGroup.baseView !== baseReceipt.view
  )
    throw new RenderFault(
      "resume-source",
      "A Feed projection lost its exact actual controller entry",
    );

  readFeedProjectionPolicyReads(evidence, performed.initial, performed.step, requireConnection);

  if (
    requireHandle &&
    ((typeof evidence.backingProjection !== "object" &&
      typeof evidence.backingProjection !== "function") ||
      evidence.backingProjection === null ||
      evidence.backingProjection !== projection.backingProjection)
  )
    throw new RenderFault("resume-source", "A Feed projection has no current actual Native handle");

  if (performed.bindings === undefined) {
    const captureBindingsField = readOwnResumeField(descriptor as object, "captureBindings");

    if (!captureBindingsField.present || typeof captureBindingsField.value !== "function")
      throw new RenderFault(
        "resume-source",
        "A Feed projection descriptor has no lexical bridge factory",
      );

    const captureBindings = captureBindingsField.value as () => readonly unknown[];
    const rawBindings = captureBindings();
    const bindingRows = readDenseOrdinaryResumeArray(
      rawBindings,
      "Feed projection capture bindings",
    );

    if (bindingRows.length !== captureBindingIds.length)
      throw new RenderFault(
        "resume-source",
        "A Feed projection recipe lost its lexical bridge rows",
      );

    const seen = new Set<string>();
    const bindings: { readonly bindingId: string; readonly bridge: ResumeBindingBridge }[] = [];

    for (let index = 0; index < bindingRows.length; index++) {
      const row = bindingRows[index];

      if (typeof row !== "object" || row === null || Array.isArray(row))
        throw new RenderFault("resume-source", "A Feed projection lexical bridge row is malformed");

      const bindingId = readOwnResumeField(row, "bindingId").value;
      const bridge = readOwnResumeField(row, "bridge").value;
      const issued =
        bridge && typeof bridge === "object"
          ? resumeBindingBridges.get(bridge as ResumeBindingBridge)
          : undefined;

      if (
        typeof bindingId !== "string" ||
        !bindingId ||
        bindingId !== captureBindingIds[index] ||
        seen.has(bindingId) ||
        !issued ||
        issued.owner !== owner
      )
        throw new RenderFault(
          "resume-source",
          "A Feed projection binding has no exact same-Owner bridge",
        );

      seen.add(bindingId);
      bindings.push({ bindingId, bridge: bridge as ResumeBindingBridge });
    }

    performed.bindings = Object.freeze(bindings);
  } else if (
    performed.bindings.length !== captureBindingIds.length ||
    performed.bindings.some((binding, index) => binding.bindingId !== captureBindingIds[index])
  )
    throw new RenderFault("resume-source", "A Feed projection changed its lexical bridge recipe");

  const calls = readActualCheckedResumeSourceCalls(owner);
  const projectAttempts = calls.filter(
    (call) =>
      call.source === source &&
      call.use === source.use &&
      call.completed !== undefined &&
      !call.failure,
  );
  const baseAttempts = calls.filter(
    (call) =>
      call.source === baseSource &&
      call.use === baseSource.use &&
      call.completed !== undefined &&
      !call.failure,
  );

  if (
    projectAttempts.length !== 1 ||
    baseAttempts.length !== 1 ||
    projectAttempts[0]!.parentEntered !== undefined ||
    baseAttempts[0]!.parentEntered !== undefined ||
    projectAttempts[0]!.completed === undefined ||
    baseAttempts[0]!.completed === undefined ||
    baseAttempts[0]!.completed >= projectAttempts[0]!.entered
  )
    throw new RenderFault(
      "resume-source",
      "A Feed projection lacks its exact successful sequential Host call lineage",
    );

  baseReceipt.recheck();
  feed.recheck();
  return {
    performed,
    source,
    baseSource,
    baseFeed: baseReceipt,
    feed,
    evidence,
    projection,
    attempt: projectAttempts[0]!,
    baseAttempt: baseAttempts[0]!,
  };
}

function assertProducerFeedProjectionGroupCoverage(
  owner: Owner,
  baseSource: ActualResumeSource,
  baseFeed: ActualFeedPreparation,
  requireConnection: boolean,
  requireHandle: boolean,
): void {
  if (
    baseSource.actual !== baseFeed.baseGroup.baseView ||
    baseSource.use !== baseFeed.checkedUse ||
    baseSource.owner !== owner
  )
    throw new RenderFault(
      "resume-source",
      "Projection coverage requires its exact actual base source",
    );

  for (const projection of baseFeed.baseGroup.projections) {
    const use = projection.checkedUse;

    if (use === undefined) continue;
    const source = resumeSources.get(projection.view);

    if (
      !source ||
      source.owner !== owner ||
      source.use !== use ||
      source.actual !== projection.view
    )
      throw new RenderFault("resume-source", "A Feed group projection has no exact checked source");

    const joined = readPerformedFeedProjectionCall(
      owner,
      source.actual,
      requireConnection,
      requireHandle,
    );

    if (
      joined.baseSource !== baseSource ||
      joined.projection.controller !== projection.controller ||
      joined.evidence.backingProjection !== projection.backingProjection
    )
      throw new RenderFault(
        "resume-source",
        "A Feed group projection changed its actual issuer join",
      );
  }
}

function recordResumeSourceAttempt<T>(
  owner: Owner,
  use: ResumeSourceUse,
  construct: () => T,
  descriptor?: ResumeSourceCaptureDescriptor,
  channelCall?: ExpectedPassiveChannelCall,
  channelCohort?: PassiveQueryObservationCohort,
): T {
  const value =
    (use.kind === "feed" || use.kind === "channel") && preparingResumeSourceOwners.has(owner)
      ? prepareCheckedResumeSourceCall(owner, use, construct, channelCohort, channelCall)
      : recordCheckedResumeSourceCall(owner, use, construct);

  if (use.kind === "query") return retainResumeQuerySource(owner, use, value);

  if (use.kind === "channel") {
    const channel = readActualChannelPreparation(owner, value, use);

    if (!channel || channel.view !== value)
      throw new RenderFault("resume-source", "A Channel has no matching checked Data call");

    retainResumeSource({ owner, use, actual: channel.view, channel });

    return value;
  }

  if (use.kind === "feed") {
    const feed = readActualFeedPreparation(owner, value, use);

    if (
      !feed ||
      feed.checkedUse !== use ||
      feed.view !== value ||
      feed.facts.owner !== owner ||
      feed.facts.declaration.kind !== "positioned-stream"
    )
      throw new RenderFault(
        "resume-source",
        "A positioned Feed use has no exact actual Data receipt",
      );

    feed.recheck();
    retainResumeSource({ owner, use, actual: feed.view, feed });

    if (descriptor?.feedProjection) {
      if (feed.view === feed.baseGroup.baseView)
        throw new RenderFault(
          "resume-source",
          "A Feed projection recipe was attached to a base Feed call",
        );

      const source = resumeSources.get(feed.view);

      if (!source || source.owner !== owner || source.use !== use || source.actual !== feed.view)
        throw new RenderFault(
          "resume-source",
          "A Feed projection descriptor has no retained actual source",
        );

      retainPerformedFeedProjectionCall(owner, source, descriptor.feedProjection);
    }

    return value;
  }

  const reactive = readActualReactiveConstruction(owner, value);

  if (!use.id || !reactive || reactive.kind !== use.kind)
    throw new RenderFault(
      "resume-source",
      "A source use has no actual matching client construction",
    );

  retainResumeSource({ owner, use, actual: value as object, reactive });

  if (descriptor?.derived) {
    const derived = descriptor.derived;
    const source = resumeSources.get(value as object);
    const compute = derived.readCompute();

    if (
      descriptor.metadata ||
      use.kind !== "derived" ||
      !source ||
      source.owner !== owner ||
      source.use !== use ||
      source.reactive !== reactive ||
      reactive.kind !== "derived" ||
      typeof compute !== "function" ||
      reactive.arguments[0] !== compute
    )
      throw new RenderFault(
        "resume-source",
        "A Derived call lost its exact callback and construction receipt",
      );

    performedDerivedResumeCalls.set(value as object, {
      source,
      receipt: reactive,
      compute,
      descriptor: derived,
    });
  }

  if (descriptor?.metadata) {
    const metadata = descriptor.metadata;
    const call = readMetadataSourceCall(owner, value);
    const source = resumeSources.get(value as object);

    if (
      !source ||
      source.owner !== owner ||
      source.use !== use ||
      source.reactive !== reactive ||
      call.registration.receipt !== reactive ||
      call.registration.occurrence !== metadata.occurrence ||
      (metadata.expected !== undefined &&
        (metadata.expected.rank !== call.registration.rank || !metadata.expected.nativeSlot))
    )
      throw new RenderFault(
        "metadata-source",
        "A performed metadata call lost its exact source registration",
      );

    const performed = { source, call, descriptor: metadata };

    performedMetadataResumeCalls.set(value as object, performed);

    if (metadata.expected) {
      if (!preparingResumeSourceOwners.has(owner))
        throw new RenderFault(
          "metadata-source",
          "A receiver metadata slot requires actual preparation",
        );

      const slots = new Map(receiverMetadataSlots.get(owner));

      if (slots.has(metadata.expected.nativeSlot))
        throw new RenderFault("metadata-source", "A receiver metadata slot was registered twice");

      slots.set(metadata.expected.nativeSlot, performed);
      receiverMetadataSlots.set(owner, slots);
    }
  }

  const expectedSlot =
    descriptor?.expectedSource?.nativeSlot ?? descriptor?.metadata?.expected?.nativeSlot;

  if (expectedSlot !== undefined) {
    if (!expectedSlot || !preparingResumeSourceOwners.has(owner))
      throw new RenderFault("resume-source", "A receiver slot requires actual source preparation");

    if (
      descriptor?.expectedSource &&
      descriptor.metadata?.expected &&
      descriptor.expectedSource.nativeSlot !== descriptor.metadata.expected.nativeSlot
    )
      throw new RenderFault("resume-source", "A receiver source has conflicting slot claims");

    const source = resumeSources.get(value as object);
    const slots = new Map(receiverReactiveSlots.get(owner));

    if (
      !source ||
      source.owner !== owner ||
      source.use !== use ||
      source.reactive !== reactive ||
      slots.has(expectedSlot) ||
      [...slots.values()].includes(source)
    )
      throw new RenderFault("resume-source", "A receiver slot has no unique actual source");

    slots.set(expectedSlot, source);
    receiverReactiveSlots.set(owner, slots);
  }

  return value;
}

/** @internal Run and retain the actual passive Data constructor for a checked receiver use. */
export function prepareResumeQuery<T>(
  owner: Owner,
  use: ResumeSourceUse,
  construct: () => T,
  observationCohort?: PassiveQueryObservationCohort,
): T {
  if (use.kind !== "query")
    throw new RenderFault("resume-source", "A passive query requires its actual checked query use");

  return retainResumeQuerySource(
    owner,
    use,
    prepareCheckedResumeSourceCall(owner, use, construct, observationCohort),
  );
}

function retainResumeQuerySource<T>(owner: Owner, use: ResumeSourceUse, value: T): T {
  const query = readActualQueryPreparation(owner, value);

  if (!query || query.checkedUse !== use)
    throw new RenderFault("resume-source", "A query source has no actual matching Data call");

  retainResumeSource({ owner, use, actual: query.view, query });

  return value;
}

function retainResumeFeedAliases(source: ActualResumeSource): void {
  const feed = source.feed;

  if (!feed) return;

  const associate = (value: unknown): void => {
    if ((typeof value !== "object" && typeof value !== "function") || value === null) return;

    const alias = value as object;
    const previous = resumeSources.get(alias);

    if (previous && previous !== source) {
      const previousFeed = previous.feed;
      const sameStore =
        previousFeed &&
        (previousFeed.baseGroup.baseView === feed.baseGroup.baseView ||
          (feed.baseGroup.backingSource !== undefined &&
            previousFeed.baseGroup.backingSource === feed.baseGroup.backingSource &&
            previousFeed.facts.graph === feed.facts.graph));

      if (!sameStore)
        throw new RenderFault(
          "resume-source",
          "An actual Feed identity has conflicting source groups",
        );
    } else resumeSources.set(alias, source);
  };

  for (const field of ["value", "pending", "error", "status", "project"] as const) {
    const descriptor = Object.getOwnPropertyDescriptor(feed.view, field);

    if (descriptor && "value" in descriptor) associate(descriptor.value);
  }

  const projection =
    feed.view === feed.baseGroup.baseView
      ? undefined
      : feed.baseGroup.projections.find(
          (entry) => entry.view === feed.view && entry.checkedUse === feed.checkedUse,
        );

  if (feed.view !== feed.baseGroup.baseView && !projection)
    throw new RenderFault(
      "resume-source",
      "An actual projected Feed has no matching controller snapshot",
    );

  const mirrors = projection ? projection.mirrors : feed.baseGroup.mirrors;

  for (const field of ["sourceCell", "projectedValue", "failure", "projectionFailure"] as const) {
    const descriptor = Object.getOwnPropertyDescriptor(mirrors, field);

    if (descriptor && "value" in descriptor && descriptor.value !== undefined)
      associate(descriptor.value);
  }
}
function retainResumeSource(source: ActualResumeSource): void {
  const previous = resumeSources.get(source.actual);

  if (previous && (previous.owner !== source.owner || previous.use !== source.use))
    throw new RenderFault(
      "resume-source",
      "A native construction has conflicting actual checked uses",
    );

  const retained = Object.freeze(source);

  if (source.feed) retainResumeFeedAliases(retained);
  const byUse = new Map(ownerResumeSources.get(source.owner));

  byUse.set(source.use.id, retained);
  ownerResumeSources.set(source.owner, byUse);

  const performed = ownerPerformedResumeSources.get(source.owner) ?? [];

  if (!performed.some((entry) => entry.actual === retained.actual))
    ownerPerformedResumeSources.set(source.owner, [...performed, retained]);

  resumeSources.set(source.actual, retained);

  if (source.reactive) resumeSources.set(source.reactive.source, retained);
}

/** @internal Return each actual performed source for this exact Owner and checked use. */
export function readPerformedResumeSources(
  owner: Owner,
  use: ResumeSourceUse,
): readonly ActualResumeSource[] {
  owner.assertActive();

  return (ownerPerformedResumeSources.get(owner) ?? []).filter((source) => source.use === use);
}

/** @internal Recheck a performed call and its lazily captured issuer-owned bridges. */
export function readPerformedMetadataResumeCall(
  owner: Owner,
  value: unknown,
): {
  readonly source: ActualResumeSource;
  readonly call: MetadataSourceCall;
  readonly bindings: readonly {
    readonly bindingId: string;
    readonly bridge: ResumeBindingBridge;
    readonly sourceUseId?: string;
    readonly sourceComponentId?: string;
    readonly sourceUseAlias?: "awaited" | "base-feed" | "projected-feed" | "channel";
  }[];
  readonly expected?: { readonly rank: number; readonly nativeSlot: string };
} {
  owner.assertActive();

  if ((typeof value !== "object" && typeof value !== "function") || value === null)
    throw new RenderFault("metadata-source", "A metadata call has no actual source");

  const performed = performedMetadataResumeCalls.get(value);
  const current = readMetadataSourceCall(owner, value);

  if (
    !performed ||
    performed.source.owner !== owner ||
    performed.source.actual !== value ||
    resumeSources.get(value) !== performed.source ||
    performed.call.registration !== current.registration
  )
    throw new RenderFault("metadata-source", "A performed metadata registration changed");

  const bindings = performed.descriptor.captureBindings?.() ?? [];
  const seen = new Set<string>();

  for (const entry of bindings) {
    const bridge = resumeBindingBridges.get(entry.bridge);

    if (!entry.bindingId || seen.has(entry.bindingId) || !bridge || bridge.owner !== owner)
      throw new RenderFault("metadata-source", "A metadata binding has no exact lexical bridge");

    seen.add(entry.bindingId);
  }

  return {
    source: performed.source,
    call: current,
    bindings: [...bindings],
    ...(performed.descriptor.expected ? { expected: performed.descriptor.expected } : {}),
  };
}

function readPerformedDerivedResumeCall(
  owner: Owner,
  value: object,
): {
  readonly source: ActualResumeSource;
  readonly receipt: ActualReactiveConstruction;
  readonly bindings: readonly {
    readonly bindingId: string;
    readonly bridge: ResumeBindingBridge;
    readonly sourceUseId?: string;
    readonly sourceComponentId?: string;
    readonly sourceUseAlias?: "awaited" | "base-feed" | "projected-feed" | "channel";
  }[];
} {
  owner.assertActive();
  const performed = performedDerivedResumeCalls.get(value);

  if (
    !performed ||
    performed.source.owner !== owner ||
    performed.source.actual !== value ||
    resumeSources.get(value) !== performed.source ||
    performed.source.reactive !== performed.receipt ||
    readActualReactiveConstruction(owner, value) !== performed.receipt ||
    performed.receipt.kind !== "derived" ||
    performed.receipt.arguments[0] !== performed.compute ||
    performed.descriptor.readCompute() !== performed.compute
  )
    throw new RenderFault("resume-source", "A Derived call lost its exact callback and receipt");

  const bindings = performed.descriptor.captureBindings();

  if (!Array.isArray(bindings))
    throw new RenderFault("resume-source", "Derived bindings require their actual lexical bridges");

  const seen = new Set<string>();

  for (const entry of bindings) {
    const bridge = resumeBindingBridges.get(entry.bridge);

    if (!entry.bindingId || seen.has(entry.bindingId) || !bridge || bridge.owner !== owner)
      throw new RenderFault("resume-source", "A Derived binding has no exact lexical bridge");

    seen.add(entry.bindingId);
  }

  return { source: performed.source, receipt: performed.receipt, bindings: [...bindings] };
}

/** @internal Read a source created in this exact active receiver preparation. */
export function readPreparedResumeSourceSlot(
  owner: Owner,
  slot: string,
  useId: string,
  componentId: string,
  kind: "state" | "derived",
): unknown {
  owner.assertActive();

  if (
    !preparingResumeSourceOwners.has(owner) ||
    !slot ||
    !useId ||
    !componentId ||
    (kind !== "state" && kind !== "derived")
  )
    throw new RenderFault(
      "resume-source",
      "A checked source slot is available only during receiver preparation",
    );

  const slots = new Map(receiverReactiveSlots.get(owner));
  let source = slots.get(slot);

  if (!source && useId && kind) {
    const matches = (ownerPerformedResumeSources.get(owner) ?? []).filter(
      (entry) =>
        entry.use.id === useId &&
        entry.use.component === componentId &&
        entry.use.kind === kind &&
        entry.reactive?.kind === kind,
    );

    if (matches.length === 1) {
      const candidate = matches[0]!;

      if ([...slots.values()].includes(candidate))
        throw new RenderFault("resume-source", "An actual source cannot own two Native slots");

      source = candidate;
      slots.set(slot, candidate);
      receiverReactiveSlots.set(owner, slots);
    }
  }

  const actual = source && readActualReactiveConstruction(owner, source.actual);

  if (
    !source ||
    !source.reactive ||
    actual !== source.reactive ||
    !readActualReactiveConstructionLedger(owner).includes(source.reactive) ||
    source.owner !== owner ||
    resumeSources.get(source.actual) !== source ||
    (useId !== undefined && source.use.id !== useId) ||
    (componentId !== undefined && source.use.component !== componentId) ||
    (kind !== undefined && source.use.kind !== kind)
  )
    throw new RenderFault("resume-source", "A source slot has no exact prepared construction");

  return source.actual;
}

function readPreparedResumeSourceProjection(
  owner: Owner,
  slot: string,
  useId: string,
  componentId: string,
  kind: "state" | "derived",
  projection: "accessor" | "native",
): unknown {
  const accessor = readPreparedResumeSourceSlot(owner, slot, useId, componentId, kind);

  if (projection === "accessor") return accessor;
  const source = readActualResumeSource(owner.context, accessor);

  if (!source?.reactive || source.owner !== owner || source.actual !== accessor)
    throw new RenderFault(
      "resume-source",
      "A Native projection lost its actual receiver construction",
    );

  return source.reactive.source;
}

function resolveCandidateReactiveSource(
  owner: Owner,
  slot: string,
  useId: string,
  componentId: string | undefined,
  kind: "state" | "derived",
): ActualResumeSource {
  owner.assertActive();
  const associated = receiverReactiveSlots.get(owner)?.get(slot);
  const matches = (ownerPerformedResumeSources.get(owner) ?? []).filter(
    (source) =>
      source.use.id === useId &&
      source.use.component === componentId &&
      source.use.kind === kind &&
      source.reactive?.kind === kind,
  );
  const source = associated ?? (matches.length === 1 ? matches[0] : undefined);

  if (
    !source ||
    !matches.includes(source) ||
    !source.reactive ||
    !readActualReactiveConstructionLedger(owner).includes(source.reactive) ||
    readActualReactiveConstruction(owner, source.actual) !== source.reactive ||
    resumeSources.get(source.actual) !== source
  )
    throw new RenderFault(
      "resume-source",
      "A Native slot has no unique actual receiver construction",
    );

  return source;
}

/** @internal Resolve a receiver slot to the exact source registered during its preparation. */
function resolveReceiverMetadataSlot(
  owner: Owner,
  slot: string,
  useId: string,
  componentId: string | undefined,
  kind: ResumeSourceUse["kind"],
): ActualResumeSource | undefined {
  const performed = receiverMetadataSlots.get(owner)?.get(slot);

  if (!performed) return;

  const source = performed.source;
  const call = readMetadataSourceCall(owner, source.actual);

  if (
    source.owner !== owner ||
    source.use.id !== useId ||
    source.use.component !== componentId ||
    source.use.kind !== kind ||
    performed.descriptor.expected?.nativeSlot !== slot ||
    performed.call.registration !== call.registration ||
    resumeSources.get(source.actual) !== source
  )
    throw new RenderFault("metadata-source", "A receiver slot lost its exact source registration");

  return source;
}

/** @internal Resolve only the exact actual constructor registered for this checked use and Owner. */
export function resolveActualResumeSource(
  owner: Owner,
  useId: string,
  componentId: string | undefined,
  kind: ResumeSourceUse["kind"],
): ActualResumeSource {
  owner.assertActive();

  const source = ownerResumeSources.get(owner)?.get(useId);

  if (
    !source ||
    source.owner !== owner ||
    source.use.component !== componentId ||
    source.use.kind !== kind
  )
    throw new RenderFault(
      "resume-source",
      "The required use has no matching actual receiver construction",
    );

  return source;
}

/** @internal Retrieve the actual previously recorded constructor result without reading it. */
export function readResumeSource(owner: Owner, use: ResumeSourceUse): unknown {
  owner.assertActive();

  const source = ownerResumeSources.get(owner)?.get(use.id);

  if (!source || source.use.component !== use.component || source.use.kind !== use.kind)
    throw new RenderFault("resume-source", "The checked use has no actual constructor result");

  return source.actual;
}

/** @internal Resolve an actual generated source without invoking public source/get protocols. */
export function readActualResumeSource(
  context: RuntimeContext,
  value: unknown,
): ActualResumeSource | undefined {
  if ((typeof value !== "object" || value === null) && typeof value !== "function") return;

  const query = readActualQueryPreparationInContext(context, value);
  const source = resumeSources.get(value) ?? (query ? resumeSources.get(query.view) : undefined);

  if (source?.owner.context !== context) return;

  source.owner.assertActive();

  return source;
}

function readActualResumeSourceOrNative(
  owner: Owner,
  value: unknown,
): ActualResumeSource | undefined {
  const direct = readActualResumeSource(owner.context, value);

  if (direct) return direct;
  const matches = (ownerPerformedResumeSources.get(owner) ?? []).filter(
    (source) => source.reactive?.source === value,
  );

  if (matches.length > 1)
    throw new RenderFault(
      "resume-source",
      "A Native source projection has ambiguous actual receipts",
    );

  return matches[0];
}

/**
 * @internal Prepare cached native closure fields in the caller's existing codec session.
 * The caller supplies actual required capture objects, not site labels or copied sources.
 */
export function prepareRequiredResumeCapture(
  owner: Owner,
  values: readonly unknown[],
  graphs: readonly Graph[],
  codec: RequiredTransferCodec,
): ReturnType<typeof prepareRequiredTransferCapture> {
  owner.assertActive();

  const session = serverSessions.get(owner.context);

  if (!session)
    throw new RenderFault("resume-source", "Required capture has no actual server response");

  assertServerSessionDataBindingReady(session);

  const roots = values.map((value) => {
    const source = readActualResumeSource(owner.context, value);

    if (!source?.reactive || serverSessions.get(source.owner.context) !== session)
      throw new RenderFault(
        "resume-source",
        "A required reactive root has no actual response construction",
      );

    return {
      source: source.reactive.construction.source,
      construction: source.reactive.construction,
    };
  });

  return prepareRequiredTransferCapture({ graphs, roots, codec });
}

type RequiredAdoptionOptions = Parameters<typeof prepareRequiredTransferAdoption>[1];

type RequiredChannelRow = {
  readonly ownerId: string;
  readonly componentId: string;
  readonly useId: string;
  readonly graph: number;
  readonly storeSlot: string;
  readonly memberName: string;
  readonly opening: ResumeValue;
};

type PageStreamBindings = (NonNullable<RequiredAdoptionOptions["streamBindings"]>[number] & {
  readonly graph: Graph;
})[];

function channelBindingReference(graph: Graph, memberName: string): string {
  const use = readActualGraphConstruction(graph)?.checkedUse;

  if (use?.kind !== "graph" || !use.id || !memberName)
    throw new RenderFault("resume-source", "A Channel has no checked Graph declaration");

  return JSON.stringify([use.component ?? null, use.id, memberName]);
}

function checkedChannelPreparation(source: ActualResumeSource): ActualChannelPreparation {
  const channel = readActualChannelPreparation(source.owner, source.actual, source.use);

  if (
    !channel ||
    channel !== source.channel ||
    channel.view !== source.actual ||
    source.use.kind !== "channel" ||
    !source.use.component ||
    channel.environment !== currentDataBindingEnvironment(source.owner.context)
  )
    throw new RenderFault("resume-source", "The checked Channel lost its real Data view");

  return channel;
}

function retainPageBinding(entries: PageStreamBindings, channel: ActualChannelPreparation): string {
  const reference = channelBindingReference(channel.graph, channel.memberName);
  const current = entries.find((item) => item.binding === channel.binding);

  if (current) {
    if (current.graph !== channel.graph || current.reference !== reference)
      throw new RenderFault("resume-source", "One Channel binding has two addresses");
  } else {
    if (entries.some((item) => item.graph === channel.graph && item.reference === reference))
      throw new RenderFault("resume-source", "One checked Channel member has two bindings");

    entries.push({ graph: channel.graph, binding: channel.binding, reference });
  }

  return reference;
}

/** @internal Native image and exact generated reactive source slots in the shared graph arena. */
export interface RequiredResumeCaptureImage {
  readonly image: ReturnType<typeof prepareRequiredTransferCapture>["image"];
  readonly channels?: readonly RequiredChannelRow[];
  readonly reactive: readonly {
    readonly slot: string;
    readonly ownerId: string;
    readonly useId: string;
    readonly componentId?: string;
    readonly kind: "state" | "derived";
  }[];
  readonly queries: readonly {
    readonly ownerId: string;
    readonly useId: string;
    readonly componentId?: string;
    readonly graph: number;
    readonly storeSlot?: string;
    readonly callerSlot?: string;
    readonly role: "raw";
    readonly callArguments?: readonly ResumeValue[];
    readonly argumentArity?: number;
    readonly inputSupplied?: boolean;
    readonly optionsSupplied?: boolean;
    readonly phaseSlot?: string;
    readonly resultSlot?: string;
    readonly primaryWatch?: true;
    readonly phase: "acquired" | "failed";
    readonly hasFailure: boolean;
    readonly failure?: ResumeValue;
  }[];
  readonly feeds?: readonly {
    readonly ownerId: string;
    readonly useId: string;
    readonly componentId?: string;
    readonly graph: number;
    readonly group: string;
    readonly storeSlot: string;
    readonly projection?: number;
    readonly primary: boolean;
    readonly callArguments?: readonly ResumeValue[];
    readonly argumentArity?: number;
    readonly inputSupplied?: boolean;
    readonly optionsSupplied?: boolean;
    readonly baseUseId?: string;
    readonly baseComponentId?: string;
    readonly policyKind?: "reduce";
    readonly policyInitial?: ResumeValue;
    readonly captureBindings?: readonly {
      readonly bindingId: string;
      readonly captureId: string;
    }[];
    readonly sourceCaptures?: readonly { readonly bindingId: string; readonly captureId: string }[];
    readonly mirrors: readonly {
      readonly field: "sourceCell" | "projectedValue" | "failure" | "projectionFailure";
      readonly slot: string;
    }[];
  }[];
  readonly mapped: readonly {
    readonly slot: string;
    readonly ownerId: string;
    readonly mappingId: string;
    readonly componentId: string;
    readonly slotName: string;
  }[];
}

function assertRequiredQueryResultImage(
  image: RequiredResumeCaptureImage["image"],
  slot: string,
  storeSlot: string | undefined,
): void {
  const store = image.stores.find((row) => row.slot === storeSlot);
  const result = image.nodes.find((row) => row.slot === slot);

  if (
    !store ||
    store.kind !== "query" ||
    store.bound !== false ||
    !store.hasValue ||
    !result ||
    result.kind !== "computed" ||
    !result.hasValue ||
    result.hasError ||
    !image.roots.includes(slot) ||
    result.sources.length !== 2
  )
    throw new RenderFault("resume-source", "A Query result has no transferred raw base");

  const facets = new Set<string>();

  for (const dependency of result.sources) {
    const node = image.nodes.find((row) => row.slot === dependency);

    if (
      node?.kind !== "native" ||
      node.store !== store.slot ||
      (node.facet !== "available" && node.facet !== "value") ||
      facets.has(node.facet)
    )
      throw new RenderFault("resume-source", "A Query result has a foreign Store dependency");

    facets.add(node.facet);
  }
}

/** @internal The native plan and captured Data publishers for this exact receiver candidate. */
export interface PreparedRequiredRouteTransfer extends TransferPublication {
  recheck(): void;
  publishLocal(): void;
  activate(): void;
}

/** @internal Prepare real source counterparts in the candidate's existing decode arena. */
async function prepareRequiredTransferResumeAdoptionCore(
  owner: Owner,
  sidecar: unknown,
  owners: ReadonlyMap<string, Owner>,
  decode: (encoded: unknown) => unknown,
  mappedStateWrites: RequiredAdoptionOptions["mappedStateWrites"],
  mappings: RouteMappedInputsRestoreContext | undefined,
  observationCohort?: PassiveQueryObservationCohort,
  expectedCandidate?: import("./resume.ts").ResumePreparationCandidate,
  expectedCandidateKind?: "ordinary" | "route",
): Promise<PreparedRequiredRouteTransfer> {
  owner.assertActive();
  const ordinaryCandidate = expectedCandidate?.kind === "ordinary" ? expectedCandidate : undefined;

  if (expectedCandidateKind === "ordinary" && !ordinaryCandidate)
    throw new RenderFault("resume-source", "Ordinary adoption has no exact source candidate");

  const incomingQueries = new Map<object, unknown>();
  const transferredQueries: { view: object; store: object }[] = [];
  const candidateQueryWitnessesUsed = new Set<CandidateQueryCapabilityWitness>();
  const candidateFeedWitnessesUsed = new Set<CandidateFeedCapabilityWitness>();
  const candidateFeedProjectionWitnessesUsed = new Set<CandidateFeedProjectionCapabilityWitness>();

  if (typeof sidecar !== "object" || sidecar === null)
    throw new RenderFault(
      "resume-source",
      "Native receiver writes require their actual captured image",
    );

  assertQueryTransferShape(sidecar, expectedCandidateKind);

  const image = Object.getOwnPropertyDescriptor(sidecar, "image");
  const rows = Object.getOwnPropertyDescriptor(sidecar, "reactive");
  const queries = Object.getOwnPropertyDescriptor(sidecar, "queries");
  const mapped = Object.getOwnPropertyDescriptor(sidecar, "mapped");
  const feeds = Object.getOwnPropertyDescriptor(sidecar, "feeds");

  if (
    !image ||
    !("value" in image) ||
    !rows ||
    !("value" in rows) ||
    !Array.isArray(rows.value) ||
    !queries ||
    !("value" in queries) ||
    !Array.isArray(queries.value) ||
    !mapped ||
    !("value" in mapped) ||
    !Array.isArray(mapped.value) ||
    (feeds !== undefined && !("value" in feeds)) ||
    (feeds !== undefined && feeds.value !== undefined && !Array.isArray(feeds.value))
  )
    throw new RenderFault(
      "resume-source",
      "The native image has no own-data source correspondence",
    );

  if (typeof image.value !== "object" || image.value === null || Array.isArray(image.value))
    throw new RenderFault("resume-source", "The native image is not an object");

  const transfer = {
    image: image.value,
    reactive: rows.value,
    queries: queries.value,
    mapped: mapped.value,
    ...(feeds && "value" in feeds && feeds.value !== undefined ? { feeds: feeds.value } : {}),
  } as RequiredResumeCaptureImage;
  const imageGraphs = Object.getOwnPropertyDescriptor(transfer.image, "graphs");

  if (!imageGraphs || !("value" in imageGraphs) || !Array.isArray(imageGraphs.value))
    throw new RenderFault("resume-feed", "The Native graph table is not own data");

  const reactive: RequiredAdoptionOptions["reactive"][number][] = [];
  const sources: RequiredAdoptionOptions["sources"][number][] = [];

  type PositionedAdoptionEntry = NonNullable<RequiredAdoptionOptions["positioned"]>[number];
  const positioned: PositionedAdoptionEntry[] = [];
  const graphs: Graph[] = [];
  const rechecks: (() => void)[] = [];
  const publications: (() => void)[] = [];
  const activations: (() => void)[] = [];
  const discards: (() => void)[] = [];

  if (observationCohort)
    discards.push(() => discardPassiveQueryObservationCohort(observationCohort));

  const capturedQueries = new Set<object>();
  const capturedOutcomes = new Set<object>();
  const capturedPhases = new Set<string>();
  const capturedResultSlots = new Set<string>();
  const capturedResultViews = new Set<object>();
  const expectedPrimaryWatchViews = new Set<object>();
  const capturedPrimaryWatchViews = new Set<object>();

  type FeedAdoptionRow = NonNullable<RequiredResumeCaptureImage["feeds"]>[number];
  type FeedAdoptionPreparation = NonNullable<ReturnType<typeof readActualFeedPreparation>>;
  type FeedAdoptionCheckpoint = NonNullable<FeedAdoptionPreparation["attachment"]>["checkpoint"];
  const sourceSlots = new Set<string>();
  const positionedSlots = new Set<string>();
  const feedRowsByGroup = new Map<string, FeedAdoptionRow[]>();
  const feedSourceUses: {
    readonly row: FeedAdoptionRow;
    readonly source: ActualResumeSource;
    readonly feed: FeedAdoptionPreparation;
    readonly attachment: NonNullable<FeedAdoptionPreparation["attachment"]>;
  }[] = [];
  const feedMirrorTargets = new Map<string, object>();
  const feedClaims = new Set<object>();
  const feedAttemptsRechecked = new Set<object>();
  const publishedFeedClaims = new Set<object>();

  type PositionedImageRow = {
    readonly slot: string;
    readonly store: string;
    readonly seed: unknown;
    readonly projections: number;
  };
  const readRequiredField = (record: object, name: string): unknown => {
    const descriptor = Object.getOwnPropertyDescriptor(record, name);

    if (!descriptor || !("value" in descriptor))
      throw new RenderFault(
        "resume-feed",
        "A required Feed sidecar field is not own data: " + name,
      );

    return descriptor.value;
  };
  const readOptionalField = (
    record: object,
    name: string,
  ): { readonly present: boolean; readonly value?: unknown } => {
    const descriptor = Object.getOwnPropertyDescriptor(record, name);

    if (!descriptor) return { present: false };

    if (!("value" in descriptor))
      throw new RenderFault(
        "resume-feed",
        "An optional Feed sidecar field is not own data: " + name,
      );

    return { present: true, value: descriptor.value };
  };
  const nativePositionsField = Object.getOwnPropertyDescriptor(transfer.image, "positioned");

  if (nativePositionsField && !("value" in nativePositionsField))
    throw new RenderFault("resume-feed", "The Native positioned image is not own data");

  const positionedImage =
    nativePositionsField && "value" in nativePositionsField
      ? nativePositionsField.value
      : undefined;

  if (positionedImage !== undefined && !Array.isArray(positionedImage))
    throw new RenderFault("resume-feed", "The Native positioned image is not an array");

  const positionedImageRows: PositionedImageRow[] = [];

  for (const encoded of positionedImage ?? []) {
    if (typeof encoded !== "object" || encoded === null || Array.isArray(encoded))
      throw new RenderFault("resume-feed", "A Native positioned row is not an object");

    const slot = readRequiredField(encoded, "slot");
    const storeSlot = readRequiredField(encoded, "store");
    const seed = readRequiredField(encoded, "seed");
    const projections = readRequiredField(encoded, "projections");

    if (
      typeof slot !== "string" ||
      !slot ||
      typeof storeSlot !== "string" ||
      !storeSlot ||
      typeof projections !== "number" ||
      !Number.isSafeInteger(projections) ||
      projections < 0
    )
      throw new RenderFault(
        "resume-feed",
        "A Native positioned row has invalid slots or projection count",
      );

    positionedImageRows.push({ slot, store: storeSlot, seed, projections });
  }

  const validatedFeedRows: FeedAdoptionRow[] = [];

  for (const encoded of transfer.feeds ?? []) {
    if (typeof encoded !== "object" || encoded === null || Array.isArray(encoded))
      throw new RenderFault("resume-feed", "A Feed row is not an own-data object");

    const ownerId = readRequiredField(encoded, "ownerId");
    const useId = readRequiredField(encoded, "useId");
    const graph = readRequiredField(encoded, "graph");
    const group = readRequiredField(encoded, "group");
    const storeSlot = readRequiredField(encoded, "storeSlot");
    const primary = readRequiredField(encoded, "primary");
    const mirrorsValue = readRequiredField(encoded, "mirrors");
    const component = readOptionalField(encoded, "componentId");
    const projection = readOptionalField(encoded, "projection");

    if (
      typeof ownerId !== "string" ||
      !ownerId ||
      typeof useId !== "string" ||
      !useId ||
      typeof graph !== "number" ||
      !Number.isSafeInteger(graph) ||
      graph < 0 ||
      graph >= imageGraphs.value.length ||
      typeof group !== "string" ||
      !group ||
      typeof storeSlot !== "string" ||
      !storeSlot ||
      typeof primary !== "boolean" ||
      !Array.isArray(mirrorsValue) ||
      (component.present && (typeof component.value !== "string" || !component.value)) ||
      (projection.present &&
        (typeof projection.value !== "number" ||
          !Number.isSafeInteger(projection.value) ||
          projection.value < 0))
    )
      throw new RenderFault("resume-feed", "A required Feed row has invalid own-data metadata");

    const mirrors: RequiredFeedRow["mirrors"][number][] = [];
    const mirrorFields = new Set<string>();

    for (const encodedMirror of mirrorsValue) {
      if (
        typeof encodedMirror !== "object" ||
        encodedMirror === null ||
        Array.isArray(encodedMirror)
      )
        throw new RenderFault("resume-feed", "A Feed mirror row is not an object");

      const field = readRequiredField(encodedMirror, "field");
      const slot = readRequiredField(encodedMirror, "slot");

      if (
        (field !== "sourceCell" &&
          field !== "projectedValue" &&
          field !== "failure" &&
          field !== "projectionFailure") ||
        mirrorFields.has(String(field)) ||
        typeof slot !== "string" ||
        !slot
      )
        throw new RenderFault("resume-feed", "A Feed mirror row has invalid own-data metadata");

      mirrorFields.add(String(field));
      mirrors.push({ field, slot });
    }

    validatedFeedRows.push({
      ownerId,
      useId,
      graph,
      group,
      storeSlot,
      primary,
      mirrors,
      ...(component.present ? { componentId: component.value as string } : {}),
      ...(projection.present ? { projection: projection.value as number } : {}),
    });
  }

  if (
    positionedImageRows.length !==
      validatedFeedRows
        .map((row) => row.group)
        .filter((group, index, all) => all.indexOf(group) === index).length ||
    positionedImageRows.some(
      (position) => !validatedFeedRows.some((row) => row.group === position.slot),
    )
  )
    throw new RenderFault(
      "resume-feed",
      "Every positioned Native image group needs exact Feed rows",
    );

  const positionedBySlot = new Map(positionedImageRows.map((row) => [row.slot, row] as const));

  if (positionedBySlot.size !== positionedImageRows.length)
    throw new RenderFault("resume-feed", "The Native image repeats a positioned slot");

  const feedGroupsValidated = new Map<
    string,
    { readonly position: PositionedImageRow; readonly rows: FeedAdoptionRow[] }
  >();
  const checkedFeedRowKeys = new Set<string>();

  for (const row of validatedFeedRows) {
    const useKey = JSON.stringify([row.ownerId, row.useId, row.componentId ?? null]);

    if (checkedFeedRowKeys.has(useKey))
      throw new RenderFault("resume-feed", "A Feed sidecar repeats an actual checked use");

    checkedFeedRowKeys.add(useKey);
    const position = positionedBySlot.get(row.group);
    const store = transfer.image.stores.find((entry) => entry.slot === row.storeSlot);

    if (
      !position ||
      position.store !== row.storeSlot ||
      !store ||
      store.kind !== "stream" ||
      store.graph !== row.graph
    )
      throw new RenderFault(
        "resume-feed",
        "A Feed row does not match its Native positioned group and Store row",
      );

    const group = feedGroupsValidated.get(row.group) ?? { position, rows: [] };

    if (group.position !== position)
      throw new RenderFault("resume-feed", "A Feed group changed Native identity");

    group.rows.push(row);
    feedGroupsValidated.set(row.group, group);
    const rowsForGroup = feedRowsByGroup.get(row.group) ?? [];

    rowsForGroup.push(row);
    feedRowsByGroup.set(row.group, rowsForGroup);
  }

  for (const { position, rows } of feedGroupsValidated.values()) {
    const primaryRows = rows.filter((row) => row.primary);
    const projections = rows.filter((row) => row.projection !== undefined);
    const ordinals = new Set(projections.map((row) => row.projection!));

    if (
      primaryRows.length !== 1 ||
      ordinals.size !== projections.length ||
      ordinals.size !== position.projections ||
      [...ordinals].some((ordinal) => ordinal < 0 || ordinal >= position.projections)
    )
      throw new RenderFault("resume-feed", "A Feed group has duplicate primary or projection rows");
  }

  const reactiveSourceBySlot = new Map<string, ActualResumeSource>();
  const resolveReactiveEntry = (
    creator: Owner,
    entry: RequiredResumeCaptureImage["reactive"][number],
  ): ActualResumeSource => {
    const source = resolveReceiverMetadataSlot(
      creator,
      entry.slot,
      entry.useId,
      entry.componentId,
      entry.kind,
    );

    if (source) return source;

    return resolveCandidateReactiveSource(
      creator,
      entry.slot,
      entry.useId,
      entry.componentId,
      entry.kind,
    );
  };

  for (const entry of transfer.reactive) {
    const creator = owners.get(entry.ownerId);

    if (!creator || creator.context !== owner.context)
      throw new RenderFault("resume-source", "A required target has no actual receiver Owner");

    const source = resolveReactiveEntry(creator, entry);

    if (validatedRouteReactiveSources.has(sidecar)) {
      const sourceImageIdField = Object.getOwnPropertyDescriptor(sidecar, "sourceImageId");
      const sourceImageId =
        sourceImageIdField && "value" in sourceImageIdField ? sourceImageIdField.value : undefined;

      if (
        (sourceImageIdField !== undefined &&
          (!("value" in sourceImageIdField) ||
            typeof sourceImageId !== "string" ||
            !sourceImageId)) ||
        resolveValidatedRouteReactiveSource(
          sidecar,
          creator,
          entry.slot,
          entry.useId,
          entry.componentId,
          entry.kind,
          sourceImageId,
        ) !== source
      )
        throw new RenderFault(
          "resume-source",
          "Native adoption lost the source gate's exact target",
        );
    }

    if (reactiveSourceBySlot.has(entry.slot))
      throw new RenderFault("resume-source", "A reactive Native slot was assigned more than once");

    reactiveSourceBySlot.set(entry.slot, source);

    if (!source.reactive)
      throw new RenderFault("resume-source", "A reactive slot resolved to another source role");

    reactive.push({
      slot: entry.slot,
      target: source.reactive.source,
      construction: source.reactive.construction,
    });
    rechecks.push(() => {
      if (resolveReactiveEntry(creator, entry) !== source)
        throw new RenderFault(
          "resume-source",
          "An actual target construction changed during preparation",
        );
    });
  }

  for (const entry of transfer.mapped) {
    if (!mappings)
      throw new RenderFault(
        "resume-source",
        "Ordinary adoption cannot consume route mapped inputs",
      );

    const target = mappings.resolveTransferSource(
      entry.mappingId,
      entry.componentId,
      entry.ownerId,
      entry.slotName,
    );

    reactive.push({ slot: entry.slot, target: target.source, construction: target.construction });
    rechecks.push(() => {
      const current = mappings.resolveTransferSource(
        entry.mappingId,
        entry.componentId,
        entry.ownerId,
        entry.slotName,
      );

      if (current.source !== target.source || current.construction !== target.construction)
        throw new RenderFault(
          "resume-source",
          "The actual mapped target changed during preparation",
        );
    });
  }

  try {
    for (const entry of transfer.queries) {
      const creator = owners.get(entry.ownerId);

      if (!creator || creator.context !== owner.context)
        throw new RenderFault("resume-source", "A required query has no actual receiver Owner");

      const source = resolveActualResumeSource(creator, entry.useId, entry.componentId, "query");
      const useKey = ordinaryResumeQueryArgumentKey(entry.ownerId, entry.useId);

      if (ordinaryCandidate) {
        const invocation = ordinaryResumeQueryArguments.get(ordinaryCandidate)?.get(useKey);

        if (!invocation || invocation.role !== entry.role)
          throw new RenderFault(
            "resume-source",
            "An ordinary Query use lost its proven source role",
          );
      }

      let query = readActualQueryPreparation(creator, source.actual);

      if (ordinaryCandidate && entry.callArguments !== undefined) {
        const witness = candidateQueryCapabilityWitnesses.get(ordinaryCandidate)?.get(source);

        if (
          !witness ||
          witness.source !== source ||
          witness.owner !== creator ||
          witness.use !== source.use
        )
          throw new RenderFault(
            "resume-source",
            "An ordinary Query image row has no exact candidate API capability",
          );

        if (!candidateQueryWitnessesUsed.has(witness)) {
          recheckCandidateQueryCapabilityWitness(ordinaryCandidate, witness);
          candidateQueryWitnessesUsed.add(witness);
          rechecks.push(() => recheckCandidateQueryCapabilityWitness(ordinaryCandidate, witness));
        }
      }

      if (!query || query.checkedUse !== source.use)
        throw new RenderFault("resume-source", "A required query has no actual new Data call");

      if (query.preparationDelivered) {
        try {
          await query.preparationDelivered;
        } catch (reason) {
          const failed = readActualQueryPreparation(creator, source.actual);

          if (
            entry.phase !== "failed" ||
            failed?.phaseState !== "failed" ||
            failed.hasSuccessfulInput
          )
            throw reason;
        }
      }

      owner.assertActive();
      creator.assertActive();
      query = readActualQueryPreparation(creator, source.actual);

      if (!query || query.checkedUse !== source.use || query.phaseState === "validating")
        throw new RenderFault(
          "resume-source",
          "A required query has not delivered its actual preparation",
        );

      if (
        !Number.isSafeInteger(entry.graph) ||
        entry.graph < 0 ||
        entry.graph >= transfer.image.graphs.length ||
        (graphs[entry.graph] !== undefined && graphs[entry.graph] !== query.graph)
      )
        throw new RenderFault("resume-source", "Required query graph correspondence changed");

      graphs[entry.graph] = query.graph;

      const primaryWatch = query.primaryWatch;
      const primaryWatchField = readOwnResumeField(entry, "primaryWatch");

      if (primaryWatch) expectedPrimaryWatchViews.add(query.view);

      const invocationRow =
        expectedCandidateKind === "route"
          ? !capturedQueries.has(query.view)
          : entry.callArguments !== undefined;

      if (invocationRow) {
        if (primaryWatchField.present !== (primaryWatch !== undefined))
          throw new RenderFault("resume-source", "A primary raw Watch lost its issued witness");
      } else if (primaryWatchField.present) {
        throw new RenderFault("resume-source", "A primary raw Watch is not on its invocation row");
      }

      if (primaryWatchField.present) {
        if (
          primaryWatchField.value !== true ||
          !primaryWatch ||
          query.kind !== "profiled" ||
          query.sourceRole !== "raw" ||
          query.phaseState !== "acquired" ||
          !query.passivePreparation ||
          !observationCohort ||
          typeof entry.callerSlot !== "string" ||
          !entry.callerSlot ||
          entry.storeSlot !== undefined ||
          entry.role !== "raw" ||
          capturedPrimaryWatchViews.has(query.view)
        )
          throw new RenderFault("resume-source", "A primary raw Watch has no exact caller");

        primaryWatch.recheck();
        rechecks.push(primaryWatch.prepareTransferCheck());
        capturedPrimaryWatchViews.add(query.view);
        const originalPassive = query.passivePreparation;
        const originalCallerSlot = entry.callerSlot;

        rechecks.push(() => {
          primaryWatch.recheck();
          const current = readActualQueryPreparation(creator, source.actual);
          const flag = readOwnResumeField(entry, "primaryWatch");

          if (
            !flag.present ||
            flag.value !== true ||
            readOwnResumeField(entry, "callerSlot").value !== originalCallerSlot ||
            readOwnResumeField(entry, "role").value !== "raw" ||
            readOwnResumeField(entry, "storeSlot").present ||
            !current ||
            current.primaryWatch !== primaryWatch ||
            current.passivePreparation !== originalPassive
          )
            throw new RenderFault("resume-source", "A primary raw Watch witness changed");
        });
      }

      if (entry.phaseSlot !== undefined && !capturedPhases.has(entry.phaseSlot)) {
        if (!query.phase || !query.phaseConstruction)
          throw new RenderFault(
            "resume-source",
            "A required validation phase has no actual constructor",
          );

        reactive.push({
          slot: entry.phaseSlot,
          target: query.phase,
          construction: query.phaseConstruction,
        });
        capturedPhases.add(entry.phaseSlot);
      }

      if (entry.resultSlot !== undefined) {
        const resultSlot = entry.resultSlot;
        const result = query.result;

        if (
          typeof entry.resultSlot !== "string" ||
          !entry.resultSlot ||
          entry.role !== query.sourceRole ||
          query.sourceRole !== "raw" ||
          query.kind !== "profiled" ||
          query.phaseState !== "acquired" ||
          !query.passivePreparation ||
          !result ||
          capturedResultSlots.has(entry.resultSlot) ||
          capturedResultViews.has(query.view) ||
          reactive.some((item) => item.slot === entry.resultSlot || item.target === result.source)
        )
          throw new RenderFault("resume-source", "A Query result lost its unique actual receiver");

        const physicalSlot =
          entry.callerSlot === undefined
            ? entry.storeSlot
            : transfer.image.callers.find((row) => row.slot === entry.callerSlot)?.store;

        assertRequiredQueryResultImage(transfer.image, resultSlot, physicalSlot);
        result.recheck();
        reactive.push({
          slot: entry.resultSlot,
          target: result.source,
          construction: result.construction,
        });
        capturedResultSlots.add(entry.resultSlot);
        capturedResultViews.add(query.view);
        rechecks.push(() => {
          result.recheck();
          const current = readActualQueryPreparation(creator, source.actual);
          const slot = readOwnResumeField(entry, "resultSlot");

          if (!slot.present || slot.value !== resultSlot || current?.result !== result)
            throw new RenderFault("resume-source", "A Query result correspondence changed");

          assertRequiredQueryResultImage(transfer.image, resultSlot, physicalSlot);
        });
      }

      query.recheckSourceAliases();
      rechecks.push(query.recheckSourceAliases);

      const passive = query.passivePreparation;

      if (
        query.sourceRole !== "raw" ||
        entry.role !== "raw" ||
        (query.callFacts !== undefined && query.callFacts.sourceRole !== "raw")
      )
        throw new RenderFault("resume-source", "A Query lost its original issued raw source role");

      if (ordinaryCandidate) {
        const invocation = ordinaryResumeQueryArguments.get(ordinaryCandidate)?.get(useKey);

        if (!invocation || invocation.role !== "raw")
          throw new RenderFault("resume-source", "A Query invocation lost its issued source role");
      }

      if (entry.storeSlot !== undefined && entry.callerSlot !== undefined)
        throw new RenderFault(
          "resume-source",
          "A query correspondence cannot combine physical and caller slots",
        );

      const sourceSlot = entry.callerSlot ?? entry.storeSlot;

      if (sourceSlot !== undefined) {
        if (!passive || sourceSlots.has(sourceSlot))
          throw new RenderFault(
            "resume-source",
            "A required source has no unique actual passive Data claim",
          );

        const caller =
          entry.callerSlot === undefined
            ? undefined
            : transfer.image.callers.find((row) => row.slot === entry.callerSlot);
        const physicalSlot = entry.callerSlot === undefined ? entry.storeSlot : caller?.store;
        const physical = transfer.image.stores.find((row) => row.slot === physicalSlot);

        if (
          !physical ||
          physical.kind !== "query" ||
          physical.graph !== entry.graph ||
          physical.bound !== false ||
          (entry.callerSlot !== undefined && !caller)
        )
          throw new RenderFault(
            "resume-source",
            "A query correspondence lost its native physical or caller image row",
          );

        sourceSlots.add(sourceSlot);
        const claim = passive.prepareSourceClaim("raw");

        if (primaryWatchField.present) {
          if (!caller || claim !== passive.claim || claim.store !== query.store)
            throw new RenderFault("resume-source", "A primary raw Watch lost its original claim");

          const graph = entry.graph;

          rechecks.push(() => {
            if (
              readOwnResumeField(entry, "graph").value !== graph ||
              transfer.image.callers.find((row) => row.slot === sourceSlot) !== caller ||
              caller.store !== physicalSlot ||
              transfer.image.stores.find((row) => row.slot === physicalSlot) !== physical ||
              physical.kind !== "query" ||
              physical.graph !== graph ||
              physical.bound !== false
            )
              throw new RenderFault("resume-source", "A primary raw Watch caller image changed");
          });
        }

        sources.push({ slot: sourceSlot, claim });
      }

      if (passive && !capturedQueries.has(query.view)) {
        capturedQueries.add(query.view);
        rechecks.push(passive.recheck);
        publications.push(passive.publish);

        if (ordinaryCandidate && query.store && !query.result)
          transferredQueries.push({ view: query.view, store: query.store });

        if (passive.activate) activations.push(passive.activate);
        discards.push(passive.discard);
      }

      if (query.kind === "profiled" && !capturedOutcomes.has(query.view)) {
        capturedOutcomes.add(query.view);
        const outcome = prepareAdoptedQueryOutcome(creator, query.view, {
          phase: entry.phase,
          hasFailure: entry.hasFailure,
          failure: entry.hasFailure ? decode(entry.failure) : undefined,
        });

        rechecks.push(outcome.recheck);
        publications.push(outcome.publish);
      }

      rechecks.push(() => {
        const current = readActualQueryPreparation(creator, source.actual);

        if (
          !current ||
          current.checkedUse !== source.use ||
          current.graph !== query!.graph ||
          current.store !== query!.store ||
          current.sourceRole !== "raw" ||
          (current.callFacts !== undefined && current.callFacts.sourceRole !== "raw") ||
          current.phaseConstruction !== query!.phaseConstruction
        )
          throw new RenderFault(
            "resume-source",
            "The actual Data source changed during native preparation",
          );
      });
    }

    for (const view of expectedPrimaryWatchViews)
      if (!capturedPrimaryWatchViews.has(view))
        throw new RenderFault("resume-source", "A primary raw Watch has no invocation row");

    type FeedAdoptionGroup = {
      readonly position: PositionedImageRow;
      readonly graph: Graph;
      readonly claim: NonNullable<FeedAdoptionPreparation["attachment"]>["claim"];
      readonly restoration: NonNullable<FeedAdoptionPreparation["attachment"]>["restoration"];
      readonly checkpoint: NonNullable<FeedAdoptionPreparation["attachment"]>["checkpoint"];
    };
    const feedGroups = new Map<string, FeedAdoptionGroup>();
    const feedDecodedSeeds = new Map<string, FeedAdoptionCheckpoint>();
    const feedClaimGroups = new Map<object, string>();

    for (const [groupId, rowsForGroup] of feedRowsByGroup) {
      const position = positionedBySlot.get(groupId);

      if (!position)
        throw new RenderFault("resume-feed", "A required Feed has no positioned Native record");

      for (const entry of rowsForGroup) {
        const creator = owners.get(entry.ownerId);

        if (!creator || creator.context !== owner.context)
          throw new RenderFault("resume-feed", "A required Feed has no actual candidate Owner");

        const source = resolveActualResumeSource(creator, entry.useId, entry.componentId, "feed");
        const feed = readActualFeedPreparation(creator, source.actual, source.use);

        if (ordinaryCandidate) {
          if (entry.projection === undefined) {
            const witness = candidateFeedCapabilityWitnesses.get(ordinaryCandidate)?.get(source);

            if (
              !witness ||
              witness.source !== source ||
              witness.owner !== creator ||
              witness.use !== source.use
            )
              throw new RenderFault(
                "resume-feed",
                "An ordinary base Feed row has no exact candidate API capability",
              );

            if (!candidateFeedWitnessesUsed.has(witness)) {
              recheckCandidateFeedCapabilityWitness(ordinaryCandidate, witness, true);
              candidateFeedWitnessesUsed.add(witness);
              rechecks.push(() =>
                recheckCandidateFeedCapabilityWitness(ordinaryCandidate, witness, true),
              );
            }
          } else {
            const witness = candidateFeedProjectionCapabilityWitnesses
              .get(ordinaryCandidate)
              ?.get(source);

            if (
              !witness ||
              witness.source !== source ||
              witness.owner !== creator ||
              witness.projectUse !== source.use ||
              witness.projectionOrdinal !== entry.projection
            )
              throw new RenderFault(
                "resume-feed",
                "An ordinary projection row has no exact candidate Data witness",
              );

            if (!candidateFeedProjectionWitnessesUsed.has(witness)) {
              recheckCandidateFeedProjectionCapabilityWitness(ordinaryCandidate, witness, true);
              candidateFeedProjectionWitnessesUsed.add(witness);
              rechecks.push(() =>
                recheckCandidateFeedProjectionCapabilityWitness(ordinaryCandidate, witness, true),
              );
            }
          }
        }

        if (
          !source.feed ||
          !feed ||
          feed.receipt !== source.feed.receipt ||
          source.owner !== creator ||
          source.use.id !== entry.useId ||
          source.use.component !== entry.componentId ||
          source.use.kind !== "feed" ||
          feed.checkedUse !== source.use ||
          feed.view !== source.actual ||
          feed.facts.owner !== creator ||
          feed.facts.declaration.kind !== "positioned-stream"
        )
          throw new RenderFault(
            "resume-feed",
            "A required Feed row lost its actual checked Data call",
          );

        feed.recheck();

        const store = transfer.image.stores.find((row) => row.slot === entry.storeSlot);

        if (
          !store ||
          store.kind !== "stream" ||
          store.graph !== entry.graph ||
          store.bound !== (feed.facts.binding !== undefined) ||
          entry.graph !== rowsForGroup[0]!.graph ||
          (feed.facts.graph !== graphs[entry.graph] && graphs[entry.graph] !== undefined)
        )
          throw new RenderFault(
            "resume-feed",
            "A Feed claim crossed its actual StreamStore image row",
          );

        if (graphs[entry.graph] === undefined) graphs[entry.graph] = feed.facts.graph;
        else if (graphs[entry.graph] !== feed.facts.graph)
          throw new RenderFault("resume-feed", "A required Feed row changed its actual graph");

        const attachment = feed.attachment;

        if (attachment && !feedClaims.has(attachment.claim)) {
          feedClaims.add(attachment.claim);
          discards.push(() => discardRequiredFeedClaim(attachment.claim));
        }

        if (
          !attachment ||
          attachment.restoration !== attachment.claim.restoration ||
          attachment.claim.store !== attachment.restoration.source ||
          attachment.restoration.source !== feed.baseGroup.backingSource
        )
          throw new RenderFault(
            "resume-feed",
            "A required Feed has no attached actual Native claim",
          );

        const attempt = requiredFeedClaims.get(attachment.claim);

        if (!attempt || attempt.claim !== attachment.claim)
          throw new RenderFault(
            "resume-feed",
            "A required Feed claim has no retained acquisition attempt",
          );

        if (!feedAttemptsRechecked.has(attachment.claim)) {
          feedAttemptsRechecked.add(attachment.claim);
          rechecks.push(() => {
            if (
              requiredFeedClaims.get(attachment.claim) !== attempt ||
              attempt.claim !== attachment.claim
            )
              throw new RenderFault(
                "resume-feed",
                "A required Feed acquisition attempt changed during preparation",
              );

            attempt.recheck();
          });
        }

        const decodedSeed =
          feedDecodedSeeds.get(groupId) ??
          decodeRequiredFeedCheckpoint(decode(position.seed), position.projections);

        if (!feedDecodedSeeds.has(groupId)) feedDecodedSeeds.set(groupId, decodedSeed);

        if (!Object.is(attachment.checkpoint, decodedSeed))
          throw new RenderFault(
            "resume-feed",
            "A Feed attachment does not use the exact decoded Native checkpoint",
          );

        if (entry.primary && feed.view !== feed.baseGroup.baseView)
          throw new RenderFault("resume-feed", "The primary Feed row is not its actual base view");

        if (entry.projection === undefined) {
          if (feed.view !== feed.baseGroup.baseView)
            throw new RenderFault("resume-feed", "A base Feed row resolved to a projection");
        } else {
          const projection = feed.baseGroup.projections.find(
            (candidate) => candidate.view === feed.view && candidate.checkedUse === feed.checkedUse,
          );

          if (
            !projection ||
            !projection.backingProjection ||
            !attachment.projectionOrdinals.includes(entry.projection)
          )
            throw new RenderFault(
              "resume-feed",
              "A Feed row lost its selected actual Native projection",
            );
        }

        const currentGroup = feedGroups.get(groupId);

        if (currentGroup) {
          if (
            currentGroup.claim !== attachment.claim ||
            currentGroup.restoration !== attachment.restoration ||
            !Object.is(currentGroup.checkpoint, attachment.checkpoint) ||
            currentGroup.graph !== feed.facts.graph
          )
            throw new RenderFault(
              "resume-feed",
              "A positioned group has conflicting actual Feed attachments",
            );
        } else {
          feedGroups.set(groupId, {
            position,
            graph: feed.facts.graph,
            claim: attachment.claim,
            restoration: attachment.restoration,
            checkpoint: attachment.checkpoint,
          });
        }

        const previousClaimGroup = feedClaimGroups.get(attachment.claim);

        if (previousClaimGroup !== undefined && previousClaimGroup !== groupId)
          throw new RenderFault("resume-feed", "A Native Feed claim crossed positioned groups");

        feedClaimGroups.set(attachment.claim, groupId);

        if (!publishedFeedClaims.has(attachment.claim)) {
          publishedFeedClaims.add(attachment.claim);
          publications.push(() => publishRequiredFeedClaim(attachment.claim));
          activations.push(() => activateRequiredFeedClaim(attachment.claim));
        }

        const existingStoreClaim = sources.find((candidate) => candidate.slot === entry.storeSlot);

        if (existingStoreClaim && existingStoreClaim.claim !== attachment.claim)
          throw new RenderFault("resume-feed", "A StreamStore slot has conflicting actual claims");

        if (!existingStoreClaim) {
          sourceSlots.add(entry.storeSlot);
          sources.push({ slot: entry.storeSlot, claim: attachment.claim });
        }

        if (!positionedSlots.has(groupId)) {
          positionedSlots.add(groupId);
          positioned.push({ slot: groupId, claim: attachment.claim, seed: decodedSeed });
        }

        for (const mirror of entry.mirrors) {
          const mirrorSnapshot =
            feed.view === feed.baseGroup.baseView
              ? feed.baseGroup.mirrors
              : feed.baseGroup.projections.find(
                  (candidate) =>
                    candidate.view === feed.view && candidate.checkedUse === feed.checkedUse,
                )?.mirrors;
          const descriptor = mirrorSnapshot
            ? Object.getOwnPropertyDescriptor(mirrorSnapshot, mirror.field)
            : undefined;

          if (
            !descriptor ||
            !("value" in descriptor) ||
            descriptor.value === undefined ||
            !Signal.isState(descriptor.value)
          )
            throw new RenderFault(
              "resume-feed",
              "A Feed mirror row has no exact actual State target",
            );

          const target = descriptor.value;
          const previousTarget = feedMirrorTargets.get(mirror.slot);

          if (previousTarget !== undefined && previousTarget !== target)
            throw new RenderFault("resume-feed", "A Feed mirror slot crossed actual State targets");

          if (previousTarget === undefined) {
            feedMirrorTargets.set(mirror.slot, target);
            const existing = reactive.find((candidate) => candidate.slot === mirror.slot);

            if (existing && existing.target !== target)
              throw new RenderFault(
                "resume-feed",
                "A Feed mirror slot conflicts with another reactive target",
              );

            if (!existing)
              reactive.push({
                slot: mirror.slot,
                target,
                construction: captureReactiveConstruction(target),
              });
          }
        }

        rechecks.push(() => {
          const current = readActualFeedPreparation(creator, source.actual, source.use);

          if (
            !current ||
            current.receipt !== feed.receipt ||
            current.facts !== feed.facts ||
            current.checkedUse !== source.use ||
            current.view !== source.actual ||
            current.baseGroup.baseView !== feed.baseGroup.baseView ||
            current.baseGroup.backingSource !== feed.baseGroup.backingSource ||
            current.baseGroup.version !== feed.baseGroup.version ||
            current.attachment !== attachment ||
            current.attachment.claim !== attachment.claim ||
            current.attachment.restoration !== attachment.restoration ||
            !Object.is(current.attachment.checkpoint, decodedSeed)
          )
            throw new RenderFault(
              "resume-feed",
              "The actual Feed attachment changed during preparation",
            );

          current.recheck();
        });

        feedSourceUses.push({ row: entry, source, feed, attachment });
      }
    }

    const streamBindings: PageStreamBindings = [];
    const channelWrites: RequiredAdoptionOptions["mappedStateWrites"][number][] = [];
    const channelRoots: { owner: Owner; use: ResumeSourceUse; value: object }[] = [];
    const channelClaims = new Map<
      string,
      ReturnType<ActualChannelPreparation["preparePageAdoption"]>
    >();
    const selected = channelRows(sidecar);
    const selectedCandidate =
      expectedCandidate ?? candidateForNativeSourcePublication(sidecar, owner, owners);
    const entries =
      selectedCandidate && channelRowsByCandidate.get(selectedCandidate)?.get(sidecar);

    const checkAddresses = (rows: readonly ChannelAddress[]) => {
      if (rows.length !== (entries?.size ?? 0))
        throw new RenderFault("resume-source", "The checked Channel roster changed");

      for (const row of rows) {
        const saved = entries?.get(ordinaryResumeQueryArgumentKey(row.ownerId, row.useId))?.row;

        if (
          !saved ||
          row.graph !== saved.graph ||
          row.storeSlot !== saved.storeSlot ||
          row.key !== saved.key ||
          row.reference !== saved.reference ||
          row.memberName !== saved.memberName ||
          row.componentId !== saved.componentId ||
          !Object.is(row.opening, saved.opening)
        )
          throw new RenderFault("resume-source", "The original Channel address or opening changed");
      }
    };

    checkAddresses(selected);

    if (entries) rechecks.push(() => checkAddresses(channelRows(sidecar)));

    for (const row of selected) {
      const key = ordinaryResumeQueryArgumentKey(row.ownerId, row.useId);
      const entry = entries?.get(key);
      const source = entry?.source;
      const creator = owners.get(row.ownerId);

      if (
        !entry ||
        !entry.recheck ||
        !source ||
        !creator ||
        creator !== entry.owner ||
        entry.candidate !== selectedCandidate ||
        selectedCandidate.rootOwner !== owner ||
        selectedCandidate.owners !== owners ||
        resolveActualResumeSource(creator, row.useId, row.componentId, "channel") !== source
      )
        throw new RenderFault("resume-source", "The Channel has no actual prepared receiver");

      const recheck = entry.recheck;

      recheck();
      const channel = checkedChannelPreparation(source);

      if (
        row.graph >= transfer.image.graphs.length ||
        (graphs[row.graph] !== undefined && graphs[row.graph] !== channel.graph) ||
        (graphs.includes(channel.graph) && graphs.indexOf(channel.graph) !== row.graph) ||
        retainPageBinding(streamBindings, channel) !== row.reference ||
        channel.key !== row.key
      )
        throw new RenderFault("resume-source", "A Channel has a foreign Graph or binding");

      graphs[row.graph] = channel.graph;
      const prior = channelClaims.get(row.storeSlot);

      if (!prior && sourceSlots.has(row.storeSlot))
        throw new RenderFault("resume-source", "A scoped Store conflicts with another source");

      const prepared = channel.preparePageAdoption(prior?.claim);

      if (!prior) {
        discards.push(() => prepared.claim.discard());
        channelClaims.set(row.storeSlot, prepared);
        sourceSlots.add(row.storeSlot);
        sources.push({ slot: row.storeSlot, claim: prepared.claim });
      } else if (prior.claim !== prepared.claim || prior.receiver !== prepared.receiver)
        throw new RenderFault("resume-source", "A shared Channel changed its receiver");

      rechecks.push(recheck, prepared.recheck);
      channelRoots.push({ owner: creator, use: source.use, value: source.actual });
      const store = prepared.claim.store;

      if (ordinaryCandidate) {
        const read = { entry, store };
        const release = () => {
          if (pageChannelReads.get(prepared.target) === read)
            pageChannelReads.delete(prepared.target);
        };

        pageChannelReads.set(prepared.target, read);
        discards.push(release);
        creator.onRelease(release);
      }

      channelWrites.push({
        target: prepared.target,
        construction: prepared.construction,
        value: store,
      });
    }

    if (observationCohort) {
      const observationPublication = composePassiveQueryObservationPublication(observationCohort);

      rechecks.push(observationPublication.recheck);
      publications.unshift(observationPublication.publish);
      discards.push(observationPublication.discard);
    }

    for (let index = 0; index < transfer.image.graphs.length; index++)
      if (graphs[index] === undefined)
        throw new RenderFault(
          "resume-source",
          "A required graph has no actual Data source counterpart",
        );

    const codec: RequiredTransferCodec = {
      encodeValue: () => {
        throw new RenderFault("resume-source", "A receiver adoption cannot encode server values");
      },
      encodeFailure: () => {
        throw new RenderFault("resume-source", "A receiver adoption cannot encode server failures");
      },
      decodeValue: (value, witness) => {
        const decoded = decode(value);

        if (ordinaryCandidate && witness.store) incomingQueries.set(witness.store, decoded);

        if (capturedResultSlots.has(witness.slot)) {
          if (decoded === null || typeof decoded !== "object" || Array.isArray(decoded))
            throw new RenderFault("resume-source", "A Query result has no terminal state");

          const kind = readOwnResumeField(decoded, "kind").value;

          if (
            (kind !== "value" && kind !== "failed") ||
            !readOwnResumeField(decoded, kind === "value" ? "value" : "reason").present
          )
            throw new RenderFault("resume-source", "A Query result has no terminal payload");
        }

        return decoded;
      },
      decodeFailure: (value) => decode(value),
    };

    if (ordinaryCandidate) {
      const queryWitnesses = candidateQueryCapabilityWitnesses.get(ordinaryCandidate) ?? new Map();

      if (candidateQueryWitnessesUsed.size !== queryWitnesses.size)
        throw new RenderFault(
          "resume-source",
          "An ordinary Query capability is outside its captured Native image rows",
        );

      const feedWitnesses = candidateFeedCapabilityWitnesses.get(ordinaryCandidate) ?? new Map();

      if (candidateFeedWitnessesUsed.size !== feedWitnesses.size)
        throw new RenderFault(
          "resume-feed",
          "An ordinary Feed capability is outside its captured Native image rows",
        );
    }

    const guard = prepareCheckedResumeSourceGuard(owner, [
      ...channelRoots,
      ...transfer.reactive.map((entry) => {
        const creator = owners.get(entry.ownerId)!;
        const source = reactiveSourceBySlot.get(entry.slot);

        if (!source || resolveReactiveEntry(creator, entry) !== source)
          throw new RenderFault("metadata-source", "A reactive guard lost its actual slot target");

        return { owner: creator, use: source.use, value: source.actual };
      }),
      ...transfer.queries.map((entry) => {
        const creator = owners.get(entry.ownerId)!;
        const source = resolveActualResumeSource(creator, entry.useId, entry.componentId, "query");

        return { owner: creator, use: source.use, value: source.actual };
      }),
      ...feedSourceUses.map(({ row, source }) => {
        const creator = owners.get(row.ownerId)!;

        return { owner: creator, use: source.use, value: source.actual };
      }),
    ]);
    const discoveredCandidate = candidateForNativeSourcePublication(sidecar, owner, owners);

    if (
      expectedCandidate &&
      (expectedCandidate.rootOwner !== owner ||
        expectedCandidate.owners !== owners ||
        discoveredCandidate !== expectedCandidate)
    )
      throw new RenderFault(
        "resume-source",
        "Native adoption lost its exact ordinary source candidate",
      );

    const sourceCandidate = expectedCandidate ?? discoveredCandidate;

    if (
      expectedCandidateKind === "route" &&
      capturedPrimaryWatchViews.size !== 0 &&
      !sourceCandidate
    )
      throw new RenderFault("resume-source", "A primary raw Watch lost its route candidate");

    if (expectedCandidateKind && sourceCandidate && sourceCandidate.kind !== expectedCandidateKind)
      throw new RenderFault("resume-source", "Native adoption has another source candidate kind");

    const recheck = (): void => {
      owner.assertActive();
      assertQueryTransferShape(sidecar, expectedCandidateKind);
      if (sourceCandidate) recheckCandidateBridgeCells(sourceCandidate);

      for (let index = 0; index < rechecks.length; index++) rechecks[index]!();

      if (!guard())
        throw new RenderFault("resume-source", "The original checked source population changed");
    };

    recheck();

    const native = runCheckedSourcePlanPreparation(owner, () =>
      prepareRequiredTransferAdoption(transfer.image, {
        graphs,
        sources,
        positioned,
        streamBindings: streamBindings.map(({ binding, reference }) => ({ binding, reference })),
        reactive,
        codec,
        mappedStateWrites: [...mappedStateWrites, ...channelWrites],
      }),
    );
    const nativeSeal = native.seal;
    const nativeDiscard = native.discard;
    const retired = native.retired;

    return Object.freeze({
      retired,
      recheck,
      seal() {
        recheck();
        const publishSources = prepareCandidateSourcePublication(sourceCandidate);

        if (capturedPrimaryWatchViews.size !== 0) recheck();

        const commit = sealNativeSourceCommit(
          () => Reflect.apply(nativeSeal, native, []),
          publishSources,
        );

        if (!commit || !observationCohort || capturedPrimaryWatchViews.size === 0) return commit;

        const deliver = bindRawWatchNotificationDelivery(observationCohort, commit.notifications);

        return { publish: commit.publish, notifications: { deliver } };
      },
      publishLocal() {
        for (let index = 0; index < publications.length; index++) publications[index]!();

        const ready: (() => void)[] = [];

        for (const { view, store } of transferredQueries)
          if (incomingQueries.has(store))
            ready.push(...prepareTransferredQueryAwaiters(view, store, incomingQueries.get(store)));

        for (const settle of ready) settle();
      },
      activate() {
        const failures: unknown[] = [];

        for (let index = 0; index < activations.length; index++) {
          try {
            activations[index]!();
          } catch (reason) {
            failures.push(reason);
          }
        }

        if (failures.length === 1) throw failures[0];

        if (failures.length > 1)
          throw new AggregateError(failures, "Required source activation failed", {
            cause: failures[0],
          });
      },
      discard() {
        const failures: unknown[] = [];

        try {
          Reflect.apply(nativeDiscard, native, []);
        } catch (reason) {
          failures.push(reason);
        }

        for (let index = 0; index < discards.length; index++) {
          try {
            discards[index]!();
          } catch (reason) {
            failures.push(reason);
          }
        }

        if (failures.length === 1) throw failures[0];

        if (failures.length > 1)
          throw new AggregateError(failures, "Required source discard failed", {
            cause: failures[0],
          });
      },
    });
  } catch (reason) {
    for (let index = 0; index < discards.length; index++) {
      try {
        discards[index]!();
      } catch {
        // Preserve the preparation failure.
      }
    }

    throw reason;
  }
}

type RequiredRouteSourcePrior =
  | { readonly present: false }
  | { readonly present: true; readonly source: object; readonly slot: unknown };

type RequiredRouteSourceRegistration = {
  (readable: object): RequiredRouteSourcePrior;
  (readable: object, slot: unknown): void;
};
function sameActualFeedControllerGroupSnapshot(
  left: ActualFeedPreparation["baseGroup"],
  right: ActualFeedPreparation["baseGroup"],
): boolean {
  if (
    left.identity !== right.identity ||
    left.stageIdentity !== right.stageIdentity ||
    left.stageState !== right.stageState ||
    left.version !== right.version ||
    left.baseView !== right.baseView ||
    left.baseController !== right.baseController ||
    left.backingSource !== right.backingSource ||
    left.projections.length !== right.projections.length ||
    left.controllers.length !== right.controllers.length ||
    left.policies.length !== right.policies.length
  )
    return false;

  for (let index = 0; index < left.controllers.length; index++)
    if (
      left.controllers[index] !== right.controllers[index] ||
      left.policies[index] !== right.policies[index]
    )
      return false;

  for (let index = 0; index < left.projections.length; index++) {
    const a = left.projections[index]!;
    const b = right.projections[index]!;

    if (
      a.checkedUse !== b.checkedUse ||
      a.view !== b.view ||
      a.controller !== b.controller ||
      a.backingProjection !== b.backingProjection ||
      a.policy !== b.policy ||
      a.mirrors.sourceCell !== b.mirrors.sourceCell ||
      a.mirrors.projectedValue !== b.mirrors.projectedValue ||
      a.mirrors.failure !== b.mirrors.failure ||
      a.mirrors.projectionFailure !== b.mirrors.projectionFailure
    )
      return false;
  }

  return (
    left.mirrors.sourceCell === right.mirrors.sourceCell &&
    left.mirrors.projectedValue === right.mirrors.projectedValue &&
    left.mirrors.failure === right.mirrors.failure &&
    left.mirrors.projectionFailure === right.mirrors.projectionFailure
  );
}
function prepareRecordedRequiredTransfer(
  session: ServerSessionState,
  records: readonly PendingComponentRecord[],
  encode: (value: unknown) => ResumeValue,
  registerSource: RequiredRouteSourceRegistration,
  mode: "ordinary" | "route" | "complete-request" = "route",
  onPlan?: (plan: ReturnType<typeof prepareRequiredTransferCapture>) => void,
  sourceRootsByRecord?: ReadonlyMap<
    PendingComponentRecord,
    readonly { readonly use: ResumeSourceUse; readonly source: unknown }[]
  >,
  preparedFeedStages?: ReadonlyMap<
    object,
    {
      readonly source: ActualResumeSource;
      readonly feed: ActualFeedPreparation;
      readonly stage: ActualPositionedFeedStage;
      readonly stageFeed: ActualFeedPreparation;
    }
  >,
  preparedFeedStoreCheckpoints?: ReadonlyMap<object, PreparedOrdinaryFeedStoreCheckpoint>,
  componentSnapshots?: readonly ComponentResumeRecord[],
):
  | {
      readonly plan?: ReturnType<typeof prepareRequiredTransferCapture>;
      readonly transfer?: RequiredResumeCaptureImage;
      readonly guard: () => boolean;
    }
  | undefined {
  const ordinaryMetadata = mode === "ordinary";
  const context = sessionOwnerContext(session);
  const required: ActualResumeSource[] = [];
  const seen = new Set<object>();
  const seenFeeds = new Set<object>();

  type RequiredFeedRow = NonNullable<RequiredResumeCaptureImage["feeds"]>[number];
  type RequiredFeedPreparation = NonNullable<ReturnType<typeof readActualFeedPreparation>>;
  type RequiredFeedProjection = RequiredFeedPreparation["baseGroup"]["projections"][number];
  type RequiredFeedMirrorField = RequiredFeedRow["mirrors"][number]["field"];
  type RequiredFeedRoot = {
    source: ActualResumeSource;
    feed: RequiredFeedPreparation;
    readonly stage?: ActualPositionedFeedStage;
    readonly snapshot: RequiredFeedPreparation["baseGroup"];
    readonly groupIdentity: object;
    mirrors: { readonly field: RequiredFeedMirrorField; readonly value: Signal.State<unknown> }[];
    readonly preexistingAttachment: boolean;
    projection?: number;
  };
  type RequiredFeedBaseIdentity = {
    readonly owner: Owner;
    readonly use: object;
    readonly receipt: object;
    readonly view: object;
    readonly facts: object;
    readonly graph: Graph;
    readonly declaration: object;
    readonly member: object;
    readonly baseView: object;
    readonly baseController: object;
    readonly baseGroupIdentity: object;
  };
  type RequiredFeedControllerIdentity = {
    readonly checkedUse: object;
    readonly view: object;
    readonly controller: object;
    readonly backingProjection: object;
    readonly policy: object;
  };
  type RequiredFeedGroupCapsule = {
    readonly kind: "required-feed-group";
    readonly backingSource: object;
    readonly graph: Graph;
    readonly bases: readonly RequiredFeedBaseIdentity[];
    readonly selectedControllers: readonly RequiredFeedControllerIdentity[];
    readonly slots: { positionedSlot?: string; storeSlot?: string };
  };
  type RequiredFeedAliasMarker = {
    readonly kind: "required-feed-alias";
    readonly role: string;
    readonly group: RequiredFeedGroupCapsule;
    readonly owner: Owner;
    readonly use: object;
    readonly receipt: object;
    readonly view: object;
    readonly facts: object;
    readonly graph: Graph;
    readonly declaration: object;
    readonly member: object;
    readonly baseView: object;
    readonly baseController: object;
    readonly baseGroupIdentity: object;
    readonly backingSource: object;
  };
  type RequiredFeedGroup = {
    source: object;
    graph: Graph;
    roots: RequiredFeedRoot[];
    aliasRoots: Map<object, RequiredFeedRoot>;
    baseGroups: Map<object, RequiredFeedPreparation["baseGroup"]>;
    projections: RequiredFeedProjection[];
    projectionOrdinals: Map<object, number>;
    aliasMarkers: Map<
      object,
      {
        readonly root: RequiredFeedRoot;
        readonly role: string;
        readonly marker: RequiredFeedAliasMarker;
      }
    >;
    primary?: RequiredFeedRoot;
    capsule?: RequiredFeedGroupCapsule;
    checkpoint?: ReturnType<typeof capturePositionedStore>;
    prior?: boolean;
    priorCapsule?: RequiredFeedGroupCapsule;
    storeSlot?: string;
    positionedSlot?: string;
  };
  const feedRoots: RequiredFeedRoot[] = [];
  const feedGroupsByStore = new Map<object, RequiredFeedGroup>();
  const feedGroupsByAlias = new Map<object, RequiredFeedGroup>();
  const feedMirrors = new Map<
    object,
    { readonly root: RequiredFeedRoot; readonly field: RequiredFeedMirrorField }[]
  >();
  const queries = new Map<
    object,
    { source: ActualResumeSource; query: ActualQueryPreparationSnapshot }
  >();
  const graphs: Graph[] = [];

  const retainQuery = (source: ActualResumeSource, query: ActualQueryPreparationSnapshot): void => {
    if (query.phaseState === "validating")
      throw new RenderFault(
        "resume-source",
        "A required query is still validating its actual input",
      );

    if (query.phaseState === "failed" && query.hasSuccessfulInput) throw query.failure;

    query.recheckSourceAliases();

    if (!graphs.includes(query.graph)) graphs.push(query.graph);
    queries.set(query.view, { source, query });
  };

  for (const record of records) {
    const actualOwner = [...session.records].find(([, pending]) => pending === record)?.[0];

    if (
      !actualOwner ||
      actualOwner.identity !== record.owner ||
      actualOwner.context !== session.owner.context
    )
      throw new RenderFault("resume-source", "The actual required component Owner is absent");

    const performedMetadataRoots = (ownerPerformedResumeSources.get(actualOwner) ?? [])
      .filter((source) => performedMetadataResumeCalls.has(source.actual))
      .map((source) => {
        const performed = readPerformedMetadataResumeCall(actualOwner, source.actual);

        return { use: performed.source.use, source: performed.source.actual };
      });

    const lexicalSourceRoots = [...(sourceBackedRecords.get(record)?.values() ?? [])].map(
      ({ source }) => ({ use: source.use, source: source.actual }),
    );
    const lexicalFeedRoots = ordinaryMetadata
      ? [...(sourceBackedFeedRecords.get(record)?.values() ?? [])].map((source) => ({
          use: source.use,
          source: source.actual,
        }))
      : [];
    const rootsForRecord = [
      ...(sourceRootsByRecord
        ? (sourceRootsByRecord.get(record) ?? [])
        : ordinaryMetadata
          ? []
          : (routeRootsByRecord.get(record) ?? record.sourceRoots?.() ?? [])),
      ...performedMetadataRoots,
      ...lexicalSourceRoots,
      ...lexicalFeedRoots,
      ...[...(channelSourcesByRecord.get(record)?.values() ?? [])].map((source) => ({
        use: source.use,
        source: source.actual,
      })),
    ];
    const actualFeedDependencies = new Map<
      object,
      { readonly use: ResumeSourceUse; readonly source: object }
    >();

    if (sourceRootsByRecord !== undefined) {
      for (const root of rootsForRecord) {
        const source = readActualResumeSource(context, root.source);

        if (
          !source ||
          source.use !== root.use ||
          source.owner.identity !== record.owner ||
          source.use.kind !== "feed"
        )
          continue;

        const feed = readActualFeedPreparation(source.owner, source.actual, source.use);

        if (
          !feed ||
          feed.receipt !== source.feed?.receipt ||
          feed.view !== source.actual ||
          feed.checkedUse !== source.use
        )
          throw new RenderFault(
            "resume-source",
            "A projected Feed dependency lost its actual Data receipt",
          );

        const baseSource =
          feed.view === feed.baseGroup.baseView
            ? source
            : readPerformedFeedProjectionCall(source.owner, source.actual, true, true).baseSource;

        if (baseSource.owner !== source.owner || baseSource.actual !== feed.baseGroup.baseView)
          throw new RenderFault(
            "resume-source",
            "A projected Feed dependency has no exact base source",
          );

        actualFeedDependencies.set(baseSource.actual, {
          use: baseSource.use,
          source: baseSource.actual,
        });
        const baseFeed = readActualFeedPreparation(source.owner, baseSource.actual, baseSource.use);

        if (!baseFeed || baseFeed.baseGroup.identity !== feed.baseGroup.identity)
          throw new RenderFault(
            "resume-source",
            "A projected Feed dependency crossed its actual group",
          );

        for (const projection of baseFeed.baseGroup.projections) {
          if (projection.checkedUse === undefined) continue;
          const projectedSource = resumeSources.get(projection.view);

          if (
            !projectedSource ||
            projectedSource.owner !== source.owner ||
            projectedSource.use !== projection.checkedUse ||
            projectedSource.actual !== projection.view
          )
            throw new RenderFault(
              "resume-source",
              "A Feed group has an unretained checked projection source",
            );

          readPerformedFeedProjectionCall(source.owner, projectedSource.actual, true, true);
          actualFeedDependencies.set(projectedSource.actual, {
            use: projectedSource.use,
            source: projectedSource.actual,
          });
        }
      }
    }

    const expandedRoots = [...actualFeedDependencies.values(), ...rootsForRecord];

    for (const root of expandedRoots) {
      const source = readActualResumeSource(context, root.source);

      if (
        !source ||
        source.owner.identity !== record.owner ||
        source.use !== root.use ||
        source.use.component !== record.componentId
      )
        throw new RenderFault(
          "resume-source",
          "A required root has no actual checked component construction",
        );

      if (!seen.has(source.actual)) {
        seen.add(source.actual);
        required.push(source);
      }

      if (source.use.kind === "feed") {
        const feed = readActualFeedPreparation(source.owner, source.actual, source.use);

        if (
          !source.feed ||
          !feed ||
          feed.receipt !== source.feed.receipt ||
          feed.checkedUse !== source.use ||
          feed.view !== source.actual ||
          feed.facts.owner !== source.owner ||
          feed.facts.declaration.kind !== "positioned-stream"
        )
          throw new RenderFault(
            "resume-source",
            "A required positioned Feed lost its actual Data receipt",
          );

        feed.recheck();
        const staged = preparedFeedStages?.get(source.actual);

        if (
          preparedFeedStages &&
          (!staged ||
            staged.source !== source ||
            staged.feed.receipt !== feed.receipt ||
            !sameActualFeedControllerGroupSnapshot(staged.stage.snapshot, feed.baseGroup))
        )
          throw new RenderFault(
            "resume-source",
            "A required Feed has no current preprojected stage",
          );

        const stage = staged?.stage;

        stage?.recheck();
        const snapshot = stage?.snapshot ?? feed.baseGroup;

        const backingSource = stage?.source ?? snapshot.backingSource;

        if (
          !backingSource ||
          (typeof backingSource !== "object" && typeof backingSource !== "function")
        )
          throw new RenderFault(
            "resume-source",
            "A required positioned Feed has no actual Native store",
          );

        const preparedStore = preparedFeedStoreCheckpoints?.get(backingSource as object);

        if (
          preparedFeedStoreCheckpoints &&
          (!preparedStore ||
            !preparedStore.aliases.includes(backingSource as object) ||
            !stage ||
            !isPositionedStoreCheckpointCurrent(stage.checkpoint) ||
            !isPositionedStoreCheckpointCurrent(preparedStore.checkpoint) ||
            stage.checkpoint.sourceIdentity !== preparedStore.checkpoint.sourceIdentity ||
            stage.checkpoint.sessionIdentity !== preparedStore.checkpoint.sessionIdentity)
        )
          throw new RenderFault(
            "resume-source",
            "A Feed wrapper lost its authenticated prepared Store union",
          );

        const groupSource = preparedStore?.source ?? (backingSource as object);
        const group = feedGroupsByStore.get(groupSource) ?? {
          source: groupSource,
          graph: feed.facts.graph,
          roots: [],
          aliasRoots: new Map<object, RequiredFeedRoot>(),
          baseGroups: new Map<object, RequiredFeedPreparation["baseGroup"]>(),
          projections: [],
          projectionOrdinals: new Map<object, number>(),
          aliasMarkers: new Map<
            object,
            {
              readonly root: RequiredFeedRoot;
              readonly role: string;
              readonly marker: RequiredFeedAliasMarker;
            }
          >(),
          prior: false,
        };

        if (group.graph !== feed.facts.graph)
          throw new RenderFault(
            "resume-source",
            "A positioned Feed Native store crossed actual graphs",
          );

        const actualProjection =
          feed.view === snapshot.baseView
            ? undefined
            : snapshot.projections.find(
                (entry) => entry.view === feed.view && entry.checkedUse === feed.checkedUse,
              );

        if (feed.view !== snapshot.baseView && !actualProjection)
          throw new RenderFault(
            "resume-source",
            "A projected Feed has no matching actual controller",
          );

        const mirrorSnapshot = actualProjection ? actualProjection.mirrors : snapshot.mirrors;
        const mirrors: RequiredFeedRoot["mirrors"] = [];

        for (const field of [
          "sourceCell",
          "projectedValue",
          "failure",
          "projectionFailure",
        ] as const) {
          const descriptor = Object.getOwnPropertyDescriptor(mirrorSnapshot, field);

          if (!descriptor || !("value" in descriptor))
            throw new RenderFault("resume-source", "A Feed mirror is not an own Data value");

          if (descriptor.value === undefined) continue;

          if (!Signal.isState(descriptor.value))
            throw new RenderFault("resume-source", "A Feed mirror is not an actual reactive State");

          const mirror = descriptor.value;

          mirrors.push({ field, value: mirror });
        }

        if (!seenFeeds.has(source.actual)) {
          const identityDescriptor = Object.getOwnPropertyDescriptor(snapshot, "identity");

          if (
            !identityDescriptor ||
            !("value" in identityDescriptor) ||
            (typeof identityDescriptor.value !== "object" &&
              typeof identityDescriptor.value !== "function") ||
            identityDescriptor.value === null
          )
            throw new RenderFault(
              "resume-source",
              "A Feed has no stable actual controller-group identity",
            );

          const groupIdentity = identityDescriptor.value as object;
          const rootEntry: RequiredFeedRoot = {
            source,
            feed,
            stage,
            snapshot,
            groupIdentity,
            mirrors,
            preexistingAttachment: feed.attachment !== undefined,
          };
          const previousBaseGroup = group.baseGroups.get(groupIdentity);

          if (
            previousBaseGroup &&
            !sameActualFeedControllerGroupSnapshot(previousBaseGroup, snapshot)
          )
            throw new RenderFault(
              "resume-source",
              "A positioned Feed group changed during capture selection",
            );

          group.roots.push(rootEntry);
          group.baseGroups.set(groupIdentity, snapshot);
          feedGroupsByStore.set(groupSource, group);
          const priorAlias = feedGroupsByAlias.get(backingSource as object);

          if (priorAlias && priorAlias !== group)
            throw new RenderFault(
              "resume-source",
              "A Feed wrapper belongs to different required groups",
            );

          feedGroupsByAlias.set(backingSource as object, group);
          seenFeeds.add(source.actual);
          feedRoots.push(rootEntry);

          for (const mirror of mirrors) {
            const owners = feedMirrors.get(mirror.value) ?? [];

            owners.push({ root: rootEntry, field: mirror.field });
            feedMirrors.set(mirror.value, owners);
          }
        }
      }

      if (source.query) {
        const query = readActualQueryPreparation(source.owner, source.actual);

        if (!query)
          throw new RenderFault("resume-source", "A required Data source lost its actual receipt");

        retainQuery(source, query);
      }
    }
  }

  const roots: Parameters<typeof prepareRequiredTransferCapture>[0]["roots"][number][] = [];

  const streamBindings: PageStreamBindings = [];
  const idle = new Map<object, Set<string>>();
  const selectedChannels = new Map<string, ActualResumeSource[]>();
  const rootStores = new Set<object>();

  for (const source of required) {
    if (source.use.kind !== "channel") continue;

    const channel = checkedChannelPreparation(source);
    const session = channel.session();
    const reference = retainPageBinding(streamBindings, channel);

    if (!graphs.includes(channel.graph)) graphs.push(channel.graph);

    const id = channelAddressId(graphs.indexOf(channel.graph), reference, channel.key);
    const sources = selectedChannels.get(id) ?? [];

    sources.push(source);
    selectedChannels.set(id, sources);

    if (!session) {
      const keys = idle.get(channel.binding) ?? new Set<string>();

      keys.add(channel.key);
      idle.set(channel.binding, keys);
    } else if (!rootStores.has(session.store)) {
      rootStores.add(session.store);
      roots.push({
        source: session.store.value,
        construction: captureReactiveConstruction(session.store.value),
      });
    }
  }

  const selectedBindings = streamBindings.map(({ binding, reference }) => ({
    binding,
    reference,
    keys: [...(idle.get(binding) ?? [])],
  }));

  for (const source of required)
    if (source.reactive)
      roots.push({ source: source.reactive.source, construction: source.reactive.construction });

  for (const group of feedGroupsByStore.values()) {
    const selectedUses = new Set(group.roots.map((entry) => entry.feed.checkedUse));

    for (const baseGroup of group.baseGroups.values())
      for (const projection of baseGroup.projections) {
        if (!selectedUses.has(projection.checkedUse)) continue;

        const handle = projection.backingProjection;

        if (!handle || (typeof handle !== "object" && typeof handle !== "function"))
          throw new RenderFault(
            "resume-source",
            "A required Feed projection has no actual Native handle",
          );

        const previous = group.projectionOrdinals.get(projection.checkedUse);

        if (previous !== undefined) {
          if (group.projections[previous]?.backingProjection !== handle)
            throw new RenderFault(
              "resume-source",
              "A checked Feed projection changed Native identity",
            );

          continue;
        }

        if (group.projections.some((entry) => entry.backingProjection === handle))
          throw new RenderFault(
            "resume-source",
            "Two checked Feed uses share one Native projection handle",
          );

        group.projectionOrdinals.set(projection.checkedUse, group.projections.length);
        group.projections.push(projection);
      }

    if (preparedFeedStoreCheckpoints) {
      const preparedCheckpoint = preparedFeedStoreCheckpoints.get(group.source);

      if (
        !preparedCheckpoint ||
        preparedCheckpoint.source !== group.source ||
        preparedCheckpoint.projectionHandles.length !== group.projections.length
      )
        throw new RenderFault(
          "resume-source",
          "The premetadata Feed union lost its actual controller subset",
        );

      const projectionsByHandle = new Map<object, RequiredFeedProjection>();

      for (const projection of group.projections)
        projectionsByHandle.set(projection.backingProjection as object, projection);

      const orderedProjections: RequiredFeedProjection[] = [];

      for (const handle of preparedCheckpoint.projectionHandles) {
        const projection = projectionsByHandle.get(handle);

        if (!projection)
          throw new RenderFault(
            "resume-source",
            "The premetadata Feed union has an unknown projection handle",
          );

        orderedProjections.push(projection);
      }

      if (orderedProjections.length !== projectionsByHandle.size)
        throw new RenderFault(
          "resume-source",
          "The premetadata Feed union changed its projection population",
        );

      group.projections.splice(0, group.projections.length, ...orderedProjections);
      group.projectionOrdinals.clear();

      for (let index = 0; index < orderedProjections.length; index++) {
        const use = orderedProjections[index]!.checkedUse;

        if (group.projectionOrdinals.has(use))
          throw new RenderFault(
            "resume-source",
            "The premetadata Feed union repeats one checked projection use",
          );

        group.projectionOrdinals.set(use, index);
      }
    }

    for (const entry of group.roots) {
      entry.feed.recheck();
      entry.stage?.recheck();

      if (entry.feed.view !== entry.snapshot.baseView) {
        const ordinal = group.projectionOrdinals.get(entry.feed.checkedUse);

        if (ordinal === undefined)
          throw new RenderFault(
            "resume-source",
            "A required Feed projection is outside the closed checked subset",
          );

        entry.projection = ordinal;
      }

      if (
        entry.feed.view === entry.snapshot.baseView &&
        entry.snapshot.backingSource === group.source &&
        group.primary === undefined
      )
        group.primary = entry;
    }
  }

  const orderedSubset = <T>(
    current: readonly T[],
    previous: readonly T[],
    same: (left: T, right: T) => boolean,
  ): boolean => {
    let index = 0;

    for (const item of current) {
      while (index < previous.length && !same(item, previous[index]!)) index++;
      if (index >= previous.length) return false;
      index++;
    }

    return true;
  };
  const sameBaseIdentity = (
    left: RequiredFeedBaseIdentity,
    right: RequiredFeedBaseIdentity,
  ): boolean =>
    left.owner === right.owner &&
    left.use === right.use &&
    left.receipt === right.receipt &&
    left.view === right.view &&
    left.facts === right.facts &&
    left.graph === right.graph &&
    left.declaration === right.declaration &&
    left.member === right.member &&
    left.baseView === right.baseView &&
    left.baseController === right.baseController &&
    left.baseGroupIdentity === right.baseGroupIdentity;
  const sameControllerIdentity = (
    left: RequiredFeedControllerIdentity,
    right: RequiredFeedControllerIdentity,
  ): boolean =>
    left.checkedUse === right.checkedUse &&
    left.view === right.view &&
    left.controller === right.controller &&
    left.backingProjection === right.backingProjection &&
    left.policy === right.policy;
  const containsPriorGroup = (
    current: RequiredFeedGroupCapsule,
    previous: RequiredFeedGroupCapsule,
  ): boolean =>
    previous.kind === "required-feed-group" &&
    current.backingSource === previous.backingSource &&
    current.graph === previous.graph &&
    orderedSubset(current.bases, previous.bases, sameBaseIdentity) &&
    orderedSubset(
      current.selectedControllers,
      previous.selectedControllers,
      sameControllerIdentity,
    ) &&
    typeof previous.slots.storeSlot === "string" &&
    previous.slots.storeSlot.length > 0 &&
    typeof previous.slots.positionedSlot === "string" &&
    previous.slots.positionedSlot.length > 0;
  const priorMarkerFrom = (value: unknown): RequiredFeedAliasMarker | undefined => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
    const kind = Object.getOwnPropertyDescriptor(value, "kind");
    const role = Object.getOwnPropertyDescriptor(value, "role");
    const group = Object.getOwnPropertyDescriptor(value, "group");

    return kind &&
      "value" in kind &&
      kind.value === "required-feed-alias" &&
      role &&
      "value" in role &&
      typeof role.value === "string" &&
      group &&
      "value" in group &&
      typeof group.value === "object" &&
      group.value !== null
      ? (value as RequiredFeedAliasMarker)
      : undefined;
  };
  const samePriorAlias = (
    current: RequiredFeedAliasMarker,
    previous: RequiredFeedAliasMarker,
  ): boolean =>
    previous.role === current.role &&
    previous.owner === current.owner &&
    previous.use === current.use &&
    previous.receipt === current.receipt &&
    previous.view === current.view &&
    previous.facts === current.facts &&
    previous.graph === current.graph &&
    previous.declaration === current.declaration &&
    previous.member === current.member &&
    previous.baseView === current.baseView &&
    previous.baseController === current.baseController &&
    previous.baseGroupIdentity === current.baseGroupIdentity &&
    previous.backingSource === current.backingSource &&
    containsPriorGroup(current.group, previous.group);
  const samePriorStore = (
    previous: RequiredFeedAliasMarker | undefined,
    capsule: RequiredFeedGroupCapsule,
  ): previous is RequiredFeedAliasMarker => {
    if (
      !previous ||
      previous.role !== "store" ||
      previous.backingSource !== capsule.backingSource ||
      !containsPriorGroup(capsule, previous.group)
    )
      return false;

    return previous.group.bases.some(
      (base) =>
        base.owner === previous.owner &&
        base.use === previous.use &&
        base.receipt === previous.receipt &&
        base.view === previous.view &&
        base.facts === previous.facts &&
        base.baseView === previous.baseView &&
        base.baseController === previous.baseController &&
        base.baseGroupIdentity === previous.baseGroupIdentity,
    );
  };
  const stagedFeedMirrors = new Set<object>();

  for (const group of feedGroupsByStore.values()) {
    const slots: RequiredFeedGroupCapsule["slots"] = {};
    const capsuleRoots = [...group.roots, ...group.aliasRoots.values()];
    const bases = Object.freeze(
      capsuleRoots.map((root): RequiredFeedBaseIdentity =>
        Object.freeze({
          owner: root.source.owner,
          use: root.source.use,
          receipt: root.feed.receipt,
          view: root.feed.view,
          facts: root.feed.facts,
          graph: root.feed.facts.graph,
          declaration: root.feed.facts.declaration,
          member: root.feed.facts.member,
          baseView: root.snapshot.baseView,
          baseController: root.snapshot.baseController,
          baseGroupIdentity: root.groupIdentity,
        }),
      ),
    );
    const selectedControllers = Object.freeze(
      group.projections.map((projection): RequiredFeedControllerIdentity => {
        const backingProjection = projection.backingProjection;

        if (
          !backingProjection ||
          (typeof backingProjection !== "object" && typeof backingProjection !== "function")
        )
          throw new RenderFault(
            "resume-source",
            "A selected Feed controller has no actual Native projection",
          );

        return Object.freeze({
          checkedUse: projection.checkedUse,
          view: projection.view,
          controller: projection.controller,
          backingProjection: backingProjection as object,
          policy: projection.policy,
        });
      }),
    );
    const capsule: RequiredFeedGroupCapsule = Object.freeze({
      kind: "required-feed-group",
      backingSource: group.source,
      graph: group.graph,
      bases,
      selectedControllers,
      slots,
    });

    group.capsule = capsule;

    const addAliasMarker = (value: unknown, fallback: RequiredFeedRoot, role: string): void => {
      if ((typeof value !== "object" && typeof value !== "function") || value === null) return;

      const alias = value as object;
      const existing = group.aliasMarkers.get(alias);

      if (existing) {
        if (existing.role !== role)
          throw new RenderFault(
            "resume-source",
            "An actual Feed alias has two different own-data roles",
          );

        return;
      }

      const actual = role === "store" ? undefined : resumeSources.get(alias);
      let root = actual
        ? (group.roots.find((candidate) => candidate.source === actual) ??
          group.aliasRoots.get(actual))
        : undefined;

      if (actual && !root) {
        const feed = actual.feed
          ? readActualFeedPreparation(actual.owner, actual.actual, actual.use)
          : undefined;
        const staged = feed ? preparedFeedStages?.get(actual.actual) : undefined;
        const stage = staged?.stage;
        const snapshot = stage?.snapshot ?? feed?.baseGroup;
        const identity = snapshot
          ? Object.getOwnPropertyDescriptor(snapshot, "identity")
          : undefined;

        if (
          !feed ||
          (preparedFeedStages && !staged) ||
          (preparedFeedStages && (!staged || staged.source !== actual)) ||
          feed.receipt !== actual.feed?.receipt ||
          feed.view !== actual.actual ||
          !snapshot ||
          !snapshot.backingSource ||
          feedGroupsByAlias.get(snapshot.backingSource) !== group ||
          feed.facts.graph !== group.graph ||
          !identity ||
          !("value" in identity) ||
          (typeof identity.value !== "object" && typeof identity.value !== "function") ||
          identity.value === null
        )
          throw new RenderFault(
            "resume-source",
            "A Feed alias is outside the exact actual group identity",
          );

        feed.recheck();
        root = {
          source: actual,
          feed,
          stage,
          snapshot,
          groupIdentity: identity.value as object,
          mirrors: [],
          preexistingAttachment: feed.attachment !== undefined,
        };
        group.aliasRoots.set(actual, root);
      }

      const selected = root ?? fallback;

      const marker: RequiredFeedAliasMarker = Object.freeze({
        kind: "required-feed-alias",
        role,
        group: capsule,
        owner: selected.source.owner,
        use: selected.source.use,
        receipt: selected.feed.receipt,
        view: selected.feed.view,
        facts: selected.feed.facts,
        graph: selected.feed.facts.graph,
        declaration: selected.feed.facts.declaration,
        member: selected.feed.facts.member,
        baseView: selected.feed.baseGroup.baseView,
        baseController: selected.feed.baseGroup.baseController,
        baseGroupIdentity: selected.groupIdentity,
        backingSource: group.source,
      });

      group.aliasMarkers.set(alias, { root: selected, role, marker });
    };

    for (const root of group.roots) {
      addAliasMarker(root.feed.view, root, "view");

      for (const field of ["value", "pending", "error", "status", "project"] as const) {
        const descriptor = Object.getOwnPropertyDescriptor(root.feed.view, field);

        if (descriptor && "value" in descriptor)
          addAliasMarker(descriptor.value, root, "accessor:" + field);
      }

      for (const mirror of root.mirrors)
        addAliasMarker(mirror.value, root, "mirror:" + mirror.field);
    }

    if (group.primary) addAliasMarker(group.source, group.primary, "store");

    let priorGroup: RequiredFeedGroupCapsule | undefined;
    let priorExact = group.aliasMarkers.size > 0;

    for (const [alias, entry] of group.aliasMarkers) {
      if (alias === group.source) continue;
      const prior = registerSource(alias);

      if (!prior.present || prior.source !== alias) {
        priorExact = false;
        continue;
      }

      const previous = priorMarkerFrom(prior.slot);

      if (!previous || prior.slot !== previous || !samePriorAlias(entry.marker, previous)) {
        priorExact = false;
        continue;
      }

      if (priorGroup && priorGroup !== previous.group) priorExact = false;
      priorGroup ??= previous.group;
    }

    const previousStore = registerSource(group.source);
    const previousStoreMarker = previousStore.present
      ? priorMarkerFrom(previousStore.slot)
      : undefined;

    if (
      !previousStore.present ||
      previousStore.source !== group.source ||
      previousStore.slot !== previousStoreMarker ||
      !samePriorStore(previousStoreMarker, capsule)
    )
      priorExact = false;

    if (previousStoreMarker && priorGroup && priorGroup !== previousStoreMarker.group)
      priorExact = false;

    priorGroup ??= previousStoreMarker?.group;

    const previousStoreSource = resumeSources.get(group.source);

    if (
      previousStoreSource &&
      (!previousStoreSource.feed ||
        previousStoreSource.feed.baseGroup.backingSource !== group.source ||
        previousStoreSource.feed.facts.graph !== group.graph)
    )
      throw new RenderFault(
        "resume-source",
        "A Feed backing Store alias has a different actual group",
      );

    if (priorExact && priorGroup) {
      if (!previousStoreSource)
        throw new RenderFault(
          "resume-source",
          "A prior Feed Store registration has no actual source receipt",
        );

      group.prior = true;
      group.priorCapsule = priorGroup;
      group.capsule = priorGroup;
      group.storeSlot = priorGroup.slots.storeSlot;
      group.positionedSlot = priorGroup.slots.positionedSlot;
      continue;
    }

    if ([...group.roots, ...group.aliasRoots.values()].some((root) => root.preexistingAttachment))
      throw new RenderFault(
        "resume-source",
        "An attached Feed group has no exact prior published source registration",
      );

    if (group.aliasRoots.size > 0)
      throw new RenderFault(
        "resume-source",
        "A new Feed group has a reachable alias outside its required source roots",
      );

    if (!group.primary)
      throw new RenderFault(
        "resume-source",
        "A new positioned Feed group has no actual primary base use",
      );

    group.prior = false;
    if (!graphs.includes(group.graph)) graphs.push(group.graph);
    resumeSources.set(group.source, group.primary.source);

    for (const [alias, entry] of group.aliasMarkers) registerSource(alias, entry.marker);

    for (const root of group.roots)
      for (const mirror of root.mirrors)
        if (!stagedFeedMirrors.has(mirror.value)) {
          stagedFeedMirrors.add(mirror.value);
          roots.push({
            source: mirror.value,
            construction: captureReactiveConstruction(mirror.value),
          });
        }
  }

  const pending = roots.map((root) => root.source);
  const traversed = new Set<object>();

  while (pending.length) {
    const readable = pending.pop()!;

    if (traversed.has(readable)) continue;

    traversed.add(readable);

    const graph = readActualQueryGraphForSource(context, readable);

    if (graph && !graphs.includes(graph)) graphs.push(graph);

    const query = readActualQueryPreparationForSource(context, readable);
    const source = query ? resumeSources.get(query.view) : undefined;

    if (query && source) retainQuery(source, query);
    if (Signal.isComputed(readable)) pending.push(...Signal.subtle.introspectSources(readable));
  }

  type QueryResult = NonNullable<ActualQueryPreparationSnapshot["result"]>;
  const selectedQueryResults = new Map<
    object,
    { result: QueryResult; selected: boolean; captured: boolean }
  >();
  const resultPolicies = new Map<
    object,
    { result: QueryResult; policy: ReturnType<typeof prepareRequiredTransferCapture> }
  >();
  const rawWatchSnapshots = new Map<
    object,
    NonNullable<ReturnType<typeof readRawQueryWatchParticipations>>
  >();

  for (const { source, query } of queries.values()) {
    if (
      query.sourceRole !== "raw" ||
      (query.callFacts !== undefined && query.callFacts.sourceRole !== "raw")
    )
      throw new RenderFault("resume-source", "A Query lost its issued raw source role");

    query.primaryWatch?.recheck();
    const snapshot = readRawQueryWatchParticipations(source.owner, query.view, source.use);

    if (query.primaryWatch && !snapshot)
      throw new RenderFault("resume-source", "The watched Query lost its transfer check");

    if (snapshot) {
      if (snapshot.participations.length > 0 && !query.primaryWatch)
        throw new RenderFault("resume-source", "A raw Watch membership lost its primary Query");

      rawWatchSnapshots.set(query.view, snapshot);
    }

    if (query.phase && query.phaseConstruction)
      roots.push({ source: query.phase, construction: query.phaseConstruction });

    if (query.store) {
      const value = nativeQueryFacet(query.store, "value");
      const status = nativeQueryFacet(query.store, "status");

      roots.push({ source: value, construction: captureReactiveConstruction(value) });
      roots.push({ source: status, construction: captureReactiveConstruction(status) });
    }
  }

  const recheckRawWatchSnapshots = (): void => {
    for (const snapshot of rawWatchSnapshots.values()) snapshot.recheck();
  };
  const codec: RequiredTransferCodec = {
    encodeValue: (value, witness) => {
      if (!isQueryResultSource(witness.readable)) return encode(value);
      const admission = resultPolicies.get(witness.readable);

      if (!admission || !admission.result.assertCaptured(value))
        throw new RenderFault("resume-source", "A Query result is no longer transferable");

      if (typeof value !== "object" || value === null || Array.isArray(value))
        throw new RenderFault("resume-source", "A Query result has no terminal state");

      const kind = readOwnResumeField(value, "kind").value;
      let payload = value;

      if (kind === "failed") {
        const reason = readOwnResumeField(value, "reason");

        if (!reason.present)
          throw new RenderFault("resume-source", "A failed Query result lost its reason");

        payload = { kind, reason: projectServerError(reason.value) };
      } else if (kind !== "value" || !readOwnResumeField(value, "value").present)
        throw new RenderFault("resume-source", "A Query result is not terminal");

      // Error projection can reenter the application. Check the original Store
      // again here. The complete response still has its own final seal.
      if (!admission.policy.seal())
        throw new RenderFault("resume-source", "The Query transfer policy changed");

      return encode(payload);
    },
    encodeFailure: (cause, witness) => {
      if (isQueryResultSource(witness.readable))
        throw new RenderFault("resume-source", "A Query result has no terminal state");

      return encode(projectServerError(cause));
    },
    decodeValue: () => {
      throw new RenderFault("resume-source", "A server capture cannot decode receiver values");
    },
    decodeFailure: () => {
      throw new RenderFault("resume-source", "A server capture cannot decode receiver failures");
    },
  };
  const positioned: ReturnType<typeof capturePositionedStore>[] = [];

  if (
    preparedFeedStoreCheckpoints &&
    new Set(preparedFeedStoreCheckpoints.values()).size !==
      [...feedGroupsByStore.values()].filter((group) => !group.prior).length
  )
    throw new RenderFault(
      "resume-source",
      "The prepared Feed Store union has a different group population",
    );

  for (const group of feedGroupsByStore.values()) {
    if (group.prior) continue;

    if (!group.capsule || !group.primary)
      throw new RenderFault("resume-source", "A new Feed group has no checked identity capsule");

    const projectionHandles = group.projections.map((entry) => entry.backingProjection as object);
    const preparedCheckpoint = preparedFeedStoreCheckpoints?.get(group.source);

    if (
      preparedFeedStoreCheckpoints &&
      (!preparedCheckpoint ||
        preparedCheckpoint.source !== group.source ||
        preparedCheckpoint.projectionHandles.length !== projectionHandles.length ||
        projectionHandles.some(
          (handle, index) => preparedCheckpoint.projectionHandles[index] !== handle,
        ))
    )
      throw new RenderFault(
        "resume-source",
        "The premetadata Feed union changed its actual projection order",
      );

    const checkpoint =
      preparedCheckpoint?.checkpoint ??
      capturePositionedStore(
        group.source as Parameters<typeof capturePositionedStore>[0],
        projectionHandles as Parameters<typeof capturePositionedStore>[1],
      );

    if (!checkpoint.resumable || !isPositionedStoreCheckpointCurrent(checkpoint))
      throw new RenderFault(
        "resume-source",
        "A required Feed has no current resumable Native checkpoint",
      );

    group.checkpoint = checkpoint;
    positioned.push(checkpoint);
  }

  if (
    feedGroupsByStore.size > 0 &&
    roots.length === 0 &&
    selectedChannels.size === 0 &&
    queries.size === 0 &&
    [...feedGroupsByStore.values()].every((group) => group.prior)
  ) {
    const canonicalGuard = prepareCheckedResumeSourceGuard(
      session.owner,
      required.map((source) => ({ owner: source.owner, use: source.use, value: source.actual })),
    );
    const feedChecks = feedRoots.map((entry) => () => {
      const current = readActualFeedPreparation(
        entry.source.owner,
        entry.source.actual,
        entry.source.use,
      );
      const group = entry.snapshot.backingSource
        ? feedGroupsByAlias.get(entry.snapshot.backingSource)
        : undefined;

      if (
        !group ||
        !current ||
        current.receipt !== entry.feed.receipt ||
        current.facts !== entry.feed.facts ||
        current.checkedUse !== entry.feed.checkedUse ||
        current.view !== entry.feed.view ||
        current.baseGroup.baseView !== entry.snapshot.baseView ||
        current.baseGroup.backingSource !== entry.snapshot.backingSource ||
        current.baseGroup.version !== entry.snapshot.version ||
        current.attachment !== entry.feed.attachment
      )
        throw new RenderFault("resume-source", "A prior Feed changed during source capture");

      current.recheck();
    });
    const guard = (): boolean => {
      for (let index = 0; index < feedChecks.length; index++) feedChecks[index]!();

      return canonicalGuard();
    };

    if (!guard())
      throw new RenderFault("resume-source", "The original checked source population changed");

    return { guard };
  }

  let plan: ReturnType<typeof prepareRequiredTransferCapture>;
  let responseGuard: (() => boolean) | undefined;

  try {
    for (const { query } of queries.values()) {
      const result = query.result;

      if (!result) continue;

      const selected = result.hasCurrentSelection();
      const selection = { result, selected, captured: false };

      result.recheck();
      selectedQueryResults.set(query.view, selection);
      if (!selected) continue;

      if (resultPolicies.has(result.source))
        throw new RenderFault("resume-source", "Two Queries share a result construction");

      if (!query.store || query.sourceRole !== "raw")
        throw new RenderFault("resume-source", "A Query result lost its raw Store");

      const policy = prepareQueryResultPolicy(session.owner, query.graph, query.store);

      if (policy) {
        resultPolicies.set(result.source, { result, policy });
        selection.captured = true;

        if (!result.assertCaptured())
          throw new RenderFault("resume-source", "The selected Query result disappeared");

        roots.push({ source: result.source, construction: result.construction });
      }
    }

    recheckRawWatchSnapshots();
    const binding =
      mode === "complete-request" &&
      !required.length &&
      !queries.size &&
      !feedGroupsByStore.size &&
      !selectedChannels.size &&
      !graphs.length &&
      !roots.length &&
      !positioned.length &&
      !selectedBindings.length
        ? readServerSourceOwnerBinding(session.owner)
        : undefined;
    const response =
      binding?.kind === "request"
        ? prepareCheckedResumeSourceProof(session.owner, [], binding)
        : undefined;

    responseGuard = response?.recheck;
    plan =
      response?.plan ??
      runCheckedSourcePlanPreparation(session.owner, () =>
        prepareRequiredTransferCapture({
          graphs,
          roots,
          codec,
          positioned,
          streamBindings: selectedBindings,
        }),
      );
  } finally {
    for (const { policy } of resultPolicies.values()) policy.discard();
    resultPolicies.clear();
  }

  onPlan?.(plan);

  try {
    recheckRawWatchSnapshots();
    const reactive: RequiredResumeCaptureImage["reactive"][number][] = [];
    const mapped: RequiredResumeCaptureImage["mapped"][number][] = [];
    const queryRows: RequiredResumeCaptureImage["queries"][number][] = [];
    const feedRows: RequiredFeedRow[] = [];
    const channelRows: RequiredChannelRow[] = [];
    const reachedChannels = new Set<string>();
    const feedMirrorSlots = new Map<object, string>();
    const positionedRows = plan.image.positioned ?? [];
    const classified = new Set<string>();

    const witnessesBySlot = new Map(plan.sources.map((witness) => [witness.slot, witness]));
    const channelSlots = new Set<string>();

    for (const row of plan.image.scopedStreams ?? []) {
      const id = channelAddressId(row.graph, row.address.reference, row.address.key);
      const selected = selectedChannels.get(id);
      const witness = witnessesBySlot.get(row.slot);

      if (!selected || reachedChannels.has(id) || channelSlots.has(row.slot))
        throw new RenderFault("resume-source", "A Channel lost its unique native Store slot");

      reachedChannels.add(id);
      channelSlots.add(row.slot);

      for (const source of selected) {
        const channel = checkedChannelPreparation(source);
        const session = channel.session();

        if (
          graphs[row.graph] !== channel.graph ||
          (session
            ? session.store !== witness?.store
            : !idle.get(channel.binding)?.has(channel.key)) ||
          row.address.key !== channel.key ||
          row.address.reference !== channelBindingReference(channel.graph, channel.memberName)
        )
          throw new RenderFault("resume-source", "A Channel address changed during capture");

        channelRows.push({
          ownerId: source.owner.identity,
          componentId: source.use.component!,
          useId: source.use.id,
          memberName: channel.memberName,
          graph: row.graph,
          storeSlot: row.slot,
          opening: encode(channel.opening),
        });
      }
    }

    for (const witness of plan.sources) {
      if (channelSlots.has(witness.slot)) {
        classified.add(witness.slot);
        registerSource(witness.readable, witness.slot);
        continue;
      }

      const positioned = positionedRows.find((entry) => entry.slot === witness.slot);

      if (positioned) {
        const group = witness.store ? feedGroupsByAlias.get(witness.store) : undefined;

        if (
          !group ||
          witness.store !== group.source ||
          group.positionedSlot !== undefined ||
          (group.storeSlot !== undefined && group.storeSlot !== positioned.store) ||
          positioned.projections !== group.projections.length
        )
          throw new RenderFault(
            "resume-source",
            "A positioned Native witness has no exact required Feed group",
          );

        const storeWitness = plan.sources.find((entry) => entry.slot === positioned.store);
        const store = plan.image.stores.find((entry) => entry.slot === positioned.store);

        if (
          !storeWitness ||
          storeWitness.store !== group.source ||
          !store ||
          store.kind !== "stream" ||
          store.graph !== graphs.indexOf(group.graph) ||
          store.bound !== (group.primary!.feed.facts.binding !== undefined)
        )
          throw new RenderFault(
            "resume-source",
            "A positioned checkpoint lost its actual StreamStore image row",
          );

        group.positionedSlot = positioned.slot;
        group.storeSlot = positioned.store;

        if (!group.capsule)
          throw new RenderFault(
            "resume-source",
            "A positioned Feed witness has no actual private marker capsule",
          );

        group.capsule.slots.positionedSlot = positioned.slot;
        group.capsule.slots.storeSlot = positioned.store;
        classified.add(witness.slot);
        continue;
      }

      const feedGroup = witness.store ? feedGroupsByAlias.get(witness.store) : undefined;
      const feedPosition = feedGroup
        ? positionedRows.find((entry) => entry.store === witness.slot)
        : undefined;

      if (feedGroup && feedPosition && witness.store === feedGroup.source) {
        const store = plan.image.stores.find((entry) => entry.slot === witness.slot);

        if (
          (feedGroup.storeSlot !== undefined && feedGroup.storeSlot !== witness.slot) ||
          feedPosition.projections !== feedGroup.projections.length ||
          !store ||
          store.kind !== "stream" ||
          store.graph !== graphs.indexOf(feedGroup.graph) ||
          store.bound !== (feedGroup.primary!.feed.facts.binding !== undefined)
        )
          throw new RenderFault(
            "resume-source",
            "A positioned StreamStore witness changed its physical image role",
          );

        feedGroup.storeSlot = witness.slot;

        if (!feedGroup.capsule)
          throw new RenderFault(
            "resume-source",
            "A StreamStore witness has no actual private marker capsule",
          );

        feedGroup.capsule.slots.storeSlot = witness.slot;
        classified.add(witness.slot);
        continue;
      }

      const mirrorUses = feedMirrors.get(witness.readable);

      if (mirrorUses) {
        if (
          !mirrorUses.some(({ root }) => {
            const feedGroupForRoot = feedGroupsByAlias.get(root.snapshot.backingSource as object);

            return feedGroupForRoot?.roots.some((entry) => entry.source === root.source) === true;
          })
        )
          throw new RenderFault(
            "resume-source",
            "A Feed mirror witness lost its required source group",
          );

        const previous = feedMirrorSlots.get(witness.readable);

        if (previous !== undefined && previous !== witness.slot)
          throw new RenderFault("resume-source", "A Feed mirror received conflicting Native slots");

        feedMirrorSlots.set(witness.readable, witness.slot);

        classified.add(witness.slot);
        continue;
      }

      const direct = readActualResumeSource(context, witness.readable);

      if (direct?.feed)
        throw new RenderFault(
          "resume-source",
          "A Feed source witness is neither its positioned store nor a required mirror",
        );

      if (direct?.reactive) {
        for (const record of records) {
          const row = metadataResumeSnapshots.get(record)?.get(direct.actual);

          if (row) {
            if (row.nativeSlot && row.nativeSlot !== witness.slot)
              throw new RenderFault(
                "metadata-source",
                "A metadata source received conflicting Native slots",
              );

            row.nativeSlot = witness.slot;
          }

          const binding: PendingSourceBackedCapture | undefined = sourceBackedRecords
            .get(record)
            ?.get(direct.actual);

          if (!binding) continue;

          if (binding.source !== direct)
            throw new RenderFault(
              "resume-source",
              "A lexical source witness changed its actual construction",
            );

          if (binding.sourceCall) {
            if (binding.sourceCall.nativeSlot && binding.sourceCall.nativeSlot !== witness.slot)
              throw new RenderFault(
                "resume-source",
                "A source call received conflicting Native slots",
              );

            binding.sourceCall.nativeSlot = witness.slot;
          }

          for (const capture of binding.captures) {
            if (capture.sourceSlot && capture.sourceSlot !== witness.slot)
              throw new RenderFault(
                "resume-source",
                "A lexical capture received conflicting Native slots",
              );

            (capture as { sourceSlot: string }).sourceSlot = witness.slot;
          }

          for (const captured of binding.bindings) {
            if (captured.sourceSlot && captured.sourceSlot !== witness.slot)
              throw new RenderFault(
                "resume-source",
                "A lexical binding received conflicting Native slots",
              );

            captured.sourceSlot = witness.slot;
          }
        }

        reactive.push({
          slot: witness.slot,
          ownerId: direct.owner.identity,
          useId: direct.use.id,
          componentId: direct.use.component,
          kind: direct.reactive.kind,
        });
        classified.add(witness.slot);
      }

      const mappedSource = readMappedInputTransferSource(witness.readable);

      if (mappedSource) {
        if (mappedSource.componentId === undefined)
          throw new RenderFault(
            "resume-source",
            "A mapped transfer source has no exact component identity",
          );

        mapped.push({
          slot: witness.slot,
          ownerId: mappedSource.ownerId,
          mappingId: mappedSource.mappingId,
          componentId: mappedSource.componentId,
          slotName: mappedSource.slotName,
        });
        classified.add(witness.slot);
      }

      const data = readActualQueryPreparationForSource(context, witness.store ?? witness.readable);
      const querySource = data ? resumeSources.get(data.view) : undefined;

      if (data && querySource) retainQuery(querySource, data);

      registerSource(witness.readable, witness.slot);
    }

    for (const record of records) {
      for (const pending of sourceBackedRecords.get(record)?.values() ?? []) {
        if (
          !pending.sourceCall?.nativeSlot ||
          [...pending.captures].some((capture) => !capture.sourceSlot) ||
          [...pending.bindings].some((binding) => !binding.sourceSlot)
        )
          throw new RenderFault(
            "resume-source",
            "A lexical source has no actual Native witness slot",
          );
      }
    }

    const metadataChecks: (() => void)[] = [];

    for (const record of records) {
      for (const [source, row] of metadataResumeSnapshots.get(record) ?? []) {
        if (!row.nativeSlot)
          throw new RenderFault(
            "metadata-source",
            "A performed metadata source has no Native slot",
          );

        const actual = readActualResumeSource(context, source);

        if (!actual || actual.owner.identity !== record.owner)
          throw new RenderFault(
            "metadata-source",
            "A captured metadata source changed before transfer",
          );

        const observed = metadataSnapshotBindings.get(row);

        if (!observed)
          throw new RenderFault("metadata-source", "A metadata snapshot lost its lexical bridges");

        metadataChecks.push(() => {
          const current = readPerformedMetadataResumeCall(actual.owner, source);

          if (current.bindings.length !== observed.length)
            throw new RenderFault("metadata-source", "The performed metadata bindings changed");

          for (let index = 0; index < observed.length; index++) {
            const captured = observed[index]!;
            const binding: (typeof current.bindings)[number] = current.bindings[index]!;
            const bridge = resumeBindingBridges.get(captured.bridge);

            if (
              binding.bindingId !== captured.bindingId ||
              binding.bridge !== captured.bridge ||
              !bridge ||
              bridge.owner !== actual.owner ||
              !Object.is(bridge.read(), captured.value)
            )
              throw new RenderFault(
                "metadata-source",
                "A captured lexical binding changed during transfer",
              );
          }
        });
      }
    }

    for (const record of records) {
      for (const pending of sourceBackedRecords.get(record)?.values() ?? []) {
        const row = pending.sourceCall;

        if (!row || row.kind !== "derived") continue;
        const observed = derivedSnapshotBindings.get(row);

        if (!observed || !row.nativeSlot)
          throw new RenderFault(
            "resume-source",
            "A Derived snapshot lost its actual Native witness or bindings",
          );

        metadataChecks.push(() => {
          const current = readPerformedDerivedResumeCall(
            pending.source.owner,
            pending.source.actual,
          );

          if (current.source !== pending.source || current.bindings.length !== observed.length)
            throw new RenderFault("resume-source", "A Derived call changed its actual bindings");

          for (let index = 0; index < observed.length; index++) {
            const captured = observed[index]!;
            const binding: (typeof current.bindings)[number] = current.bindings[index]!;
            const bridge = resumeBindingBridges.get(captured.bridge);

            if (
              binding.bindingId !== captured.bindingId ||
              binding.bridge !== captured.bridge ||
              !bridge ||
              bridge.owner !== pending.source.owner ||
              !Object.is(bridge.read(), captured.value)
            )
              throw new RenderFault(
                "resume-source",
                "A Derived lexical binding changed during transfer",
              );
          }
        });
      }
    }

    const assignedSourceSlots = new Set<string>();

    for (const { source, query } of queries.values()) {
      const phase = query.phase
        ? plan.sources.find((witness) => witness.readable === query.phase)
        : undefined;
      const capturedResult = selectedQueryResults.get(query.view)?.captured
        ? query.result
        : undefined;
      const resultWitnesses = capturedResult
        ? plan.sources.filter((witness) => witness.readable === capturedResult.source)
        : [];

      if (capturedResult && (resultWitnesses.length !== 1 || query.sourceRole !== "raw"))
        throw new RenderFault("resume-source", "A Query result lost its exact Native witness");

      const resultSlot = resultWitnesses[0]?.slot;

      if (resultSlot !== undefined) {
        if (classified.has(resultSlot) || resultSlot === phase?.slot)
          throw new RenderFault(
            "resume-source",
            "A Query result shares another Native source slot",
          );

        classified.add(resultSlot);
      }

      const stores = plan.sources.filter(
        (witness) =>
          witness.store !== undefined &&
          !assignedSourceSlots.has(witness.slot) &&
          (witness.store === query.store ||
            readActualQueryPreparationForSource(
              context,
              witness.store,
              query.checkedUse,
              query.view,
            )?.view === query.view ||
            readActualQueryPreparationForSource(
              context,
              witness.readable,
              query.checkedUse,
              query.view,
            )?.view === query.view),
      );

      if (resultSlot !== undefined && !stores.some((witness) => witness.store === query.store))
        throw new RenderFault(
          "resume-source",
          "A captured Query result has no primary Native Store",
        );

      const primaryWatch = query.primaryWatch;

      if (primaryWatch) {
        primaryWatch.recheck();

        if (
          query.kind !== "profiled" ||
          query.sourceRole !== "raw" ||
          query.phaseState !== "acquired" ||
          !query.callFacts
        )
          throw new RenderFault("resume-source", "A primary raw Watch lost its Query owner");

        const callers = stores.filter(
          (witness) => witness.store === query.store && witness.physical !== undefined,
        );

        if (callers.length !== 1)
          throw new RenderFault(
            "resume-source",
            "A primary raw Watch has no unique caller witness",
          );

        stores.sort((left, right) => Number(right === callers[0]) - Number(left === callers[0]));
      }

      if (!primaryWatch)
        stores.sort(
          (left, right) => Number(right.store === query.store) - Number(left.store === query.store),
        );

      let callFields:
        | Pick<
            RequiredResumeCaptureImage["queries"][number],
            "callArguments" | "argumentArity" | "inputSupplied" | "optionsSupplied"
          >
        | undefined;

      if (sourceRootsByRecord !== undefined || primaryWatch) {
        const facts = query.callFacts;

        if (
          source.use.kind !== "query" ||
          query.owner !== source.owner ||
          query.checkedUse !== source.use ||
          query.view !== source.actual ||
          !facts ||
          facts.owner !== source.owner ||
          facts.kind !== query.kind ||
          facts.sourceRole !== "raw" ||
          facts.definition !== query.definition ||
          facts.registration !== query.registration ||
          !Array.isArray(facts.args) ||
          !Object.isFrozen(facts.args) ||
          typeof facts.inputSupplied !== "boolean" ||
          typeof facts.optionsSupplied !== "boolean"
        )
          throw new RenderFault(
            "resume-source",
            "A Query has no exact issuer-owned argument facts",
          );

        if (sourceRootsByRecord !== undefined) {
          const callArguments: ResumeValue[] = [];

          for (let argumentIndex = 0; argumentIndex < facts.args.length; argumentIndex++)
            callArguments[argumentIndex] = encode(facts.args[argumentIndex]);

          Object.freeze(callArguments);
          callFields = {
            callArguments,
            argumentArity: facts.args.length,
            inputSupplied: facts.inputSupplied,
            optionsSupplied: facts.optionsSupplied,
          };
        }
      }

      const common = {
        ownerId: source.owner.identity,
        useId: source.use.id,
        componentId: source.use.component,
        graph: graphs.indexOf(query.graph),
        phase: query.phaseState === "failed" ? ("failed" as const) : ("acquired" as const),
        hasFailure: query.hasFailure,
        ...(query.hasFailure ? { failure: encode(projectServerError(query.failure)) } : {}),
      };
      let first: RequiredResumeCaptureImage["queries"][number] | undefined;

      if (primaryWatch && ordinaryMetadata && !callFields)
        throw new RenderFault("resume-source", "A primary raw Watch has no checked invocation");

      for (const witness of stores) {
        const caller =
          witness.physical === undefined
            ? undefined
            : plan.image.callers.find((row) => row.slot === witness.slot);
        const physicalSlot = witness.physical ?? witness.slot;
        const descriptor = plan.image.stores.find((row) => row.slot === physicalSlot);

        if (
          !descriptor ||
          descriptor.kind !== "query" ||
          descriptor.graph !== common.graph ||
          (witness.physical !== undefined && (!caller || caller.store !== witness.physical))
        )
          throw new RenderFault(
            "resume-source",
            "The native source witness lost its actual physical or caller image row",
          );

        if (descriptor.bound !== false)
          throw new RenderFault("resume-source", "A Query source has no issued raw Store");

        if (!first && primaryWatch && (!caller || witness.store !== query.store))
          throw new RenderFault("resume-source", "A primary raw Watch lost its original caller");

        const row: RequiredResumeCaptureImage["queries"][number] = {
          ...common,
          ...(!first
            ? {
                ...(phase ? { phaseSlot: phase.slot } : {}),
                ...callFields,
                ...(resultSlot !== undefined ? { resultSlot } : {}),
                ...(primaryWatch ? { primaryWatch: true as const } : {}),
              }
            : {}),
          ...(caller ? { callerSlot: witness.slot } : { storeSlot: witness.slot }),
          role: "raw",
        };

        if (row.resultSlot !== undefined)
          assertRequiredQueryResultImage(
            plan.image,
            row.resultSlot,
            caller?.store ?? row.storeSlot,
          );

        first ??= row;
        queryRows.push(row);
        assignedSourceSlots.add(witness.slot);
        classified.add(witness.slot);
      }

      if (!first) {
        if (primaryWatch)
          throw new RenderFault("resume-source", "A primary raw Watch has no Native caller row");

        first = {
          ...common,
          ...(phase ? { phaseSlot: phase.slot } : {}),
          ...callFields,
          role: "raw",
        };
        queryRows.push(first);
      }

      if (phase) classified.add(phase.slot);

      registerSource(source.actual, first);
    }

    for (const group of feedGroupsByStore.values()) {
      if (group.prior) continue;

      const positioned = group.positionedSlot
        ? positionedRows.find((entry) => entry.slot === group.positionedSlot)
        : undefined;
      const store = group.storeSlot
        ? plan.image.stores.find((entry) => entry.slot === group.storeSlot)
        : undefined;

      if (
        !positioned ||
        !store ||
        positioned.store !== group.storeSlot ||
        positioned.projections !== group.projections.length ||
        store.kind !== "stream" ||
        store.graph !== graphs.indexOf(group.graph)
      )
        throw new RenderFault(
          "resume-source",
          "A required Feed group has no exact positioned Native image pair",
        );

      if (!group.capsule)
        throw new RenderFault("resume-source", "A required Feed group lost its marker capsule");

      Object.freeze(group.capsule.slots);

      const projectionOrdinals = new Set<number>();

      for (const root of group.roots) {
        const projection = root.feed.view === root.snapshot.baseView ? undefined : root.projection;

        if (projection !== undefined) {
          if (
            !Number.isSafeInteger(projection) ||
            projection < 0 ||
            projection >= positioned.projections ||
            projectionOrdinals.has(projection)
          )
            throw new RenderFault(
              "resume-source",
              "A required Feed has a duplicate or out-of-range projection ordinal",
            );

          projectionOrdinals.add(projection);
        }

        let callFields:
          | Pick<
              RequiredFeedRow,
              "callArguments" | "argumentArity" | "inputSupplied" | "optionsSupplied"
            >
          | undefined;

        if (sourceRootsByRecord !== undefined && projection === undefined) {
          const facts = root.feed.facts;

          if (
            facts.owner !== root.source.owner ||
            facts.checkedUse !== root.source.use ||
            facts.graph !== group.graph ||
            !Array.isArray(facts.args) ||
            !Object.isFrozen(facts.args) ||
            typeof facts.inputSupplied !== "boolean" ||
            facts.inputSupplied !== facts.args.length > 0 ||
            typeof facts.optionsSupplied !== "boolean" ||
            facts.optionsSupplied !== facts.args.length > 1 ||
            facts.args.length > 2
          )
            throw new RenderFault(
              "resume-source",
              "A base Feed has no exact frozen call-argument facts",
            );

          const callArguments: ResumeValue[] = [];

          for (let argumentIndex = 0; argumentIndex < facts.args.length; argumentIndex++)
            callArguments[argumentIndex] = encode(facts.args[argumentIndex]);

          callFields = {
            callArguments: Object.freeze(callArguments),
            argumentArity: facts.args.length,
            inputSupplied: facts.inputSupplied,
            optionsSupplied: facts.optionsSupplied,
          };
        }

        let projectionFields:
          | Pick<
              RequiredFeedRow,
              | "baseUseId"
              | "baseComponentId"
              | "policyKind"
              | "policyInitial"
              | "captureBindings"
              | "sourceCaptures"
            >
          | undefined;

        if (sourceRootsByRecord !== undefined && projection !== undefined) {
          const joined = readPerformedFeedProjectionCall(
            root.source.owner,
            root.source.actual,
            true,
            true,
          );

          if (
            joined.source !== root.source ||
            joined.baseSource.actual !== root.snapshot.baseView ||
            joined.baseSource.use.component !== root.source.use.component ||
            joined.projection.backingProjection !== group.projections[projection]?.backingProjection
          )
            throw new RenderFault(
              "resume-source",
              "A projected Feed lost its actual base, recipe, or union handle",
            );

          const observedInitial = readFeedProjectionPolicyReads(
            joined.evidence,
            joined.performed.initial,
            joined.performed.step,
            true,
          );

          if (!Object.is(observedInitial, joined.performed.initial))
            throw new RenderFault(
              "resume-source",
              "A projected Feed initial value changed before encoding",
            );

          if (!componentSnapshots)
            throw new RenderFault(
              "resume-capture",
              "A projected Feed has no response component snapshot",
            );

          const matchingSnapshots = componentSnapshots.filter(
            (record) =>
              record.owner === root.source.owner.identity &&
              record.componentId === root.source.use.component,
          );

          if (matchingSnapshots.length !== 1 || !joined.performed.bindings)
            throw new RenderFault(
              "resume-capture",
              "A projected Feed has no unique performed component bridge recipe",
            );

          const projectionRecord = matchingSnapshots[0]!;
          const projectionCaptureRows: {
            readonly bindingId: string;
            readonly captureId: string;
          }[] = [];
          const seenProjectionBindings = new Set<string>();
          const seenProjectionCaptureIds = new Set<string>();
          const projectionCaptures = readDenseOrdinaryResumeArray(
            readOwnResumeField(projectionRecord as object, "captures").value,
            "projected Feed response captures",
          );

          for (const binding of joined.performed.bindings) {
            const issued = resumeBindingBridges.get(binding.bridge);

            if (
              !issued ||
              issued.owner !== root.source.owner ||
              !binding.bindingId ||
              seenProjectionBindings.has(binding.bindingId)
            )
              throw new RenderFault(
                "resume-capture",
                "A projected Feed lost its issued lexical bridge",
              );

            seenProjectionBindings.add(binding.bindingId);
            let capture: object | undefined;
            let bindingMatches = 0;

            for (const candidateCapture of projectionCaptures) {
              if (
                typeof candidateCapture !== "object" ||
                candidateCapture === null ||
                Array.isArray(candidateCapture)
              )
                continue;

              if (readOwnResumeField(candidateCapture, "bindingId").value !== binding.bindingId)
                continue;

              bindingMatches++;
              const token = readOwnResumeField(candidateCapture, "bridgeToken");
              const mutable = readOwnResumeField(candidateCapture, "bridgeMutable");

              if (
                token.present &&
                token.value === issued.token &&
                mutable.present &&
                mutable.value === (issued.write !== undefined)
              )
                capture = candidateCapture;
            }

            const captureId = capture && readOwnResumeField(capture, "id").value;

            if (
              bindingMatches !== 1 ||
              typeof captureId !== "string" ||
              !captureId ||
              seenProjectionCaptureIds.has(captureId)
            )
              throw new RenderFault(
                "resume-capture",
                "A projected Feed bridge has no unique issued capture identity",
              );

            seenProjectionCaptureIds.add(captureId);
            projectionCaptureRows.push(Object.freeze({ bindingId: binding.bindingId, captureId }));
          }

          const sourceCaptureRows: { readonly bindingId: string; readonly captureId: string }[] =
            [];
          const seenSourceBindingIds = new Set<string>();
          const seenSourceCaptureIds = new Set<string>();

          for (const candidateCapture of projectionCaptures) {
            if (
              typeof candidateCapture !== "object" ||
              candidateCapture === null ||
              Array.isArray(candidateCapture)
            )
              continue;

            if (
              readOwnResumeField(candidateCapture, "sourceUseAlias").value !== "projected-feed" ||
              readOwnResumeField(candidateCapture, "sourceUseId").value !== root.source.use.id ||
              readOwnResumeField(candidateCapture, "sourceComponentId").value !==
                root.source.use.component
            )
              continue;

            const sourceBacked = sourceBackedFeedCaptures.get(candidateCapture as ResumeCapture);
            const captureOwner = readOwnResumeField(candidateCapture, "sourceOwnerId").value;
            const consumerOwner = readOwnResumeField(
              candidateCapture,
              "sourceConsumerOwnerId",
            ).value;
            const bindingId = readOwnResumeField(candidateCapture, "bindingId").value;
            const captureId = readOwnResumeField(candidateCapture, "id").value;
            const bridgeToken = readOwnResumeField(candidateCapture, "bridgeToken");
            const bridgeMutable = readOwnResumeField(candidateCapture, "bridgeMutable");

            if (
              sourceBacked !== root.source ||
              captureOwner !== root.source.owner.identity ||
              consumerOwner !== root.source.owner.identity ||
              readOwnResumeField(candidateCapture, "kind").value !== "value" ||
              readOwnResumeField(candidateCapture, "value").value !== undefined ||
              readOwnResumeField(candidateCapture, "sourceKind").value !== "feed" ||
              typeof bindingId !== "string" ||
              !bindingId ||
              typeof captureId !== "string" ||
              !captureId ||
              !bridgeToken.present ||
              bridgeToken.value === null ||
              typeof bridgeToken.value !== "object" ||
              !bridgeMutable.present ||
              typeof bridgeMutable.value !== "boolean" ||
              seenSourceBindingIds.has(bindingId) ||
              seenSourceCaptureIds.has(captureId)
            )
              throw new RenderFault(
                "resume-capture",
                "A projected Feed source capture lost its exact actual bridge row",
              );

            seenSourceBindingIds.add(bindingId);
            seenSourceCaptureIds.add(captureId);
            sourceCaptureRows.push(Object.freeze({ bindingId, captureId }));
          }

          projectionFields = {
            baseUseId: joined.baseSource.use.id,
            baseComponentId: joined.baseSource.use.component,
            policyKind: "reduce",
            policyInitial: encode(observedInitial),
            captureBindings: Object.freeze(projectionCaptureRows),
            sourceCaptures: Object.freeze(sourceCaptureRows),
          };
        }

        const mirrors: RequiredFeedRow["mirrors"][number][] = root.mirrors.map((mirror) => {
          const slot = feedMirrorSlots.get(mirror.value);

          if (slot === undefined)
            throw new RenderFault(
              "resume-source",
              "A required Feed mirror has no actual Native state slot",
            );

          return { field: mirror.field, slot };
        });

        feedRows.push({
          ownerId: root.source.owner.identity,
          useId: root.source.use.id,
          ...(root.source.use.component === undefined
            ? {}
            : { componentId: root.source.use.component }),
          graph: store.graph,
          group: positioned.slot,
          storeSlot: group.storeSlot,
          ...(projection === undefined ? {} : { projection }),
          primary: root === group.primary,
          ...callFields,
          ...projectionFields,
          mirrors,
        });
      }

      if (projectionOrdinals.size !== positioned.projections)
        throw new RenderFault(
          "resume-source",
          "A positioned Native tuple has an unselected actual Feed projection",
        );
    }

    if (
      reachedChannels.size !== selectedChannels.size ||
      reachedChannels.size !== (plan.image.scopedStreams?.length ?? 0)
    )
      throw new RenderFault("resume-source", "A scoped Store has no checked Channel use");

    for (const witness of plan.sources) {
      if (classified.has(witness.slot)) continue;

      const node = plan.image.nodes.find((row) => row.slot === witness.slot);
      let reason = "other";

      if (witness.store !== undefined) reason = "store";
      else if (isQueryResultSource(witness.readable)) reason = "result";
      else if (node?.kind === "computed") reason = "computed";
      else if (node?.kind === "native") reason = "native";
      else if (node?.kind === "state") reason = "state";

      throw new RenderFault(
        "resume-source",
        `A reached native source has no actual first-party constructor or Data receipt (${reason})`,
      );
    }

    const sourceWitnesses = plan.sources.filter(
      (witness) => !positionedRows.some((entry) => entry.slot === witness.slot),
    );
    const canonicalRoots = [
      ...new Set([
        ...required,
        ...sourceWitnesses
          .map((witness) => readActualResumeSource(context, witness.readable))
          .filter((source): source is ActualResumeSource => source !== undefined),
        ...[...queries.values()].map((entry) => entry.source),
      ]),
    ];

    if (responseGuard && (canonicalRoots.length || plan.sources.length))
      throw new RenderFault("resume-source", "A source-free response acquired a Native source");

    const canonicalGuard =
      responseGuard ??
      prepareCheckedResumeSourceGuard(
        session.owner,
        canonicalRoots.map((source) => ({
          owner: source.owner,
          use: source.use,
          value: source.actual,
        })),
      );
    const queryChecks = [...queries.values()].flatMap(({ query }) => {
      const selection = selectedQueryResults.get(query.view);

      return [
        query.recheckSourceAliases,
        () => {
          const current = readActualQueryPreparation(query.owner, query.view);

          if (
            !current ||
            current.sourceRole !== "raw" ||
            (current.callFacts !== undefined && current.callFacts.sourceRole !== "raw") ||
            current.primaryWatch !== query.primaryWatch
          )
            throw new RenderFault("resume-source", "The Query raw source changed during capture");

          query.primaryWatch?.recheck();

          if (!selection) {
            if (current?.result !== undefined)
              throw new RenderFault("resume-source", "A Query result appeared during capture");

            return;
          }

          const { result, selected, captured } = selection;

          result.recheck();

          if (
            current?.result !== result ||
            result.hasCurrentSelection() !== selected ||
            (captured && !result.assertCaptured())
          )
            throw new RenderFault("resume-source", "A Query result changed during capture");
        },
      ];
    });
    const feedChecks = feedRoots.map((entry) => () => {
      const current = readActualFeedPreparation(
        entry.source.owner,
        entry.source.actual,
        entry.source.use,
      );
      const group = entry.snapshot.backingSource
        ? feedGroupsByAlias.get(entry.snapshot.backingSource)
        : undefined;

      if (
        !group ||
        !current ||
        current.receipt !== entry.feed.receipt ||
        current.facts !== entry.feed.facts ||
        current.checkedUse !== entry.feed.checkedUse ||
        current.view !== entry.feed.view ||
        current.baseGroup.baseView !== entry.snapshot.baseView ||
        current.baseGroup.backingSource !== entry.snapshot.backingSource ||
        current.baseGroup.version !== entry.snapshot.version ||
        (group.prior
          ? current.attachment !== entry.feed.attachment
          : current.attachment !== undefined)
      )
        throw new RenderFault("resume-source", "A required Feed changed during native capture");

      current.recheck();
    });
    const positionedChecks = [...feedGroupsByStore.values()]
      .filter((group) => !group.prior)
      .map((group) => () => {
        if (!group.checkpoint || !isPositionedStoreCheckpointCurrent(group.checkpoint))
          throw new RenderFault(
            "resume-source",
            "A positioned Native checkpoint changed during capture",
          );
      });
    const guard = (): boolean => {
      for (let index = 0; index < metadataChecks.length; index++) metadataChecks[index]!();
      for (let index = 0; index < queryChecks.length; index++) queryChecks[index]!();
      for (let index = 0; index < feedChecks.length; index++) feedChecks[index]!();
      for (let index = 0; index < positionedChecks.length; index++) positionedChecks[index]!();
      if (!canonicalGuard()) return false;

      recheckRawWatchSnapshots();
      return true;
    };

    return {
      plan,
      transfer: {
        image: plan.image,
        reactive,
        queries: queryRows,
        mapped,
        ...(channelRows.length ? { channels: channelRows } : {}),
        ...(feedRows.length ? { feeds: feedRows } : {}),
      },
      guard,
    };
  } catch (reason) {
    if (onPlan) throw reason;

    try {
      plan.discard();
    } catch (cleanup) {
      throw new AggregateError([reason, cleanup], "Required source capture failed during cleanup", {
        cause: reason,
      });
    }

    throw reason;
  }
}

function prepareFramePublication(
  prepared:
    | {
        recheck(): void;
        publish(): void;
        readonly native?: ReturnType<typeof prepareRequiredTransferCapture>;
        readonly sourceGuard?: () => boolean;
      }
    | undefined,
  recheckLocal: () => void,
  publishLocal: () => void,
): PreparedProgressiveCapturePublicationV1 {
  const recheckGraph = prepared?.recheck;
  const publishGraph = prepared?.publish;
  const native = prepared?.native;
  const sealNative = native?.seal;
  const sourceGuard = prepared?.sourceGuard;

  return {
    recheck() {
      recheckLocal();
      recheckGraph?.();

      if (sourceGuard && !sourceGuard())
        throw new RenderFault("resume-source", "The original checked source population changed");

      recheckLocal();
    },
    ...(sealNative
      ? {
          seal: () => {
            if (sourceGuard && !sourceGuard())
              throw new RenderFault(
                "resume-source",
                "The original checked source population changed",
              );

            return Reflect.apply(sealNative, native, []);
          },
        }
      : {}),
    publish() {
      publishGraph?.();
      publishLocal();
    },
    notify() {},
  };
}

function prepareRecordedResponseGraph(
  encoder: RouteResumeGraphEncoderSession,
  session: ServerSessionState,
  value: unknown,
  records: readonly PendingComponentRecord[],
  inputs: readonly RouteMappedInputsRecordV1[] = [],
  completeRequest = false,
): ReturnType<RouteResumeGraphEncoderSession["prepare"]> & {
  readonly native?: ReturnType<typeof prepareRequiredTransferCapture>;
  readonly sourceGuard?: () => boolean;
} {
  let required: ReturnType<typeof prepareRecordedRequiredTransfer>;

  try {
    const prepared = encoder.prepare(value, inputs, (encode, registerSource) => {
      required = prepareRecordedRequiredTransfer(
        session,
        records,
        encode,
        registerSource,
        completeRequest ? "complete-request" : "route",
      );

      return required?.transfer;
    });

    return { ...prepared, native: required?.plan, sourceGuard: required?.guard };
  } catch (reason) {
    try {
      required?.plan?.discard();
    } catch (cleanup) {
      throw new AggregateError(
        [reason, cleanup],
        "Required response graph capture failed during cleanup",
        { cause: reason },
      );
    }

    throw reason;
  }
}

function sessionOwnerContext(session: ServerSessionState): RuntimeContext {
  return session.owner.context;
}

/** @internal Prepare the same required-source Native image for an actual route candidate. */
export async function prepareRequiredRouteResumeAdoption(
  owner: Owner,
  sidecar: unknown,
  owners: ReadonlyMap<string, Owner>,
  decode: (encoded: unknown) => unknown,
  mappedStateWrites: RequiredAdoptionOptions["mappedStateWrites"],
  mappings: RouteMappedInputsRestoreContext,
  observationCohort?: PassiveQueryObservationCohort,
): Promise<PreparedRequiredRouteTransfer> {
  return prepareRequiredTransferResumeAdoptionCore(
    owner,
    sidecar,
    owners,
    decode,
    mappedStateWrites,
    mappings,
    observationCohort,
    undefined,
    "route",
  );
}

/** @internal Prepare an ordinary candidate after authentic Query and Feed sources are ready. */
export async function prepareOrdinaryRequiredResumeAdoptionAsync(
  candidate: import("./resume.ts").ResumePreparationCandidate,
  sidecar: unknown,
  decode: (encoded: unknown) => unknown,
  observationCohort?: PassiveQueryObservationCohort,
): Promise<PreparedRequiredRouteTransfer> {
  candidate.assertCurrent();

  if (
    candidate.kind !== "ordinary" ||
    typeof sidecar !== "object" ||
    sidecar === null ||
    Array.isArray(sidecar)
  )
    throw new RenderFault(
      "resume-source",
      "Ordinary adoption has no actual source candidate or image",
    );

  const mappedField = readOwnResumeField(sidecar, "mapped");

  if (!mappedField.present)
    throw new RenderFault("resume-source", "Ordinary adoption has no mapped-source field");

  const mapped = readDenseOrdinaryResumeArray(mappedField.value, "mapped rows");

  if (mapped.length)
    throw new RenderFault("resume-source", "Ordinary adoption cannot consume route mapped inputs");

  const owners = candidate.owners;
  const context = {
    candidate,
    rootOwner: candidate.rootOwner,
    owners,
    requiredTransfer: sidecar,
    decodeSameArena: decode,
    signal: candidate.signal,
    assertCurrent: () => candidate.assertCurrent(),
    enrollRetirement: (original: Promise<unknown> | undefined, cleanup: Promise<unknown>) =>
      candidate.enrollRetirement(original, cleanup),
  };

  await prepareRequiredResumeSources(context);
  candidate.assertCurrent();
  return prepareRequiredTransferResumeAdoptionCore(
    candidate.rootOwner,
    sidecar,
    owners,
    decode,
    [],
    undefined,
    observationCohort,
    candidate,
    "ordinary",
  );
}

/** @internal Prepare authentic receiver targets while all materialization is still pending. */
export function prepareRequiredResumeAdoption(
  owner: Owner,
  image: Parameters<typeof prepareRequiredTransferAdoption>[0],
  options: Parameters<typeof prepareRequiredTransferAdoption>[1],
): TransferPublication {
  owner.assertActive();

  for (const target of options.reactive) {
    const actual = readActualResumeSource(owner.context, target.target);
    const receipt = actual?.reactive ?? readActualReactiveConstruction(owner, target.target);

    if (!receipt || receipt.construction !== target.construction)
      throw new RenderFault(
        "resume-source",
        "An adopted target has no actual receiver construction",
      );
  }

  return prepareRequiredTransferAdoption(image, options);
}

/** @internal Prepare the actual synchronous reactive-only ordinary receiver adoption. */
export function prepareOrdinaryRequiredResumeAdoption(
  candidate: import("./resume.ts").ResumePreparationCandidate,
  sidecar: unknown,
  decode: (value: unknown) => unknown,
): TransferPublication & { recheck(): void } {
  candidate.assertCurrent();

  if (typeof sidecar !== "object" || sidecar === null || Array.isArray(sidecar))
    throw new RenderFault("resume-source", "Ordinary metadata has no Native image sidecar");

  const image = ownRouteReactiveData(sidecar, "image");
  const rows = ownRouteReactiveData(sidecar, "reactive");
  const queries = ownRouteReactiveData(sidecar, "queries");
  const mapped = ownRouteReactiveData(sidecar, "mapped");

  if (channelRows(sidecar).length)
    throw new RenderFault(
      "resume-source",
      "A synchronous metadata-only image cannot restore Channels",
    );

  const feedsField = Object.getOwnPropertyDescriptor(sidecar, "feeds");

  if (
    typeof image !== "object" ||
    image === null ||
    Array.isArray(image) ||
    !Array.isArray(rows) ||
    !rows.length ||
    !Array.isArray(queries) ||
    queries.length ||
    !Array.isArray(mapped) ||
    mapped.length ||
    (feedsField &&
      (!("value" in feedsField) ||
        (feedsField.value !== undefined &&
          (!Array.isArray(feedsField.value) || feedsField.value.length))))
  )
    throw new RenderFault(
      "resume-source",
      "Ordinary metadata requires reactive-only source correspondence",
    );

  for (const field of ["graphs", "stores", "callers"] as const) {
    const value = ownRouteReactiveData(image, field);

    if (!Array.isArray(value) || value.length)
      throw new RenderFault("resume-source", "Ordinary metadata has an asynchronous Native source");
  }

  const positioned = Object.getOwnPropertyDescriptor(image, "positioned");

  if (
    positioned &&
    (!("value" in positioned) ||
      (positioned.value !== undefined &&
        (!Array.isArray(positioned.value) || positioned.value.length)))
  )
    throw new RenderFault("resume-source", "Ordinary metadata has a positioned Native source");

  prepareRouteReactiveSourceGate(
    {
      candidate,
      rootOwner: candidate.rootOwner,
      owners: candidate.owners,
      requiredTransfer: sidecar,
      decodeSameArena: decode,
      signal: candidate.signal,
      assertCurrent: () => candidate.assertCurrent(),
      enrollRetirement: (original, cleanup) => candidate.enrollRetirement(original, cleanup),
    },
    sidecar,
  );

  const targets: RequiredAdoptionOptions["reactive"][number][] = [];
  const expected: {
    owner: Owner;
    slot: string;
    useId: string;
    componentId: string | undefined;
    kind: "state" | "derived";
    source: ActualResumeSource;
  }[] = [];

  for (let index = 0; index < rows.length; index++) {
    const value = ownRouteReactiveData(rows, String(index));

    if (typeof value !== "object" || value === null || Array.isArray(value))
      throw new RenderFault("resume-source", "An ordinary source row is malformed");

    const slot = ownRouteReactiveData(value, "slot");
    const ownerId = ownRouteReactiveData(value, "ownerId");
    const useId = ownRouteReactiveData(value, "useId");
    const component = Object.getOwnPropertyDescriptor(value, "componentId");
    const componentId = component && "value" in component ? component.value : undefined;
    const kind = ownRouteReactiveData(value, "kind");

    if (
      typeof slot !== "string" ||
      !slot ||
      typeof ownerId !== "string" ||
      !ownerId ||
      typeof useId !== "string" ||
      !useId ||
      (component !== undefined && !("value" in component)) ||
      (componentId !== undefined && (typeof componentId !== "string" || !componentId)) ||
      (kind !== "state" && kind !== "derived")
    )
      throw new RenderFault("resume-source", "An ordinary source row lost its checked identity");

    const owner = candidate.owners.get(ownerId);

    if (!owner || owner.context !== candidate.rootOwner.context)
      throw new RenderFault("resume-source", "An ordinary source has no actual receiver Owner");

    const source = resolveValidatedRouteReactiveSource(
      sidecar,
      owner,
      slot,
      useId,
      componentId,
      kind,
    );

    if (!source.reactive)
      throw new RenderFault(
        "resume-source",
        "An ordinary source has no actual Native construction",
      );

    targets.push({
      slot,
      target: source.reactive.source,
      construction: source.reactive.construction,
    });
    expected.push({ owner, slot, useId, componentId, kind, source });
  }

  const checked = prepareCheckedResumeSourceGuard(
    candidate.rootOwner,
    expected.map(({ owner, source }) => ({ owner, use: source.use, value: source.actual })),
  );
  const codec: RequiredTransferCodec = {
    encodeValue: () => {
      throw new RenderFault("resume-source", "A receiver cannot encode server values");
    },
    encodeFailure: () => {
      throw new RenderFault("resume-source", "A receiver cannot encode server failures");
    },
    decodeValue: (value) => decode(value),
    decodeFailure: (value) => decode(value),
  };
  const native = runCheckedSourcePlanPreparation(candidate.rootOwner, () =>
    prepareRequiredResumeAdoption(
      candidate.rootOwner,
      image as Parameters<typeof prepareRequiredResumeAdoption>[1],
      {
        graphs: [],
        sources: [],
        reactive: targets,
        mappedStateWrites: [],
        codec,
      },
    ),
  );

  try {
    const recheck = (): void => {
      candidate.assertCurrent();
      recheckCandidateBridgeCells(candidate);

      if (!checked())
        throw new RenderFault("resume-source", "Ordinary checked sources changed before adoption");

      for (const entry of expected)
        if (
          resolveValidatedRouteReactiveSource(
            sidecar,
            entry.owner,
            entry.slot,
            entry.useId,
            entry.componentId,
            entry.kind,
          ) !== entry.source
        )
          throw new RenderFault(
            "resume-source",
            "An ordinary Native source changed before adoption",
          );
    };

    recheck();
    return {
      retired: native.retired,
      recheck,
      seal() {
        recheck();
        const publishSources = prepareCandidateSourcePublication(candidate);

        return sealNativeSourceCommit(() => native.seal(), publishSources);
      },
      discard() {
        native.discard();
      },
    };
  } catch (reason) {
    try {
      native.discard();
    } catch (cleanup) {
      throw new AggregateError([reason, cleanup], "Ordinary adoption preparation cleanup failed", {
        cause: reason,
      });
    }

    throw reason;
  }
}

/** One reconstructed mutable lexical binding shared by generated continuations. */
export interface ResumeCell {
  /** Current ordinary value; assignment preserves ordinary lexical mutation semantics. */
  value: unknown;
}

function createResumeCell(value: unknown): ResumeCell {
  return { value };
}

function bridgeCellStore(owner: Owner, capture: ResumeCapture): Map<object, ResumeCell> {
  if (
    typeof capture.bridgeToken !== "object" ||
    capture.bridgeToken === null ||
    typeof capture.bridgeMutable !== "boolean"
  )
    throw new RenderFault("resume-capture", "A lexical capture has no actual bridge identity");

  let store = restoredBridgeCells.get(owner);

  if (!store) {
    store = { current: new Map() };
    const owned = store;

    owner.onRelease(() => {
      if (restoredBridgeCells.get(owner) === owned) restoredBridgeCells.delete(owner);
      owned.current.clear();
    });
    restoredBridgeCells.set(owner, store);
  }

  const candidate =
    preparingSourceCandidates.get(owner) ?? preparedSourceCaptureLinks.get(capture)?.candidate;

  if (!candidate) return store.current;
  candidate.assertCurrent();
  let stage = candidateBridgeCells.get(candidate.identity);

  if (stage?.committed) return store.current;

  if (!stage) {
    stage = { candidate, owners: new Map(), committed: false };
    const owned = stage;

    candidateBridgeCells.set(candidate.identity, owned);
    candidate.signal.addEventListener(
      "abort",
      () => {
        if (candidateBridgeCells.get(candidate.identity) === owned)
          candidateBridgeCells.delete(candidate.identity);
      },
      { once: true },
    );
    if (candidate.signal.aborted) candidate.assertCurrent();
  }

  if (stage.candidate !== candidate)
    throw new RenderFault("resume-source", "A lexical cell stage has another candidate");

  let entry = stage.owners.get(owner);

  if (!entry) {
    entry = { store, before: store.current, next: new Map(store.current) };
    stage.owners.set(owner, entry);
  }

  if (entry.store !== store || entry.before !== store.current)
    throw new RenderFault("resume-source", "A lexical cell stage lost its committed basis");

  return entry.next;
}

function recheckCandidateBridgeCells(
  candidate: import("./resume.ts").ResumePreparationCandidate,
): void {
  candidate.assertCurrent();
  const stage = candidateBridgeCells.get(candidate.identity);

  if (!stage) return;

  if (stage.candidate !== candidate || stage.committed)
    throw new RenderFault("resume-source", "A lexical cell stage is no longer pending");

  for (const [owner, entry] of stage.owners)
    if (
      candidate.owners.get(owner.identity) !== owner ||
      restoredBridgeCells.get(owner) !== entry.store ||
      entry.store.current !== entry.before
    )
      throw new RenderFault(
        "resume-source",
        "A lexical cell stage changed before Native publication",
      );
}

function candidateForNativeSourcePublication(
  sidecar: unknown,
  root: Owner,
  owners: ReadonlyMap<string, Owner>,
): import("./resume.ts").ResumePreparationCandidate | undefined {
  if (typeof sidecar !== "object" || sidecar === null) return undefined;
  const associations = [...(validatedRouteReactiveSources.get(sidecar)?.values() ?? [])].filter(
    (entry) =>
      !entry.committed && entry.candidate.rootOwner === root && entry.candidate.owners === owners,
  );

  if (associations.length > 1)
    throw new RenderFault("resume-source", "A Native image has multiple pending source candidates");

  const rows = ownRouteReactiveData(sidecar, "reactive");

  if (Array.isArray(rows) && rows.length > 0 && associations.length !== 1)
    throw new RenderFault("resume-source", "A Native image has no exact pending source candidate");

  const candidate = associations[0]?.candidate ?? sourceCandidatesByOwners.get(owners);

  if (candidate && candidate.rootOwner !== root)
    throw new RenderFault("resume-source", "A Native publication has another candidate root");

  return candidate;
}

/** @internal Preallocate cell publication for a logical candidate without a reactive Native image. */
export function prepareCandidateLogicalCellPublication(
  candidate: import("./resume.ts").ResumePreparationCandidate,
  requireNativeCommitted = false,
): () => void {
  candidate.assertCurrent();
  const associations = candidateReactiveAssociations.get(candidate.identity);

  if (requireNativeCommitted && associations)
    for (const association of associations)
      if (!association.committed)
        throw new RenderFault(
          "resume-source",
          "A route cannot activate before Native source publication",
        );

  const stage = candidateBridgeCells.get(candidate.identity);

  if (stage?.committed) return () => {};
  recheckCandidateBridgeCells(candidate);
  if (!stage || associations?.size) return () => {};
  const cells = [...stage.owners.values()];

  return () => {
    if (stage.committed) return;

    for (let index = 0; index < cells.length; index++)
      cells[index]!.store.current = cells[index]!.next;

    stage.committed = true;
  };
}

function prepareCandidateSourcePublication(
  candidate: import("./resume.ts").ResumePreparationCandidate | undefined,
): () => void {
  if (!candidate) return () => {};
  recheckCandidateBridgeCells(candidate);
  const associations = [...(candidateReactiveAssociations.get(candidate.identity) ?? [])];

  for (const association of associations)
    if (association.candidate !== candidate || association.committed || !association.guard())
      throw new RenderFault(
        "resume-source",
        "A pending Native image proof changed before publication",
      );

  const stage = candidateBridgeCells.get(candidate.identity);
  const cells = stage ? [...stage.owners.values()] : [];

  return () => {
    for (let index = 0; index < associations.length; index++) associations[index]!.committed = true;

    for (let index = 0; index < cells.length; index++)
      cells[index]!.store.current = cells[index]!.next;

    if (stage) stage.committed = true;
  };
}

function sealNativeSourceCommit(
  seal: () => ReturnType<TransferPublication["seal"]>,
  publishSources: () => void,
): ReturnType<TransferPublication["seal"]> {
  let nativeCommit: ReturnType<TransferPublication["seal"]>;
  let published = false;
  const wrapper: NonNullable<ReturnType<TransferPublication["seal"]>> = {
    get notifications() {
      return nativeCommit!.notifications;
    },
    publish() {
      if (published) return;
      nativeCommit!.publish();
      publishSources();
      published = true;
    },
  };

  nativeCommit = seal();
  return nativeCommit ? wrapper : undefined;
}

/**
 * Record the creating lifetime of a compiler-proven state operation.
 * The accessor is returned unchanged; no read or state publication occurs here.
 */
export function recordResumeState<T>(owner: Owner, site: string, state: T): T {
  owner.assertActive();

  if (typeof state !== "function" || !site)
    throw new RenderFault("resume-state", "A recorded state requires an accessor and source site");

  const previous = stateOrigins.get(state);

  if (previous && (previous.owner !== owner || previous.site !== site))
    throw new RenderFault("resume-state", "A state accessor has conflicting creation identity");

  stateOrigins.set(state, { owner, site });

  return state;
}

function originOwner(consumer: Owner, identity: string): Owner {
  let root = consumer;

  while (root.parent) root = root.parent;

  const pending = [root];

  while (pending.length) {
    const owner = pending.pop()!;

    if (owner.identity === identity) {
      owner.assertActive();

      return owner;
    }

    pending.push(...owner.children);
  }

  throw new RenderFault("resume-owner", "The recorded creating owner is absent from this response");
}

/** @internal Find the unique bridge-normalized capture in this actual component record. */
export function readResumeBindingCaptureId(
  owner: Owner,
  record: Pick<ComponentResumeRecord, "owner" | "captures">,
  bindingId: string,
): string {
  owner.assertActive();
  originOwner(owner, record.owner);
  const matches = record.captures.filter((capture) => capture.bindingId === bindingId);

  if (matches.length !== 1 || matches[0]!.bridge !== undefined)
    throw new RenderFault("resume-capture", "A binding has no unique normalized capture");

  return matches[0]!.id;
}

/** @internal Reuse the actual restored cell selected by a normalized bridge capture. */
export function readResumeBindingCell(
  owner: Owner,
  record: Pick<ComponentResumeRecord, "owner" | "captures">,
  bindingId: string,
): ResumeCell {
  return readResumeCell(owner, record, readResumeBindingCaptureId(owner, record, bindingId));
}

/** @internal Seed one shared lexical cell from its exact prepared Native source. */
export function readResumeSourceCell(
  owner: Owner,
  record: Pick<ComponentResumeRecord, "owner" | "captures">,
  id: string,
  slot: string,
  useId?: string,
  componentId?: string,
  kind?: "state" | "derived",
  projection?: "accessor" | "native",
  mutable?: boolean,
): ResumeCell {
  owner.assertActive();
  const creator = originOwner(owner, record.owner);
  const captures = record.captures.filter((capture) => capture.id === id);

  if (
    captures.length !== 1 ||
    captures[0]!.sourceSlot !== slot ||
    !useId ||
    !componentId ||
    !kind ||
    (projection !== "accessor" && projection !== "native") ||
    captures[0]!.sourceUseId !== useId ||
    captures[0]!.sourceComponentId !== componentId ||
    captures[0]!.sourceKind !== kind ||
    captures[0]!.sourceProjection !== projection ||
    typeof mutable !== "boolean" ||
    captures[0]!.bridgeMutable !== mutable
  )
    throw new RenderFault(
      "resume-source",
      "A source cell has no exact checked slot-backed capture",
    );

  const source = readPreparedResumeSourceProjection(
    creator,
    slot,
    useId,
    componentId,
    kind,
    projection,
  );
  const capture = captures[0]!;
  const cells = bridgeCellStore(creator, capture);
  const existing = cells.get(capture.bridgeToken!);

  if (existing) {
    const original = restoredCellSourceCaptures.get(existing);

    if (
      !original ||
      original.bridgeToken !== capture.bridgeToken ||
      original.bridgeMutable !== mutable ||
      original.sourceSlot !== slot ||
      original.sourceUseId !== useId ||
      original.sourceComponentId !== componentId ||
      original.sourceKind !== kind ||
      original.sourceProjection !== projection ||
      existing.value !== source
    )
      throw new RenderFault("resume-source", "A source cell has conflicting actual construction");

    return existing;
  }

  const cell = createResumeCell(source);

  restoredCellSourceCaptures.set(cell, capture);
  cells.set(capture.bridgeToken!, cell);
  return cell;
}

/** Restore one component lexical cell before any generated continuation consumes it. */
export function readResumeCell(
  owner: Owner,
  record: Pick<ComponentResumeRecord, "owner" | "captures">,
  id: string,
): ResumeCell {
  owner.assertActive();

  const creator = originOwner(owner, record.owner);
  const matching = record.captures.filter((capture) => capture.id === id);
  const sourceCapture = matching.find((capture) => capture.sourceSlot !== undefined);

  if (sourceCapture) {
    if (matching.length !== 1)
      throw new RenderFault("resume-capture", "A source cell has no unique captured binding");

    if (!preparingResumeSourceOwners.has(creator))
      readValidatedCapturedReactiveSource(creator, sourceCapture);
  }

  const capture = matching.length === 1 ? matching[0] : undefined;
  const usesBridge = capture?.bridgeToken !== undefined;
  const bridgeCells = usesBridge ? bridgeCellStore(creator, capture!) : undefined;
  const cells = usesBridge
    ? undefined
    : (restoredCells.get(creator) ?? new Map<string, ResumeCell>());
  let cell = usesBridge ? bridgeCells!.get(capture!.bridgeToken!) : cells!.get(id);

  if (cell && !preparingResumeSourceOwners.has(creator)) {
    const original = restoredCellSourceCaptures.get(cell);

    if (sourceCapture) {
      const before = original && preparedSourceCaptureLinks.get(original);
      const current = preparedSourceCaptureLinks.get(sourceCapture);

      if (
        !before ||
        !current ||
        before.owner !== current.owner ||
        before.source !== current.source ||
        before.sidecar !== current.sidecar ||
        before.association !== current.association ||
        before.slot !== current.slot ||
        before.useId !== current.useId ||
        before.componentId !== current.componentId ||
        before.kind !== current.kind ||
        before.projection !== current.projection
      )
        throw new RenderFault(
          "resume-source",
          "A lexical source cell cannot change its Native image or source",
        );
    } else if (original?.sourceSlot !== undefined) {
      throw new RenderFault(
        "resume-source",
        "A source cell lost its exact captured source identity",
      );
    }
  }

  if (!cell) {
    cell = createResumeCell(readResumeCapture(creator, record, id));
    if (capture?.bridgeToken !== undefined) restoredCellSourceCaptures.set(cell, capture);

    if (usesBridge) bridgeCells!.set(capture!.bridgeToken!, cell);
    else {
      cells!.set(id, cell);
      restoredCells.set(creator, cells!);
      const owned = cells!;

      creator.onRelease(() => owned.clear());
    }
  }

  return cell;
}

function unavailableDOM(): never {
  throw new RenderFault(
    "server-dom",
    "Browser DOM capabilities are unavailable during server rendering",
  );
}

const resolvedProgressivePolicyKeys = Object.freeze([
  "version",
  "identity",
  "revision",
  "maxBoundaryCount",
  "maxBoundaryBytes",
  "maxQueuedBytes",
  "maxQueuedEvents",
  "maxFrameBytes",
  "maxRegionNodes",
  "maxRegionTextBytes",
]);

function captureResolvedProgressivePolicy(
  value: ResolvedProgressivePolicyV1,
): ResolvedProgressivePolicyV1 {
  if (typeof value !== "object" || value === null)
    throw new RenderFault(
      "server-progressive-policy",
      "A progressive response requires its captured policy object",
    );

  const ownKeys = Reflect.ownKeys(value);

  if (
    ownKeys.length !== resolvedProgressivePolicyKeys.length ||
    ownKeys.some((key) => typeof key !== "string" || !resolvedProgressivePolicyKeys.includes(key))
  )
    throw new RenderFault(
      "server-progressive-policy",
      "The progressive policy has an unexpected field set",
    );

  const fields = new Map<string, unknown>();

  for (const key of resolvedProgressivePolicyKeys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (!descriptor || !("value" in descriptor))
      throw new RenderFault(
        "server-progressive-policy",
        "Progressive policy fields must be captured data values",
      );

    fields.set(key, descriptor.value);
  }

  const version = fields.get("version");
  const identity = fields.get("identity");
  const revision = fields.get("revision");
  const maxBoundaryCount = fields.get("maxBoundaryCount");
  const maxBoundaryBytes = fields.get("maxBoundaryBytes");
  const maxQueuedBytes = fields.get("maxQueuedBytes");
  const maxQueuedEvents = fields.get("maxQueuedEvents");
  const maxFrameBytes = fields.get("maxFrameBytes");
  const maxRegionNodes = fields.get("maxRegionNodes");
  const maxRegionTextBytes = fields.get("maxRegionTextBytes");
  const limits = [
    maxBoundaryCount,
    maxBoundaryBytes,
    maxQueuedBytes,
    maxQueuedEvents,
    maxFrameBytes,
    maxRegionNodes,
    maxRegionTextBytes,
  ];

  if (
    version !== 1 ||
    identity !== "hesperia.progressive/native/1" ||
    revision !== 1 ||
    limits.some((limit) => typeof limit !== "number" || !Number.isSafeInteger(limit) || limit <= 0)
  )
    throw new RenderFault(
      "server-progressive-policy",
      "The progressive policy identity or finite limits are invalid",
    );

  return Object.freeze({
    version: 1,
    identity: "hesperia.progressive/native/1",
    revision: 1,
    maxBoundaryCount: maxBoundaryCount as number,
    maxBoundaryBytes: maxBoundaryBytes as number,
    maxQueuedBytes: maxQueuedBytes as number,
    maxQueuedEvents: maxQueuedEvents as number,
    maxFrameBytes: maxFrameBytes as number,
    maxRegionNodes: maxRegionNodes as number,
    maxRegionTextBytes: maxRegionTextBytes as number,
  });
}

/**
 * Create a server session without constructing a browser document or DOM shim.
 * Native helpers produce operation records. Browser-only capabilities fault when
 * called; effects and their publication deadlines stay disabled on this target.
 */
export function createServerRenderSession(
  identity: string,
  options: Pick<MountOptions, "onError" | "warn" | "dataBinding"> & {
    /** @internal Opaque context tied to the exact native request reservation. */
    readonly requestExecutionContext?: object;
    /** @internal Opaque context tied to the exact native execution reservation. */
    readonly executionContext?: object;
    /** @internal Complete resolved policy supplied by the generated request producer. */
    readonly projectPolicy?: CompiledProjectPolicy;
    /** @internal Explicit finite boundary bound for complete server delivery. */
    readonly maxBoundaryCount?: number;
    /** @internal Exact immutable progressive policy captured from the selected producer plan. */
    readonly progressive?: ResolvedProgressivePolicyV1;
  } = {},
): ServerRenderSession {
  return acquireServerRenderSessionLifetime().create(identity, options);
}

function createOwnedServerRenderSession(
  lifetime: ServerRenderSessionLifetime,
  physical: ReturnType<typeof acquirePhysicalServerLifetime>,
  identity: string,
  options: NonNullable<Parameters<typeof createServerRenderSession>[1]> | undefined,
  deferDataBindingBootstrap: true,
): DeferredOwnedServerRenderSession;
function createOwnedServerRenderSession(
  lifetime: ServerRenderSessionLifetime,
  physical: ReturnType<typeof acquirePhysicalServerLifetime>,
  identity: string,
  options?: NonNullable<Parameters<typeof createServerRenderSession>[1]>,
  deferDataBindingBootstrap?: false,
): ServerRenderSession;
function createOwnedServerRenderSession(
  lifetime: ServerRenderSessionLifetime,
  physical: ReturnType<typeof acquirePhysicalServerLifetime>,
  identity: string,
  options: NonNullable<Parameters<typeof createServerRenderSession>[1]> = {},
  deferDataBindingBootstrap = false,
): ServerRenderSession | DeferredOwnedServerRenderSession {
  if (!identity) throw new RenderFault("resume-identity", "A server response requires an identity");

  const nativeRequest = physical.nativeRequest;
  const nativeExecution = physical.nativeExecution;
  const requestExecutionContext = options.requestExecutionContext;
  const executionContext = options.executionContext;

  if (requestExecutionContext !== undefined && executionContext !== undefined)
    throw new TypeError("A server session binds one request or execution context");

  if (nativeRequest) {
    if (requestExecutionContext === undefined)
      throw new TypeError("A native request session requires its issued execution context");

    assertServerRequestExecutionContext(requestExecutionContext, nativeRequest);

    if (executionContext !== undefined)
      throw new TypeError("A request session cannot bind an execution context");
  } else if (requestExecutionContext !== undefined) {
    throw new TypeError("A request execution context cannot bind to a non-request session");
  }

  if (nativeExecution) {
    if (executionContext === undefined)
      throw new TypeError("A native execution session requires its issued execution context");

    assertServerExecutionContext(executionContext, nativeExecution);
  } else if (executionContext !== undefined) {
    throw new TypeError("An execution context cannot bind to a non-execution session");
  }

  const progressivePolicy =
    options.progressive === undefined
      ? undefined
      : captureResolvedProgressivePolicy(options.progressive);
  const progressiveLimit = progressivePolicy?.maxBoundaryCount;
  const completeLimit = options.maxBoundaryCount;

  if (
    progressiveLimit !== undefined &&
    completeLimit !== undefined &&
    progressiveLimit !== completeLimit
  )
    throw new RenderFault(
      "server-progressive-limit",
      "Complete and progressive boundary limits must match",
    );

  const maxBoundaryCount = progressiveLimit ?? completeLimit;

  if (
    maxBoundaryCount !== undefined &&
    (!Number.isSafeInteger(maxBoundaryCount) || maxBoundaryCount <= 0)
  )
    throw new RenderFault(
      "server-progressive-limit",
      "A boundary limit must be a finite positive safe integer",
    );

  let apiScope: RequestApiScope | undefined;

  const context = {
    target: "server",
    get requestApiScope() {
      return apiScope;
    },
    get document(): never {
      return unavailableDOM();
    },
    get container(): never {
      return unavailableDOM();
    },
    onError: (error: unknown): void => {
      throw error;
    },
    warn: (_message: string): void => undefined,
    scheduler: undefined as unknown as Scheduler,
    nextGeneration: 0,
  } satisfies RuntimeContext;

  physical.bindContext(context);

  const owner = new Owner(context, null, "root");

  if (requestExecutionContext !== undefined) {
    if (!nativeRequest)
      throw new TypeError("A request execution context requires its native reservation");

    bindServerRequestExecutionOwner(requestExecutionContext, nativeRequest, owner);
  } else if (executionContext !== undefined) {
    if (!nativeExecution)
      throw new TypeError("An execution context requires its native reservation");

    bindServerExecutionOwner(executionContext, nativeExecution, owner);
  }

  context.scheduler = new Scheduler(owner);
  const progressiveController = createServerProgressiveController(
    owner,
    identity,
    maxBoundaryCount,
    progressivePolicy,
  );
  const cancelProgressiveController = (reason: unknown): void => {
    try {
      progressiveController.cancel(reason);
    } catch (cleanupFailure) {
      if (!recordPhysicalOwnerCleanupFailure(owner, cleanupFailure)) throw cleanupFailure;
    }
  };
  let cancellationHookFailure: { readonly reason: unknown } | undefined;

  try {
    owner.onRelease(() => progressiveController.cancel(owner.signal.reason));
  } catch (reason) {
    cancellationHookFailure = { reason };
    cancelProgressiveController(reason);
  }

  try {
    physical.retainProgressiveControllerSettlement(progressiveController.settled);
  } catch (reason) {
    if (cancellationHookFailure) throw cancellationHookFailure.reason;

    cancelProgressiveController(reason);

    throw reason;
  }

  if (cancellationHookFailure) throw cancellationHookFailure.reason;

  const progressive: ServerProgressiveSession | undefined = progressivePolicy
    ? Object.freeze({
        source: issueProgressiveSource(progressiveController.producer!),
        settled: progressiveController.settled,
        lateEncodingSettled: progressiveController.lateEncodingSettled,
        whenShellReady: async () => {
          const current = serverSessions.get(context);

          if (!current?.rootOutputSet)
            throw new RenderFault(
              "server-progressive-shell",
              "Render the actual application before awaiting its shell",
            );

          while (true) {
            const before = reachableServerProgressiveBoundaries(owner, current.rootOutput);

            await progressiveController.waitForShellSelection(before);
            const after = reachableServerProgressiveBoundaries(owner, current.rootOutput);

            if (
              before.length !== after.length ||
              !before.every((entry, index) => entry === after[index])
            )
              continue;

            const selected = reachableServerProgressiveAsyncBoundaries(owner, current.rootOutput);

            if (selected.length === after.length) return;
          }
        },
        sealShell: () => {
          const current = serverSessions.get(context);

          if (!current?.rootOutputSet)
            throw new RenderFault(
              "server-progressive-shell",
              "Render the actual application before sealing its shell",
            );

          return progressiveController.sealShell(
            reachableServerProgressiveAsyncBoundaries(owner, current.rootOutput),
            reachableServerProgressiveErrorBoundaries(owner, current.rootOutput),
          );
        },
        cancel: (reason?: unknown) => progressiveController.cancel(reason),
      })
    : undefined;

  context.onError = options.onError ?? context.onError;
  context.warn = options.warn ?? context.warn;

  installRootProjectPolicy(owner, undefined, options.projectPolicy);

  registerDataBindingRoot(owner, "createServerRenderSession options.dataBinding");

  const state: ServerSessionState = {
    owner,
    identity,
    records: new Map(),
    effects: new Map(),
    structuralRegions: new Map(),
    nativeRanges: new Map(),
    progressiveController,
    progressive,
    progressiveEnabled: progressive !== undefined,
    dataBindingReady: false,
    rootOutput: undefined,
    rootOutputSet: false,
    renderStarted: false,
  };

  serverSessions.set(context, state);

  owner.onRelease(() => {
    state.records.clear();

    state.effects.clear();

    for (const regions of state.structuralRegions.values())
      for (const region of regions) serverStructuralRegions.delete(region.envelope);

    state.structuralRegions.clear();
    state.nativeRanges.clear();
    bufferedLayouts.delete(state);

    serverSessions.delete(context);
  });

  if (!deferDataBindingBootstrap) {
    bootstrapDataBindingRoot(owner, options.dataBinding);

    if (requestExecutionContext !== undefined) {
      if (!nativeRequest)
        throw new TypeError("A request Data identity requires its native reservation");

      const environment =
        options.dataBinding === undefined ? undefined : currentDataBindingEnvironment(context);
      const dataIdentity:
        | { readonly application: DataApplication; readonly security: DataSecurity }
        | undefined =
        environment === undefined
          ? undefined
          : {
              application: environment.application,
              security:
                environment.security === undefined
                  ? { kind: "none" }
                  : { kind: "partition", partition: environment.security },
            };

      bindServerRequestDataIdentity(requestExecutionContext, nativeRequest, owner, dataIdentity);
    } else if (executionContext !== undefined) {
      if (!nativeExecution)
        throw new TypeError("An execution Data identity requires its native reservation");

      const environment =
        options.dataBinding === undefined ? undefined : currentDataBindingEnvironment(context);
      const dataIdentity:
        | { readonly application: DataApplication; readonly security: DataSecurity }
        | undefined =
        environment === undefined
          ? undefined
          : {
              application: environment.application,
              security:
                environment.security === undefined
                  ? { kind: "none" }
                  : { kind: "partition", partition: environment.security },
            };

      bindServerExecutionDataIdentity(
        executionContext,
        nativeExecution,
        owner,
        options.dataBinding,
        dataIdentity,
      );
    }

    state.dataBindingReady = true;
  }

  const session: ServerRenderSession = {
    owner,
    identity,

    setApiScope(scope) {
      owner.assertActive();
      assertServerSessionDataBindingReady(state);

      if (apiScope)
        throw new RenderFault(
          "server-api-scope",
          "A server request API scope is already installed",
        );

      if (state.renderStarted || owner.state !== "building" || owner.children.length)
        throw new RenderFault(
          "server-api-scope",
          "A request API scope must be installed before rendering starts",
        );

      if (physical.nativeRequest) {
        if (requestExecutionContext === undefined)
          throw new TypeError("A request API scope requires its issued execution context");

        assertServerRequestExecutionOwner(requestExecutionContext, physical.nativeRequest, owner);
        bindPhysicalRequestApiScope(owner, scope);
      } else if (physical.nativeExecution) {
        if (executionContext === undefined)
          throw new TypeError("An execution API scope requires its issued execution context");

        assertServerExecutionOwner(executionContext, physical.nativeExecution, owner);
        bindPhysicalExecutionApiScope(owner, scope);
      }

      apiScope = scope;

      owner.onRelease(() => scope.dispose(owner.signal.reason));
    },

    async capture() {
      owner.assertActive();
      assertServerSessionDataBindingReady(state);
      state.renderStarted = true;
      const preparedSources = await prepareOrdinaryResumeSources(session);
      const build: OrdinaryResumeCaptureBuildState = { discardSources: preparedSources.discard };
      let pending: PreparedOrdinaryResumeCapture;

      try {
        const preparation = assertPreparedOrdinaryResumeSources(session, preparedSources);

        build.discardSources = preparation.discardFeedStages;
        pending = buildOrdinaryResumeCapture(preparation, build);
      } catch (reason) {
        return cleanupOrdinaryResumeCaptureBuild(build, reason);
      }

      let retiredJoined = false;

      try {
        pending.recheck();
        pending.commit();

        if (pending.retired) {
          retiredJoined = true;
          await pending.retired;
        }

        return pending.snapshot;
      } catch (reason) {
        const failures: unknown[] = [];

        try {
          pending.discard();
        } catch (cleanup) {
          failures.push(cleanup);
        }

        if (pending.retired && !retiredJoined) {
          retiredJoined = true;

          try {
            await pending.retired;
          } catch (cleanup) {
            failures.push(cleanup);
          }
        }

        if (failures.length)
          throw new AggregateError(
            [reason, ...failures],
            "Ordinary capture failed during cleanup",
            {
              cause: reason,
            },
          );

        throw reason;
      }
    },

    captureSync() {
      owner.assertActive();
      assertServerSessionDataBindingReady(state);
      state.renderStarted = true;
      const preparedSources = prepareOrdinaryResumeSourcesSync(session);
      const build: OrdinaryResumeCaptureBuildState = { discardSources: preparedSources.discard };
      let pending: PreparedOrdinaryResumeCapture;

      try {
        const preparation = assertPreparedOrdinaryResumeSources(session, preparedSources);

        build.discardSources = preparation.discardFeedStages;

        if (!preparation.hasMetadata && preparation.requiredSources.length === 0) {
          if (state.rootOutputSet) assertServerStructuralOutputPrepared(state.rootOutput);

          return {
            version: 1,
            identity,
            graph: encodeServerResumeGraph(
              snapshotRecords(state, false, preparation.rawInputs, preparation.bridgeValues),
              context,
            ),
          };
        }

        pending = buildOrdinaryResumeCapture(preparation, build);
      } catch (reason) {
        return cleanupOrdinaryResumeCaptureBuildSync(build, reason);
      }

      try {
        observeSynchronousOrdinaryRetirement(pending.retired);
        pending.recheck();
        pending.commit();
        return pending.snapshot;
      } catch (reason) {
        try {
          pending.discard();
        } catch (cleanup) {
          throw new AggregateError([reason, cleanup], "Synchronous capture cleanup failed", {
            cause: reason,
          });
        }

        throw reason;
      }
    },

    progressive,

    async settleBoundaries() {
      assertServerSessionDataBindingReady(state);
      await progressiveController.settleBoundaries(() => {
        const current = serverSessions.get(context);

        return current?.rootOutputSet
          ? reachableServerProgressiveBoundaries(owner, current.rootOutput)
          : [];
      });
      const current = serverSessions.get(context);

      if (!current?.rootOutputSet) return;

      const errorStates = reachableServerProgressiveErrorBoundaries(owner, current.rootOutput);

      for (const failure of progressiveController.settledBoundaryFailures())
        if (
          !failure.errorView ||
          !errorStates.some(
            (state) =>
              state.kind === "error" &&
              state.boundary === failure.errorView!.boundary &&
              state.viewOwnerId === failure.errorView!.viewOwnerId,
          )
        )
          throw failure.failure;
    },

    dispose(reason) {
      return owner.dispose(reason);
    },
  };

  serverSessionObjects.set(owner, session);

  if (deferDataBindingBootstrap) {
    let bootstrapStarted = false;

    return Object.freeze({
      session,
      async bootstrapDataBinding(
        supplyDataBinding: Parameters<DeferredOwnedServerRenderSession["bootstrapDataBinding"]>[0],
      ) {
        if (bootstrapStarted)
          throw new TypeError("A static render session consumes one Data bootstrap");

        bootstrapStarted = true;

        if (typeof supplyDataBinding !== "function")
          throw new TypeError("A static render session requires its original Data supplier");

        const dataBinding = await supplyDataBinding();

        owner.assertActive();

        await bootstrapDataBindingRoot(owner, dataBinding, "async");

        owner.assertActive();

        const environment =
          dataBinding === undefined ? undefined : currentDataBindingEnvironment(context);
        const dataIdentity:
          | { readonly application: DataApplication; readonly security: DataSecurity }
          | undefined =
          environment === undefined
            ? undefined
            : {
                application: environment.application,
                security:
                  environment.security === undefined
                    ? { kind: "none" }
                    : { kind: "partition", partition: environment.security },
              };

        if (executionContext === undefined || !nativeExecution)
          throw new TypeError("A deferred Data bootstrap requires its exact Native execution");

        bindServerExecutionDataIdentity(
          executionContext,
          nativeExecution,
          owner,
          dataBinding,
          dataIdentity,
        );
        state.dataBindingReady = true;

        return environment;
      },
    });
  }

  return session;
}

/** Execute the actual compiled server factory under the request's root lifetime. */
export function renderServerComponent<P>(
  session: ServerRenderSession,
  definition: Component<P>,
  props: CallerProps<P>,
): Rendered | Promise<Rendered> {
  session.owner.assertActive();
  const sessionState = serverSessions.get(session.owner.context);

  if (!sessionState)
    throw new RenderFault("server-render", "The session has no actual server state");

  assertServerSessionDataBindingReady(sessionState);

  installRootProjectPolicy(session.owner, definition, projectPolicyFor(session.owner));

  startServerRender(session.owner);
  const output = instantiateComponent(session.owner, prepareComponent(definition, props)).output;
  const state = serverSessions.get(session.owner.context);

  if (state) {
    const asynchronous = output && typeof output === "object" && "then" in output;

    if (state.progressiveEnabled) state.progressiveController.setRootOutput(output);

    if (!asynchronous) {
      if (!state.progressiveEnabled) state.progressiveController.setRootOutput(output);
      state.rootOutput = output;
      state.rootOutputSet = true;
    } else if (!state.progressiveEnabled) {
      return (output as Promise<Rendered>).then((resolved) => {
        state.progressiveController.setRootOutput(resolved);
        state.rootOutput = resolved;
        state.rootOutputSet = true;

        return resolved;
      });
    }
  }

  return output;
}

function startServerRender(owner: Owner): void {
  const session = serverSessions.get(owner.context);

  if (session) {
    assertServerSessionDataBindingReady(session);
    session.renderStarted = true;
  }
}

/** Address emitted native markers by response, owner occurrence and static node slot. */
export function resumeNodeKey(owner: Owner, occurrence: string): string {
  const session = serverSessions.get(owner.context);
  const identity = session?.identity ?? resumeIdentities.get(owner.context);

  if (!identity)
    throw new RenderFault("resume-identity", "A keyed node requires a response identity");

  return encodeURIComponent(JSON.stringify([identity, owner.identity, occurrence])).replace(
    /[!'()*-]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

const resumeIdentities = new WeakMap<RuntimeContext, string>();

/** @internal Associate a browser claim with the response whose markers it owns. */
export function setResumeIdentity(context: RuntimeContext, identity: string): void {
  resumeIdentities.set(context, identity);
}

function snapshotStructuralRegionRecord(
  session: ServerSessionState,
  source: ServerStructuralRegionSource,
  props: Map<object, ReturnType<typeof snapshotMappedProps>>,
  route: boolean,
): StructuralRegionResumeRecord {
  source.parent.assertActive();
  source.sourceOwner.assertActive();
  source.owner.assertActive();

  const binding = readStructuralSiteBinding(source.site, source.parent);
  const sourceRecord = session.records.get(source.sourceOwner);

  if (
    serverSessions.get(source.parent.context) !== session ||
    source.owner.parent !== source.parent ||
    binding.parent !== source.parent ||
    binding.sourceOwner !== source.sourceOwner ||
    !sourceRecord ||
    sourceRecord.componentId !== binding.componentId ||
    !binding.continuationIds.includes(sourceRecord.continuationId) ||
    !source.segments ||
    source.revision < 1
  )
    throw new RenderFault(
      "resume-structure",
      "A captured structural region has no prepared actual layout",
    );

  const items = source.items.map((item): StructuralItemResumeRecord => {
    item.owner.assertActive();

    if (!item.logicalEnvelope || !item.logicalEnvelope.key)
      throw new RenderFault(
        "resume-structure",
        "A captured structural item has no actual logical child address",
      );

    const native = readStructuralNativeItem(item.instance);

    if (item.native) {
      if (
        !native ||
        native.site !== source.site ||
        native.factorySlot !== item.native.factorySlot ||
        native.slot !== item.native.slot
      )
        throw new RenderFault(
          "resume-structure",
          "A captured native item changed its issued site or factory slot",
        );

      let transferred = props.get(item.instance.props);

      if (!transferred) {
        transferred = {
          value: readStructuralComponentInputs(item.instance, source.site, item.native.factorySlot),
          mapped: true,
        };
        props.set(item.instance.props, transferred);
      }

      return {
        keyId: item.keyId,
        ownerId: item.owner.identity,
        kind: "native",
        slot: item.native.slot,
        factorySlot: item.native.factorySlot,
        inputs: transferred.value,
        output: item.logicalEnvelope,
      };
    }

    if (native)
      throw new RenderFault(
        "resume-structure",
        "A captured component item became a native structural wrapper",
      );

    const component = session.records.get(item.owner);

    if (!component || component.owner !== item.owner.identity)
      throw new RenderFault(
        "resume-structure",
        "A captured component item lost its actual resume record",
      );

    let inputs: unknown;

    if (route) {
      const mapped = snapshotComponentInputs(item.owner, session.identity);

      if (mapped.ownerId !== item.owner.identity || mapped.componentId !== component.componentId)
        throw new RenderFault(
          "resume-structure",
          "A component item has no exact route mapped-input record",
        );

      inputs = {
        type: "route-mapped-inputs",
        id: mapped.id,
        ownerId: mapped.ownerId,
        componentId: mapped.componentId,
      };
    } else {
      let transferred = props.get(item.instance.props);

      if (!transferred) {
        transferred = snapshotMappedProps(item.instance.props);
        props.set(item.instance.props, transferred);
      }

      inputs = transferred.value;
    }

    return {
      keyId: item.keyId,
      ownerId: item.owner.identity,
      kind: "component",
      slot: item.slot,
      componentId: component.componentId,
      inputs,
      output: item.logicalEnvelope,
    };
  });

  return {
    sourceOwnerId: source.sourceOwner.identity,
    ancestry: actualOwnerAncestry(source.parent),
    parentOwnerId: source.parent.identity,
    ownerId: source.owner.identity,
    slot: source.slot,
    continuationId: sourceRecord.continuationId,
    occurrence: binding.occurrence,
    kind: binding.kind,
    output: source.projectedEnvelope ?? source.envelope,
    items: Object.freeze(items),
    segments: source.segments,
    revision: source.revision,
  };
}

/** @internal Build same-arena addenda for actual sources admitted in an earlier frame. */
export function structuralSourceAddendaForOutput(
  owner: Owner,
  selectedOwnerIds: ReadonlySet<string>,
  selectedRangeKeys: ReadonlySet<string>,
  previouslyCapturedSourceOwners: ReadonlySet<string>,
): readonly StructuralSourceAddendum[] {
  owner.assertActive();

  const session = serverSessions.get(owner.context);

  if (!session)
    throw new RenderFault(
      "resume-structure",
      "Structural source addenda require the actual server response",
    );

  assertServerSessionDataBindingReady(session);

  const result: StructuralSourceAddendum[] = [];

  for (const sourceOwnerId of previouslyCapturedSourceOwners) {
    if (!selectedOwnerIds.has(sourceOwnerId)) continue;

    const sourceOwner = [...session.records.keys()].find(
      (candidate) => candidate.identity === sourceOwnerId,
    );
    const sourceRecord = sourceOwner ? session.records.get(sourceOwner) : undefined;

    if (!sourceOwner || !sourceRecord || sourceRecord.owner !== sourceOwnerId)
      throw new RenderFault(
        "resume-structure",
        "A previously captured structural source has no active actual Owner record",
      );

    const structuralRegions = (session.structuralRegions.get(sourceOwnerId) ?? [])
      .filter(
        (source) =>
          source.revision > 0 &&
          Boolean(source.segments?.length) &&
          selectedOwnerIds.has(source.owner.identity) &&
          source.segments!.some(
            (segment) =>
              selectedRangeKeys.has(segment.key) || selectedRangeKeys.has(segment.logicalKey),
          ),
      )
      .map((source) => snapshotStructuralRegionRecord(session, source, new Map(), true));
    const nativeRanges = [...(session.nativeRanges.get(sourceOwnerId) ?? new Map()).values()]
      .filter((range) => selectedOwnerIds.has(range.ownerId) && selectedRangeKeys.has(range.key))
      .sort((left, right) => (left.key < right.key ? -1 : left.key > right.key ? 1 : 0));

    if (structuralRegions.length === 0 && nativeRanges.length === 0) continue;

    for (const region of structuralRegions)
      if (
        region.sourceOwnerId !== sourceOwnerId ||
        region.continuationId !== sourceRecord.continuationId
      )
        throw new RenderFault(
          "resume-structure",
          "A structural source addendum changed its actual source continuation",
        );

    result.push(
      Object.freeze({
        sourceOwnerId,
        componentId: sourceRecord.componentId,
        continuationId: sourceRecord.continuationId,
        structuralRegions: Object.freeze(structuralRegions),
        nativeRanges: Object.freeze(nativeRanges),
      }),
    );
  }

  result.sort((left, right) =>
    left.sourceOwnerId < right.sourceOwnerId
      ? -1
      : left.sourceOwnerId > right.sourceOwnerId
        ? 1
        : 0,
  );

  return Object.freeze(result);
}

function createComponentRecordSnapshotter(
  session: ServerSessionState,
  route = false,
  nativeSources = route,
  preparedInputs?: ReadonlyMap<PendingComponentRecord, OrdinaryResumeCaptureInputs>,
  stagedBridgeValues?: ReadonlyMap<ResumeBindingBridge, StagedResumeBridgeValue>,
  selectedOwnerIds?: ReadonlySet<string>,
): (
  record: PendingComponentRecord,
  selectedOwnerIds?: ReadonlySet<string>,
  selectedNativeRangeKeys?: ReadonlySet<string>,
) => ComponentResumeRecord {
  const states = new Map<
    Function,
    { readonly owner: string; readonly site: string; readonly value: unknown }
  >();
  const props = new Map<object, ReturnType<typeof snapshotMappedProps>>();
  const bindings = new Map<Function, { readonly owner: string; readonly optional: boolean }>();
  const bridgeIds = new WeakMap<
    ResumeBindingBridge,
    { readonly id: string; readonly owner: Owner }
  >();
  let nextBridgeId = 0;

  const sameMetadataValue = (existing: ResumeCapture, captured: ResumeCapture): boolean => {
    if (Object.is(existing.value, captured.value)) return true;

    if (
      route ||
      existing.kind !== "props" ||
      !existing.mappedProps ||
      captured.kind !== "value" ||
      existing.sourceUseAlias !== undefined ||
      captured.sourceUseAlias !== undefined
    )
      return false;

    const value = captured.value;

    if ((typeof value !== "object" || value === null) && typeof value !== "function") return false;

    const transferred = props.get(value);

    return transferred?.mapped === true && Object.is(existing.value, transferred.value);
  };

  const normalizeChannelCapture = (
    captureOwner: Owner,
    capture: ResumeCapture,
    value: unknown,
    id: string,
    useNativeSources: boolean,
    bridge?: { readonly token: object; readonly mutable: boolean },
  ): ResumeCapture => {
    const source = readActualResumeSourceOrNative(captureOwner, value);

    if (
      !useNativeSources ||
      capture.kind !== "value" ||
      !source ||
      source.owner !== captureOwner ||
      source.use.id !== capture.sourceUseId ||
      source.use.component !== capture.sourceComponentId ||
      source.actual !== value ||
      (capture.sourceOwnerId !== undefined && capture.sourceOwnerId !== captureOwner.identity) ||
      (capture.sourceConsumerOwnerId !== undefined &&
        capture.sourceConsumerOwnerId !== captureOwner.identity)
    )
      throw new RenderFault("resume-source", "The Channel capture lost its original checked use");

    checkedChannelPreparation(source);
    const result: ResumeCapture = {
      id,
      ...(capture.bindingId === undefined ? {} : { bindingId: capture.bindingId }),
      kind: "value",
      value: undefined,
      sourceKind: "channel",
      sourceUseAlias: "channel",
      sourceOwnerId: captureOwner.identity,
      sourceConsumerOwnerId: captureOwner.identity,
      sourceUseId: source.use.id,
      sourceComponentId: source.use.component,
      ...(bridge
        ? { bridgeToken: bridge.token, bridgeMutable: bridge.mutable }
        : capture.bridgeToken === undefined
          ? {}
          : { bridgeToken: capture.bridgeToken, bridgeMutable: capture.bridgeMutable === true }),
    };

    capturedChannels.set(result, source);

    return result;
  };

  const normalizeBaseFeedCapture = (
    captureOwner: Owner,
    capture: ResumeCapture,
    value: unknown,
    id: string,
    useNativeSources: boolean,
    bridgeReceipt?: { readonly token: object; readonly mutable: boolean },
  ): ResumeCapture => {
    if (
      !useNativeSources ||
      capture.kind !== "value" ||
      capture.sourceUseAlias !== "base-feed" ||
      typeof capture.sourceUseId !== "string" ||
      !capture.sourceUseId ||
      typeof capture.sourceComponentId !== "string" ||
      !capture.sourceComponentId ||
      value === null ||
      (typeof value !== "object" && typeof value !== "function")
    )
      throw new RenderFault(
        "resume-source",
        "A base Feed capture has no actual checked source identity",
      );

    const source = resumeSources.get(value as object);
    const feed = source?.feed
      ? readActualFeedPreparation(source.owner, source.actual, source.use)
      : undefined;

    if (
      !source ||
      !feed ||
      source.owner !== captureOwner ||
      source.use.kind !== "feed" ||
      source.use.id !== capture.sourceUseId ||
      source.use.component !== capture.sourceComponentId ||
      source.actual !== value ||
      feed.view !== value ||
      feed.checkedUse !== source.use ||
      feed.receipt !== source.feed?.receipt ||
      feed.facts !== source.feed.facts ||
      feed.facts.owner !== source.owner ||
      feed.baseGroup.baseView !== value ||
      (capture.sourceOwnerId !== undefined && capture.sourceOwnerId !== source.owner.identity) ||
      (capture.sourceConsumerOwnerId !== undefined &&
        capture.sourceConsumerOwnerId !== captureOwner.identity)
    )
      throw new RenderFault(
        "resume-source",
        "A base Feed capture lost its exact same-Owner Data source",
      );

    feed.recheck();
    assertProducerFeedProjectionGroupCoverage(source.owner, source, feed, true, true);
    const captured: ResumeCapture = {
      id,
      ...(capture.bindingId === undefined ? {} : { bindingId: capture.bindingId }),
      kind: "value",
      value: undefined,
      sourceUseId: source.use.id,
      sourceComponentId: source.use.component,
      sourceUseAlias: "base-feed",
      sourceOwnerId: source.owner.identity,
      sourceConsumerOwnerId: captureOwner.identity,
      sourceKind: "feed",
      ...(bridgeReceipt
        ? { bridgeToken: bridgeReceipt.token, bridgeMutable: bridgeReceipt.mutable }
        : capture.bridgeToken === undefined
          ? {}
          : { bridgeToken: capture.bridgeToken, bridgeMutable: capture.bridgeMutable === true }),
    };

    sourceBackedFeedCaptures.set(captured, source);
    return captured;
  };

  const normalizeProjectedFeedCapture = (
    captureOwner: Owner,
    capture: ResumeCapture,
    value: unknown,
    id: string,
    useNativeSources: boolean,
    bridgeReceipt?: { readonly token: object; readonly mutable: boolean },
  ): ResumeCapture => {
    if (
      !useNativeSources ||
      capture.kind !== "value" ||
      capture.sourceUseAlias !== "projected-feed" ||
      typeof capture.sourceUseId !== "string" ||
      !capture.sourceUseId ||
      typeof capture.sourceComponentId !== "string" ||
      !capture.sourceComponentId ||
      value === null ||
      (typeof value !== "object" && typeof value !== "function")
    )
      throw new RenderFault(
        "resume-source",
        "A projected Feed capture has no actual checked source identity",
      );

    const source = resumeSources.get(value as object);

    if (
      !source ||
      source.owner !== captureOwner ||
      source.use.kind !== "feed" ||
      source.use.id !== capture.sourceUseId ||
      source.use.component !== capture.sourceComponentId ||
      source.actual !== value
    )
      throw new RenderFault(
        "resume-source",
        "A projected Feed capture lost its exact checked source",
      );

    const joined = readPerformedFeedProjectionCall(source.owner, source.actual, true, true);

    if (
      joined.source !== source ||
      joined.feed.view !== value ||
      joined.baseSource.owner !== source.owner ||
      joined.feed.baseGroup.baseView === joined.feed.view ||
      (capture.sourceOwnerId !== undefined && capture.sourceOwnerId !== source.owner.identity) ||
      (capture.sourceConsumerOwnerId !== undefined &&
        capture.sourceConsumerOwnerId !== captureOwner.identity)
    )
      throw new RenderFault(
        "resume-source",
        "A projected Feed capture lost its same-Owner Data projection",
      );

    assertProducerFeedProjectionGroupCoverage(
      source.owner,
      joined.baseSource,
      joined.baseFeed,
      true,
      true,
    );
    const captured: ResumeCapture = {
      id,
      ...(capture.bindingId === undefined ? {} : { bindingId: capture.bindingId }),
      kind: "value",
      value: undefined,
      sourceUseId: source.use.id,
      sourceComponentId: source.use.component,
      sourceUseAlias: "projected-feed",
      sourceOwnerId: source.owner.identity,
      sourceConsumerOwnerId: captureOwner.identity,
      sourceKind: "feed",
      ...(bridgeReceipt
        ? { bridgeToken: bridgeReceipt.token, bridgeMutable: bridgeReceipt.mutable }
        : capture.bridgeToken === undefined
          ? {}
          : { bridgeToken: capture.bridgeToken, bridgeMutable: capture.bridgeMutable === true }),
    };

    sourceBackedFeedCaptures.set(captured, source);
    return captured;
  };

  const captures = (
    values: readonly ResumeCapture[],
    useNativeSources: boolean,
    captureOwner: Owner,
  ): readonly ResumeCapture[] =>
    values.map((original) => {
      if (original.dormantMutation !== undefined) {
        recheckDormantMutationCapture(captureOwner, original);

        return original;
      }

      let capture = original;

      if (original.bridge) {
        const bridge = resumeBindingBridges.get(original.bridge);

        if (!bridge || !original.bindingId || serverSessions.get(bridge.owner.context) !== session)
          throw new RenderFault("resume-capture", "A lexical bridge belongs to another response");

        bridge.owner.assertActive();
        let identity = bridgeIds.get(original.bridge);

        if (!identity) {
          identity = { id: "hesperia:lexical:" + nextBridgeId++, owner: bridge.owner };
          bridgeIds.set(original.bridge, identity);
        }

        if (
          identity.owner !== bridge.owner ||
          values.some((entry) => entry !== original && entry.id === identity!.id)
        )
          throw new RenderFault("resume-capture", "A lexical bridge capture identity conflicts");

        const staged = stagedBridgeValues?.get(original.bridge);

        if (
          stagedBridgeValues &&
          (!staged ||
            staged.bridge !== original.bridge ||
            staged.owner !== bridge.owner ||
            staged.token !== bridge.token)
        )
          throw new RenderFault("resume-capture", "A lexical bridge lost its prepared value");

        const value = staged ? staged.value : bridge.read();

        if (original.sourceUseAlias === "awaited")
          return normalizeAwaitedQueryCapture(bridge.owner, original, value, route, identity.id, {
            token: bridge.token,
            mutable: bridge.write !== undefined,
          });

        if (original.sourceUseAlias === "channel")
          return normalizeChannelCapture(
            captureOwner,
            original,
            value,
            identity.id,
            useNativeSources,
            {
              token: bridge.token,
              mutable: bridge.write !== undefined,
            },
          );

        if (!route && original.sourceUseAlias === "base-feed")
          return normalizeBaseFeedCapture(
            captureOwner,
            original,
            value,
            identity.id,
            useNativeSources,
            {
              token: bridge.token,
              mutable: bridge.write !== undefined,
            },
          );

        if (!route && original.sourceUseAlias === "projected-feed")
          return normalizeProjectedFeedCapture(
            captureOwner,
            original,
            value,
            identity.id,
            useNativeSources,
            {
              token: bridge.token,
              mutable: bridge.write !== undefined,
            },
          );

        const source =
          useNativeSources &&
          !(
            route &&
            (original.sourceUseAlias === "base-feed" ||
              original.sourceUseAlias === "projected-feed")
          )
            ? readActualResumeSourceOrNative(bridge.owner, value)
            : undefined;

        if (source) {
          if (
            !source.reactive ||
            (value !== source.actual && value !== source.reactive.source) ||
            (source.use.kind !== "state" && source.use.kind !== "derived") ||
            !source.use.component ||
            source.owner !== bridge.owner
          )
            throw new RenderFault(
              "resume-capture",
              "A lexical source bridge has no exact reactive construction",
            );

          const captured: ResumeCapture = {
            id: identity.id,
            bindingId: original.bindingId,
            kind: original.kind,
            value: undefined,
            sourceSlot: "",
            sourceUseId: source.use.id,
            sourceComponentId: source.use.component,
            sourceKind: source.use.kind,
            sourceProjection: value === source.actual ? "accessor" : "native",
            bridgeToken: bridge.token,
            bridgeMutable: bridge.write !== undefined,
          };

          sourceBackedCaptures.set(captured, source);
          return captured;
        }

        capture = {
          id: identity.id,
          bindingId: original.bindingId,
          kind: original.kind,
          value,
          ...(useNativeSources
            ? { bridgeToken: bridge.token, bridgeMutable: bridge.write !== undefined }
            : {}),
        };
      }

      if (capture.sourceUseAlias === "awaited")
        return normalizeAwaitedQueryCapture(captureOwner, capture, capture.value, route);

      if (capture.sourceUseAlias === "channel")
        return normalizeChannelCapture(
          captureOwner,
          capture,
          capture.value,
          capture.id,
          useNativeSources,
        );

      if (!route && capture.sourceUseAlias === "base-feed")
        return normalizeBaseFeedCapture(
          captureOwner,
          capture,
          capture.value,
          capture.id,
          useNativeSources,
        );

      if (!route && capture.sourceUseAlias === "projected-feed")
        return normalizeProjectedFeedCapture(
          captureOwner,
          capture,
          capture.value,
          capture.id,
          useNativeSources,
        );

      if (
        route &&
        (capture.sourceUseAlias === "base-feed" || capture.sourceUseAlias === "projected-feed")
      ) {
        capture = {
          id: capture.id,
          kind: capture.kind,
          value: capture.value,
          ...(capture.bindingId === undefined ? {} : { bindingId: capture.bindingId }),
          ...(capture.bridgeToken === undefined
            ? {}
            : {
                bridgeToken: capture.bridgeToken,
                bridgeMutable: capture.bridgeMutable === true,
              }),
        };
      }

      if (
        !route &&
        useNativeSources &&
        capture.value !== undefined &&
        (typeof capture.value === "object" || typeof capture.value === "function") &&
        capture.value !== null &&
        resumeSources.get(capture.value as object)?.feed &&
        capture.sourceUseAlias !== "base-feed" &&
        capture.sourceUseAlias !== "projected-feed"
      )
        throw new RenderFault(
          "resume-source",
          "An ordinary Feed capture has no checked Feed source marker",
        );

      if (capture.kind === "props") {
        if (route) return capture;

        const value = capture.value;

        if ((typeof value !== "object" || value === null) && typeof value !== "function")
          return capture;

        if (!props.has(value)) props.set(value, snapshotMappedProps(value));

        const transferred = props.get(value)!;

        return {
          ...capture,
          value: transferred.value,
          ...(transferred.mapped ? { mappedProps: true as const } : {}),
        };
      }

      if (capture.kind !== "state") {
        if (route) return capture;

        if (typeof capture.value !== "function") return capture;

        const origin = bindingResumeOrigin(capture.value);

        if (!origin) return capture;

        if (serverSessions.get(origin.owner.context) !== session)
          throw new RenderFault("resume-binding", "A binding belongs to another server response");

        origin.owner.assertActive();

        const binding: { readonly owner: string; readonly optional: boolean } = bindings.get(
          capture.value,
        ) ?? {
          owner: origin.owner.identity,
          optional: origin.optional,
        };

        bindings.set(capture.value, binding);

        return { ...capture, binding: true, value: binding };
      }

      if (route && readActualResumeSource(sessionOwnerContext(session), capture.value))
        return capture;

      if (typeof capture.value !== "function")
        throw new RenderFault(
          "resume-state",
          "A generated state capture requires its live accessor",
        );

      let state = states.get(capture.value);

      if (!state) {
        const origin = stateOrigins.get(capture.value);

        if (!origin || serverSessions.get(origin.owner.context) !== session)
          throw new RenderFault("resume-state", "A state capture has no recorded creating owner");

        origin.owner.assertActive();

        state = {
          owner: origin.owner.identity,
          site: origin.site,
          value: (capture.value as () => unknown)(),
        };

        states.set(capture.value, state);
      }

      return { ...capture, value: state };
    });

  return (record, recordOwnerIds = selectedOwnerIds, selectedRangeKeys) => {
    const actual = [...session.records].find(([, pending]) => pending === record)?.[0];

    if (!actual || actual.identity !== record.owner || actual.context !== session.owner.context)
      throw new RenderFault(
        "metadata-source",
        "Metadata capture requires its actual component Owner",
      );

    const useNativeSources = nativeSources;
    const inputs = preparedInputs?.get(record);
    const ordinary = captures(inputs?.captures ?? record.captures(), useNativeSources, actual);
    const extra: ResumeCapture[] = [];
    const rows: MetadataResumeSnapshotRow[] = [];
    const bySource = new Map<object, MetadataResumeSnapshotRow>();

    const pendingSources = new Map<object, PendingSourceBackedCapture>();
    const pendingChannels = new Map<object, ActualResumeSource>();
    const pendingFeedSources = new Map<object, ActualResumeSource>();
    const trackPendingSource = (
      source: ActualResumeSource,
      capture?: ResumeCapture,
      binding?: {
        readonly bindingId: string;
        readonly captureId: string;
        sourceSlot?: string;
        sourceProjection?: "accessor" | "native";
      },
    ): void => {
      if (source.owner !== actual)
        throw new RenderFault("resume-source", "A source capture belongs to another Owner");

      let pending = pendingSources.get(source.actual);

      if (!pending) {
        pending = { source, captures: new Set(), bindings: new Set() };
        pendingSources.set(source.actual, pending);
      }

      if (pending.source !== source)
        throw new RenderFault("resume-source", "A captured source changed its checked identity");

      if (capture) pending.captures.add(capture);
      if (binding) pending.bindings.add(binding);
    };
    const trackSourceCapture = (
      capture: ResumeCapture,
      binding?: {
        readonly bindingId: string;
        readonly captureId: string;
        sourceSlot?: string;
        sourceProjection?: "accessor" | "native";
      },
    ): void => {
      const source = sourceBackedCaptures.get(capture);

      if (source) trackPendingSource(source, capture, binding);
    };
    const validateFeedProjectionBindings = (performed: PerformedFeedProjectionCall): void => {
      if (!performed.bindings)
        throw new RenderFault(
          "resume-capture",
          "A performed Feed projection has no retained bridge recipe",
        );

      for (const binding of performed.bindings) {
        const issued = resumeBindingBridges.get(binding.bridge);
        const identity = bridgeIds.get(binding.bridge);

        if (
          !issued ||
          issued.owner !== actual ||
          !identity ||
          identity.owner !== actual ||
          !binding.bindingId
        )
          throw new RenderFault(
            "resume-capture",
            "A Feed projection binding lost its same-Owner lexical bridge",
          );

        const rows = [...ordinary, ...extra].filter(
          (capture) => capture.id === identity.id && capture.bindingId === binding.bindingId,
        );

        if (
          rows.length !== 1 ||
          rows[0]!.bridgeToken !== issued.token ||
          rows[0]!.bridgeMutable !== (issued.write !== undefined)
        )
          throw new RenderFault(
            "resume-capture",
            "A Feed projection binding has no exact response capture row",
          );
      }
    };

    const trackFeedSource = (source: ActualResumeSource): void => {
      if (
        route ||
        source.owner !== actual ||
        source.use.kind !== "feed" ||
        source.actual === null ||
        (typeof source.actual !== "object" && typeof source.actual !== "function") ||
        !source.feed
      )
        throw new RenderFault(
          "resume-source",
          "A Feed source has no exact ordinary component Owner",
        );

      const feed = readActualFeedPreparation(source.owner, source.actual, source.use);

      if (
        !feed ||
        feed.receipt !== source.feed.receipt ||
        feed.facts !== source.feed.facts ||
        feed.view !== source.actual ||
        feed.checkedUse !== source.use ||
        feed.facts.owner !== source.owner
      )
        throw new RenderFault("resume-source", "A Feed capture has no exact actual Data source");

      if (feed.view !== feed.baseGroup.baseView) {
        const joined = readPerformedFeedProjectionCall(source.owner, source.actual, true, true);

        validateFeedProjectionBindings(joined.performed);
        const previousBase = pendingFeedSources.get(joined.baseSource.actual);

        if (previousBase && previousBase !== joined.baseSource)
          throw new RenderFault("resume-source", "A projected Feed changed its actual base source");

        pendingFeedSources.set(joined.baseSource.actual, joined.baseSource);
        assertProducerFeedProjectionGroupCoverage(
          source.owner,
          joined.baseSource,
          joined.baseFeed,
          true,
          true,
        );

        for (const projection of joined.baseFeed.baseGroup.projections) {
          if (projection.checkedUse === undefined) continue;
          const projectedSource = resumeSources.get(projection.view);

          if (!projectedSource)
            throw new RenderFault(
              "resume-source",
              "A checked Feed projection has no retained source",
            );

          validateFeedProjectionBindings(
            readPerformedFeedProjectionCall(source.owner, projectedSource.actual, true, true)
              .performed,
          );
        }
      } else {
        assertProducerFeedProjectionGroupCoverage(source.owner, source, feed, true, true);

        for (const projection of feed.baseGroup.projections) {
          if (projection.checkedUse === undefined) continue;
          const projectedSource = resumeSources.get(projection.view);

          if (!projectedSource)
            throw new RenderFault(
              "resume-source",
              "A checked Feed projection has no retained source",
            );

          validateFeedProjectionBindings(
            readPerformedFeedProjectionCall(source.owner, projectedSource.actual, true, true)
              .performed,
          );
        }
      }

      const previous = pendingFeedSources.get(source.actual);

      if (previous && previous !== source)
        throw new RenderFault("resume-source", "A Feed view changed its checked source identity");

      feed.recheck();
      pendingFeedSources.set(source.actual, source);
    };
    const trackFeedSourceCapture = (capture: ResumeCapture): void => {
      const source = sourceBackedFeedCaptures.get(capture);

      if (source) trackFeedSource(source);
    };

    if (useNativeSources) {
      for (const capture of ordinary) {
        trackSourceCapture(capture);
        const channel = capturedChannels.get(capture);

        if (channel) pendingChannels.set(channel.actual, channel);

        if (!route) trackFeedSourceCapture(capture);
      }

      const selectedRoots = inputs?.sourceRoots ?? (route ? (record.sourceRoots?.() ?? []) : []);

      if (route) routeRootsByRecord.set(record, selectedRoots);

      for (const root of selectedRoots) {
        const source = readActualResumeSource(actual.context, root.source);

        if (source?.use.kind === "channel") {
          if (source.use !== root.use || source.owner !== actual || source.actual !== root.source)
            throw new RenderFault("resume-source", "A Channel root changed its checked identity");

          pendingChannels.set(source.actual, source);
        } else if (!route && source?.use.kind === "feed") {
          if (source.use !== root.use || source.owner !== actual || source.actual !== root.source)
            throw new RenderFault(
              "resume-source",
              "A Feed source root changed its actual checked identity",
            );

          trackFeedSource(source);
        } else if (source?.use.kind === "state") {
          const receipt = source.reactive;

          if (
            source.use !== root.use ||
            source.owner !== actual ||
            source.owner.context !== actual.context ||
            source.actual !== root.source ||
            !receipt ||
            receipt.kind !== "state" ||
            readActualReactiveConstruction(actual, source.actual) !== receipt ||
            !readActualReactiveConstructionLedger(actual).includes(receipt)
          )
            throw new RenderFault(
              "resume-source",
              "A State source root changed its actual checked construction",
            );

          trackPendingSource(source);
        }
      }
    }

    if (useNativeSources) {
      const ids = new Set(ordinary.map((capture) => capture.id));

      for (const source of ownerPerformedResumeSources.get(actual) ?? []) {
        if (!performedMetadataResumeCalls.has(source.actual)) continue;

        const performed = readPerformedMetadataResumeCall(actual, source.actual);
        const registration = performed.call.registration;
        const callInput = performed.call.input;
        const input =
          callInput.kind === "fixed"
            ? (() => {
                const captureId = "hesperia:metadata-input:" + registration.rank;

                if (ids.has(captureId))
                  throw new RenderFault(
                    "metadata-source",
                    "A fixed metadata capture identity conflicts",
                  );

                ids.add(captureId);
                extra.push({ id: captureId, kind: "value", value: callInput.value });
                return { kind: "fixed" as const, captureId };
              })()
            : { kind: "reader" as const };
        const observedBindings: MetadataSnapshotBindingObservation[] = [];
        const bindingRows = performed.bindings.map(
          ({ bindingId, bridge, sourceUseId, sourceComponentId, sourceUseAlias }) => {
            const provenance =
              sourceUseAlias === "awaited" ||
              sourceUseAlias === "channel" ||
              sourceUseAlias === "base-feed" ||
              sourceUseAlias === "projected-feed"
                ? {
                    sourceUseId: sourceUseId!,
                    sourceComponentId: sourceComponentId!,
                    sourceUseAlias,
                  }
                : undefined;
            const captured = captures(
              [captureResumeBinding(actual, bindingId, bridge, "value", provenance)],
              useNativeSources,
              actual,
            )[0]!;
            const existing = [...ordinary, ...extra].find((entry) => entry.id === captured.id);

            const capturedSource = sourceBackedCaptures.get(captured);
            const capturedFeedSource = sourceBackedFeedCaptures.get(captured);
            const channelSource = capturedChannels.get(captured);

            if (existing) {
              let conflict: string | undefined;

              if (existing.bindingId !== bindingId) conflict = "binding";
              else if (existing.bridgeToken !== captured.bridgeToken) conflict = "token";
              else if (existing.bridgeMutable !== captured.bridgeMutable) conflict = "mutability";
              else if (existing.sourceProjection !== captured.sourceProjection)
                conflict = "projection";
              else if (sourceBackedCaptures.get(existing) !== capturedSource) conflict = "reactive";
              else if (sourceBackedFeedCaptures.get(existing) !== capturedFeedSource)
                conflict = "feed";
              else if (capturedChannels.get(existing) !== channelSource) conflict = "channel";
              else if (!sameAwaitedQueryCapture(existing, captured)) conflict = "awaited";
              else if (!sameMetadataValue(existing, captured)) conflict = "value";

              if (conflict)
                throw new RenderFault(
                  "metadata-source",
                  `A lexical bridge capture identity or value conflicts (${conflict})`,
                );
            }

            if (!existing) {
              ids.add(captured.id);
              extra.push(captured);
            }

            const binding: MetadataResumeSnapshotBinding = {
              bindingId,
              captureId: captured.id,
              ...(capturedSource
                ? { sourceSlot: "", sourceProjection: captured.sourceProjection! }
                : {}),
              ...(channelSource || (!route && capturedFeedSource)
                ? {
                    sourceUseAlias: captured.sourceUseAlias as
                      | "base-feed"
                      | "projected-feed"
                      | "channel",
                    sourceOwnerId: captured.sourceOwnerId!,
                    sourceConsumerOwnerId: captured.sourceConsumerOwnerId!,
                    sourceUseId: captured.sourceUseId!,
                    sourceComponentId: captured.sourceComponentId!,
                  }
                : {}),
            };

            if (capturedSource) trackSourceCapture(existing ?? captured, binding);
            if (capturedFeedSource) trackFeedSource(capturedFeedSource);
            if (channelSource) pendingChannels.set(channelSource.actual, channelSource);
            observedBindings.push({
              bindingId,
              bridge,
              value:
                channelSource?.actual ??
                capturedFeedSource?.actual ??
                (capturedSource
                  ? captured.sourceProjection === "native"
                    ? capturedSource.reactive!.source
                    : capturedSource.actual
                  : (capturedAwaitedQueryAliases.get(captured)?.accessor ?? captured.value)),
              ...(channelSource ? { channelSource } : {}),
              ...(capturedFeedSource ? { feedSource: capturedFeedSource } : {}),
            });
            return binding;
          },
        );
        const row: MetadataResumeSnapshotRow = {
          occurrence: registration.occurrence,
          rank: registration.rank,
          nativeSlot: "",
          input,
          bindings: bindingRows,
        };

        if (bySource.has(source.actual))
          throw new RenderFault(
            "metadata-source",
            "A performed metadata source was captured twice",
          );

        bySource.set(source.actual, row);
        metadataSnapshotBindings.set(row, observedBindings);
        rows.push(row);
      }
    }

    if (rows.length) {
      if (ordinary.some((capture) => capture.id === "hesperia:metadata-calls"))
        throw new RenderFault("metadata-source", "The metadata call capture identity conflicts");

      metadataResumeSnapshots.set(record, bySource);
      extra.push({ id: "hesperia:metadata-calls", kind: "value", value: rows });
    } else metadataResumeSnapshots.delete(record);

    const effects = record.effects.map((effect) => ({
      ...effect,
      owner: record.owner,
      captures: captures(
        inputs?.effects.get(effect) ?? effect.captures(),
        useNativeSources,
        actual,
      ),
    }));

    if (useNativeSources)
      for (const effect of effects)
        for (const capture of effect.captures) {
          trackSourceCapture(capture);
          const channel = capturedChannels.get(capture);

          if (channel) pendingChannels.set(channel.actual, channel);

          if (!route) trackFeedSourceCapture(capture);
        }

    const derivedBindingsBySource = new Map<
      object,
      {
        readonly rows: {
          readonly bindingId: string;
          readonly captureId: string;
          sourceSlot?: string;
          sourceProjection?: "accessor" | "native";
        }[];
        readonly observed: {
          readonly bindingId: string;
          readonly bridge: ResumeBindingBridge;
          readonly value: unknown;
        }[];
      }
    >();

    if (useNativeSources) {
      const ids = new Set([...ordinary, ...extra].map((capture) => capture.id));

      for (const pending of pendingSources.values()) {
        if (pending.source.use.kind !== "derived") continue;
        const performed = readPerformedDerivedResumeCall(actual, pending.source.actual);

        if (performed.source !== pending.source)
          throw new RenderFault(
            "resume-source",
            "A Derived capture changed its actual construction",
          );

        const observed: { bindingId: string; bridge: ResumeBindingBridge; value: unknown }[] = [];
        const bindings = performed.bindings.map(
          ({ bindingId, bridge, sourceUseId, sourceComponentId, sourceUseAlias }) => {
            if (sourceUseAlias === "base-feed" || sourceUseAlias === "projected-feed")
              throw new RenderFault(
                "resume-source",
                "A Feed alias in a Derived closure has no source-slot mapping",
              );

            const provenance =
              sourceUseAlias === "awaited"
                ? {
                    sourceUseId: sourceUseId!,
                    sourceComponentId: sourceComponentId!,
                    sourceUseAlias,
                  }
                : undefined;
            const captured = captures(
              [captureResumeBinding(actual, bindingId, bridge, "value", provenance)],
              useNativeSources,
              actual,
            )[0]!;
            const existing = [...ordinary, ...extra].find((entry) => entry.id === captured.id);
            const capturedSource = sourceBackedCaptures.get(captured);

            if (
              existing &&
              (existing.bindingId !== bindingId ||
                existing.bridgeToken !== captured.bridgeToken ||
                existing.bridgeMutable !== captured.bridgeMutable ||
                existing.sourceProjection !== captured.sourceProjection ||
                sourceBackedCaptures.get(existing) !== capturedSource ||
                !sameAwaitedQueryCapture(existing, captured) ||
                !Object.is(existing.value, captured.value))
            )
              throw new RenderFault(
                "resume-source",
                "A Derived binding capture identity or value conflicts",
              );

            if (!existing) {
              if (ids.has(captured.id))
                throw new RenderFault(
                  "resume-source",
                  "A Derived binding capture identity conflicts",
                );

              ids.add(captured.id);
              extra.push(captured);
            }

            const binding: {
              readonly bindingId: string;
              readonly captureId: string;
              sourceSlot?: string;
              sourceProjection?: "accessor" | "native";
            } = {
              bindingId,
              captureId: captured.id,
              ...(capturedSource
                ? { sourceSlot: "", sourceProjection: captured.sourceProjection! }
                : {}),
            };

            if (capturedSource) trackSourceCapture(existing ?? captured, binding);
            observed.push({
              bindingId,
              bridge,
              value: capturedSource
                ? captured.sourceProjection === "native"
                  ? capturedSource.reactive!.source
                  : capturedSource.actual
                : (capturedAwaitedQueryAliases.get(captured)?.accessor ?? captured.value),
            });
            return binding;
          },
        );

        derivedBindingsBySource.set(pending.source.actual, { rows: bindings, observed });
      }
    }

    const sourceRows: SourceCallSnapshotRow[] = [];
    const streamEvents: {
      readonly source: ActualResumeSource;
      readonly row: SourceCallSnapshotRow;
      readonly attempt: ReturnType<typeof readActualCheckedResumeSourceCalls>[number];
    }[] = [];
    const checkedCalls =
      useNativeSources &&
      (pendingSources.size || pendingFeedSources.size || pendingChannels.size || rows.length)
        ? readActualCheckedResumeSourceCalls(actual)
        : [];

    if (pendingSources.size) {
      const ledger = readActualReactiveConstructionLedger(actual);
      const ordered = [...pendingSources.values()].sort(
        (left, right) =>
          ledger.indexOf(left.source.reactive!) - ledger.indexOf(right.source.reactive!),
      );

      for (const pending of ordered) {
        const receipt = pending.source.reactive;
        const attempts = checkedCalls.filter(
          (call) =>
            call.source === pending.source &&
            call.use === pending.source.use &&
            call.completed !== undefined &&
            !call.failure,
        );

        if (attempts.length !== 1 || attempts[0]!.parentEntered !== undefined)
          throw new RenderFault(
            "resume-source",
            "A nested or ambiguous source call requires exact reconstruction order",
          );

        for (const [metadataSource, metadataRow] of bySource) {
          const bindings = metadataSnapshotBindings.get(metadataRow) ?? [];

          if (
            !bindings.some(
              (binding) =>
                binding.value === pending.source.actual ||
                binding.value === pending.source.reactive?.source,
            )
          )
            continue;

          const metadataAttempts = checkedCalls.filter(
            (call) =>
              call.source?.actual === metadataSource &&
              call.completed !== undefined &&
              !call.failure,
          );

          if (
            metadataAttempts.length !== 1 ||
            attempts[0]!.completed! >= metadataAttempts[0]!.entered
          )
            throw new RenderFault(
              "metadata-source",
              "A metadata dependency requires its actual construction order",
            );
        }

        for (const [derivedSource, captured] of derivedBindingsBySource) {
          if (
            !captured.observed.some(
              (binding) =>
                binding.value === pending.source.actual ||
                binding.value === pending.source.reactive?.source,
            )
          )
            continue;

          const derivedAttempts = checkedCalls.filter(
            (call) =>
              call.source?.actual === derivedSource &&
              call.completed !== undefined &&
              !call.failure,
          );

          if (
            derivedAttempts.length !== 1 ||
            attempts[0]!.completed! >= derivedAttempts[0]!.entered
          )
            throw new RenderFault(
              "resume-source",
              "A Derived dependency requires its actual construction order",
            );
        }

        if (
          !receipt ||
          ledger.indexOf(receipt) < 0 ||
          !pending.source.use.component ||
          receipt.kind !== pending.source.use.kind ||
          receipt.arguments.length > 2 ||
          receipt.optionsSupplied !== receipt.arguments.length > 1 ||
          (receipt.optionsSupplied && receipt.arguments[1] !== undefined)
        )
          throw new RenderFault(
            "resume-source",
            "A lexical source requires its actual transferable operands",
          );

        let row: ReactiveSourceCallSnapshotRow;

        if (receipt.kind === "state") {
          const initial = receipt.arguments[0];

          if (typeof initial === "function" || typeof initial === "symbol")
            throw new RenderFault(
              "resume-source",
              "A State constructor operand requires graph-transferable call-time identity",
            );

          row = {
            useId: pending.source.use.id,
            componentId: pending.source.use.component,
            kind: "state",
            argumentCount: receipt.arguments.length,
            initial,
            nativeSlot: "",
          };
        } else {
          const derived = derivedBindingsBySource.get(pending.source.actual);
          const performed = readPerformedDerivedResumeCall(actual, pending.source.actual);

          if (
            !derived ||
            performed.receipt !== receipt ||
            receipt.arguments.length < 1 ||
            typeof receipt.arguments[0] !== "function"
          )
            throw new RenderFault(
              "resume-source",
              "A Derived source has no actual callback and binding receipt",
            );

          row = {
            useId: pending.source.use.id,
            componentId: pending.source.use.component,
            kind: "derived",
            argumentCount: receipt.arguments.length,
            bindings: derived.rows,
            nativeSlot: "",
          };
          derivedSnapshotBindings.set(row, derived.observed);
        }

        pending.sourceCall = row;
        sourceRows.push(row);
      }

      sourceBackedRecords.set(record, pendingSources);
    } else sourceBackedRecords.delete(record);

    if (pendingChannels.size) {
      channelSourcesByRecord.set(record, pendingChannels);

      for (const source of pendingChannels.values()) {
        const attempts = checkedCalls.filter(
          (call) =>
            call.source === source &&
            call.use === source.use &&
            call.completed !== undefined &&
            !call.failure,
        );

        if (
          source.owner !== actual ||
          attempts.length !== 1 ||
          attempts[0]!.parentEntered !== undefined ||
          !source.use.component
        )
          throw new RenderFault("resume-source", "A Channel event has no unique original call");

        checkedChannelPreparation(source);
        const row: SourceCallSnapshotRow = {
          ownerId: actual.identity,
          componentId: source.use.component,
          useId: source.use.id,
          kind: "channel",
          argumentCount: 1,
        };

        sourceRows.push(row);
        streamEvents.push({ source, row, attempt: attempts[0]! });
      }
    } else channelSourcesByRecord.delete(record);

    if (!route && useNativeSources && pendingFeedSources.size) {
      sourceBackedFeedRecords.set(record, pendingFeedSources);

      for (const source of pendingFeedSources.values()) {
        const feed = readActualFeedPreparation(source.owner, source.actual, source.use);
        const facts = feed?.facts;
        const projectionCall =
          feed && feed.view !== feed.baseGroup.baseView
            ? readPerformedFeedProjectionCall(source.owner, source.actual, true, true)
            : undefined;

        if (feed && projectionCall)
          assertProducerFeedProjectionGroupCoverage(
            source.owner,
            projectionCall.baseSource,
            projectionCall.baseFeed,
            true,
            true,
          );
        else if (feed)
          assertProducerFeedProjectionGroupCoverage(source.owner, source, feed, true, true);

        const attempts = checkedCalls.filter(
          (call) =>
            call.source === source &&
            call.use === source.use &&
            call.completed !== undefined &&
            !call.failure,
        );

        if (
          !source.feed ||
          !feed ||
          source.owner !== actual ||
          source.use.kind !== "feed" ||
          feed.receipt !== source.feed.receipt ||
          feed.facts !== source.feed.facts ||
          feed.view !== source.actual ||
          feed.checkedUse !== source.use ||
          facts?.owner !== actual ||
          !facts.args ||
          !Array.isArray(facts.args) ||
          !Object.isFrozen(facts.args) ||
          attempts.length !== 1 ||
          attempts[0]!.parentEntered !== undefined ||
          (projectionCall &&
            (projectionCall.source !== source ||
              projectionCall.attempt.use !== attempts[0]!.use ||
              projectionCall.attempt.source !== attempts[0]!.source ||
              projectionCall.attempt.entered !== attempts[0]!.entered ||
              projectionCall.attempt.completed !== attempts[0]!.completed ||
              projectionCall.attempt.parentEntered !== attempts[0]!.parentEntered))
        )
          throw new RenderFault(
            "resume-source",
            "A Feed event has no unique parentless actual checked call",
          );

        feed.recheck();
        const row: SourceCallSnapshotRow = {
          ownerId: source.owner.identity,
          useId: source.use.id,
          componentId: source.use.component!,
          argumentCount: projectionCall?.evidence.args.length ?? facts.args.length,
          kind: "feed",
        };

        sourceRows.push(row);
        streamEvents.push({ source, row, attempt: attempts[0]! });
      }
    } else sourceBackedFeedRecords.delete(record);

    if (sourceRows.length || rows.length) {
      type Attempt = (typeof checkedCalls)[number];
      const events: (
        | {
            readonly row: SourceCallSnapshotRow | MetadataResumeSnapshotRow;
            readonly attempt: Attempt;
          }
        | { readonly dependency: ActualResumeSource; readonly attempt: Attempt }
      )[] = [];
      const addEvent = (
        row: SourceCallSnapshotRow | MetadataResumeSnapshotRow,
        source: ActualResumeSource,
      ): Attempt => {
        const attempts = checkedCalls.filter(
          (call) =>
            call.source === source &&
            call.use === source.use &&
            call.completed !== undefined &&
            !call.failure,
        );

        if (
          attempts.length !== 1 ||
          attempts[0]!.parentEntered !== undefined ||
          !source.reactive ||
          readActualReactiveConstruction(actual, source.actual) !== source.reactive ||
          !readActualReactiveConstructionLedger(actual).includes(source.reactive)
        )
          throw new RenderFault(
            "resume-source",
            "A source event has no unique actual checked construction",
          );

        events.push({ row, attempt: attempts[0]! });
        return attempts[0]!;
      };

      for (const pending of pendingSources.values()) {
        if (!pending.sourceCall)
          throw new RenderFault("resume-source", "A source event lost its actual call row");

        addEvent(pending.sourceCall, pending.source);
      }

      for (const event of streamEvents) {
        events.push({ row: event.row, attempt: event.attempt });

        for (const [metadataSource, metadataRow] of bySource) {
          const bindings = metadataSnapshotBindings.get(metadataRow) ?? [];

          if (
            !bindings.some(
              (binding) =>
                binding.feedSource === event.source || binding.channelSource === event.source,
            )
          )
            continue;

          const metadataAttempts = checkedCalls.filter(
            (call) =>
              call.source?.actual === metadataSource &&
              call.completed !== undefined &&
              !call.failure,
          );

          if (
            metadataAttempts.length !== 1 ||
            event.attempt.completed! >= metadataAttempts[0]!.entered
          )
            throw new RenderFault(
              "metadata-source",
              "A metadata Stream dependency requires its actual construction order",
            );
        }
      }

      const representedQueries = new Set<ActualResumeSource>();

      for (const [value, row] of bySource) {
        const source = readActualResumeSource(actual.context, value);
        const metadata = readMetadataSourceCall(actual, value);

        if (!source || source.owner !== actual || metadata.registration.receipt !== source.reactive)
          throw new RenderFault("metadata-source", "A metadata event lost its actual registration");

        const metadataAttempt = addEvent(row, source);

        if (route || !inputs) continue;

        // Awaited Queries are prepared from the ordinary transfer image. They participate in
        // checked call order but must never issue a second constructor in the replay stream.
        const observations = metadataSnapshotBindings.get(row);

        for (const [index, binding] of row.bindings.entries()) {
          const capture =
            ordinary.find((entry) => entry.id === binding.captureId) ??
            extra.find((entry) => entry.id === binding.captureId);
          const issued = capture && capturedAwaitedQueryAliases.get(capture);

          if (!capture || !issued || issued.source.owner !== actual) continue;

          const observed = observations?.[index];
          const { source: dependency, query, alias } = issued;
          const facts = query.callFacts;
          const calls = checkedCalls.filter(
            (call) => call.source === dependency || call.use === dependency.use,
          );
          const attempt = calls[0];

          if (
            !observed ||
            observed.bindingId !== binding.bindingId ||
            observed.value !== issued.accessor ||
            capture.bindingId !== binding.bindingId ||
            capture.sourceAliasId !== alias.id ||
            alias.owner !== actual ||
            dependency.use.kind !== "query" ||
            dependency.use.component !== record.componentId ||
            dependency.use !== query.checkedUse ||
            dependency.actual !== query.view ||
            resumeSources.get(query.view) !== dependency ||
            !facts ||
            facts.owner !== actual ||
            facts.sourceRole !== "raw" ||
            facts.definition !== query.definition ||
            facts.registration !== query.registration ||
            dependency.query?.callFacts !== facts ||
            !inputs.sourceRoots.some(
              (root) => root.use === dependency.use && root.source === query.view,
            ) ||
            calls.length !== 1 ||
            !attempt ||
            attempt.source !== dependency ||
            attempt.use !== dependency.use ||
            attempt.parentEntered !== undefined ||
            attempt.failure ||
            attempt.completed === undefined ||
            attempt.completed >= metadataAttempt.entered
          )
            throw new RenderFault(
              "resume-source",
              "An awaited metadata Query lost its original checked call or source root",
            );

          if (representedQueries.has(dependency)) continue;
          representedQueries.add(dependency);
          events.push({ dependency, attempt });
        }
      }

      if (
        route &&
        events.length &&
        events.every((event) => "row" in event && "kind" in event.row && event.row.kind === "state")
      ) {
        const admitted = new Set(events.map((event) => event.attempt));
        const end = events.reduce((n, event) => Math.max(n, event.attempt.entered), -1);
        const prefix = checkedCalls.filter((attempt) => attempt.entered <= end);

        if (prefix.some((attempt) => !admitted.has(attempt))) {
          if (prefix.length !== checkedCalls.length)
            throw new RenderFault("resume-source", "A mixed route has unchecked trailing sources");

          const order: string[] = [];
          const ids = new Set<string>();

          for (const attempt of prefix) {
            const dependency = attempt.source;
            const use = attempt.use;

            if (
              !dependency ||
              dependency.owner !== actual ||
              dependency.use !== use ||
              use.component !== record.componentId ||
              attempt.parentEntered !== undefined ||
              attempt.completed === undefined ||
              attempt.failure ||
              ids.has(use.id) ||
              readActualResumeSource(actual.context, dependency.actual) !== dependency
            )
              throw new RenderFault(
                "resume-source",
                "A route source has no unique direct checked call",
              );

            ids.add(use.id);
            order.push(use.id);

            if (admitted.has(attempt)) continue;

            if (use.kind === "query") {
              if (
                !dependency.query ||
                dependency.query.checkedUse !== use ||
                dependency.query.view !== dependency.actual
              )
                throw new RenderFault("resume-source", "A route Query has no checked view");
            } else if (use.kind === "derived") {
              if (
                !dependency.reactive ||
                dependency.reactive.kind !== "derived" ||
                readActualReactiveConstruction(actual, dependency.actual) !== dependency.reactive
              )
                throw new RenderFault(
                  "resume-source",
                  "A route Derived has no checked construction",
                );
            } else
              throw new RenderFault(
                "resume-source",
                "A route State cannot cross an unrepresented call",
              );

            events.push({ dependency, attempt });
          }

          if ([...ordinary, ...extra].some((capture) => capture.id === routeOrderId))
            throw new RenderFault(
              "resume-source",
              "The route source order conflicts with a capture",
            );

          extra.push({ id: routeOrderId, kind: "value", value: order });
        }
      }

      events.sort((left, right) => left.attempt.entered - right.attempt.entered);
      const attempts = new Set(events.map((event) => event.attempt));
      const last = events[events.length - 1]!.attempt;

      if (
        attempts.size !== events.length ||
        events.some(
          (event, index) =>
            index > 0 && events[index - 1]!.attempt.completed! >= event.attempt.entered,
        ) ||
        checkedCalls.some((call) => call.entered <= last.completed! && !attempts.has(call))
      )
        throw new RenderFault(
          "resume-source",
          "A source event stream cannot preserve checked call order",
        );

      const remaining = new Map<object, SourceCallSnapshotRow>();
      const metadataRows = new Set<object>(rows);
      const ordered: SourceCallSnapshotRow[] = [];

      for (const row of sourceRows) remaining.set(row, row);

      if (remaining.size !== sourceRows.length || metadataRows.size !== rows.length)
        throw new RenderFault("resume-source", "A checked call row is repeated");

      for (const event of events) {
        if (!("row" in event)) continue;

        if (metadataRows.delete(event.row)) continue;

        const call = remaining.get(event.row);

        if (!call)
          throw new RenderFault("resume-source", "A checked source event has no unique call row");

        remaining.delete(call);
        ordered.push(call);
      }

      if (remaining.size || metadataRows.size)
        throw new RenderFault("resume-source", "A checked call row has no construction event");

      if (ordered.length) {
        if ([...ordinary, ...extra].some((capture) => capture.id === "hesperia:source-calls"))
          throw new RenderFault("resume-source", "The source-call capture identity conflicts");

        extra.push({ id: "hesperia:source-calls", kind: "value", value: ordered });
      }

      if ([...ordinary, ...extra].some((capture) => capture.id === "hesperia:source-events"))
        throw new RenderFault("resume-source", "The source event capture identity conflicts");

      extra.push({
        id: "hesperia:source-events",
        kind: "value",
        value: events.flatMap((event) => ("row" in event ? [event.row] : [])),
      });
    }

    const structuralRegions = (session.structuralRegions.get(record.owner) ?? [])
      .filter(
        (source) =>
          source.revision > 0 &&
          Boolean(source.segments?.length) &&
          (!recordOwnerIds || recordOwnerIds.has(source.owner.identity)),
      )
      .map((source) => snapshotStructuralRegionRecord(session, source, props, route));
    const nativeRanges = [...(session.nativeRanges.get(record.owner) ?? new Map()).values()]
      .filter(
        (range) =>
          (!recordOwnerIds || recordOwnerIds.has(range.ownerId)) &&
          (!selectedRangeKeys || selectedRangeKeys.has(range.key)),
      )
      .sort((left, right) => (left.key < right.key ? -1 : left.key > right.key ? 1 : 0));

    return {
      owner: record.owner,
      parent: record.parent,
      ancestry: record.ancestry,
      componentId: record.componentId,
      continuationId: record.continuationId,
      captures: [
        ...ordinary,
        ...extra,
        ...(() => {
          const actual = [...session.records].find(([, pending]) => pending === record)?.[0];

          if (
            !actual ||
            actual.identity !== record.owner ||
            actual.context !== session.owner.context
          )
            throw new RenderFault(
              "metadata-source",
              "Metadata order requires its actual component Owner",
            );

          const order = readMetadataRegistrationOrder(actual);

          return order.length
            ? [{ id: "hesperia:metadata-order", kind: "value" as const, value: order }]
            : [];
        })(),
        ...(() => {
          const head = serverMetadataHeads.get(session.owner.context);
          const projected = head?.captures.get(record.owner);

          return projected && projected.owner.isDispatchEligible()
            ? [{ id: "hesperia:metadata-head", kind: "value" as const, value: projected.nodes }]
            : [];
        })(),
      ],
      effects,
      ...(structuralRegions.length ? { structuralRegions } : {}),
      ...(nativeRanges.length ? { nativeRanges: Object.freeze(nativeRanges) } : {}),
    };
  };
}

interface PreparedOrdinaryFeedStoreCheckpoint {
  readonly source: object;
  readonly aliases: readonly object[];
  readonly projectionHandles: readonly object[];
  readonly checkpoint: ReturnType<typeof capturePositionedStore>;
}

interface OrdinaryResumeSourcePreparationState {
  readonly session: ServerRenderSession;
  readonly state: ServerSessionState;
  readonly records: readonly (readonly [Owner, PendingComponentRecord])[];
  readonly owners: ReadonlyMap<string, Owner>;
  readonly rootOutput: Rendered | undefined;
  readonly rootOutputSet: boolean;
  readonly rawInputs: ReadonlyMap<PendingComponentRecord, OrdinaryResumeCaptureInputs>;
  readonly bridgeValues: ReadonlyMap<ResumeBindingBridge, StagedResumeBridgeValue>;
  readonly requiredSources: readonly ActualResumeSource[];
  readonly queryPreparations: ReadonlyMap<object, PreparedQueryResumeSource>;
  readonly feedPreparations: Map<
    object,
    {
      readonly source: ActualResumeSource;
      readonly feed: ActualFeedPreparation;
    }
  >;
  readonly feedStages: Map<
    object,
    {
      readonly source: ActualResumeSource;
      readonly feed: ActualFeedPreparation;
      readonly stage: ActualPositionedFeedStage;
      readonly stageFeed: ActualFeedPreparation;
    }
  >;
  readonly feedStoreCheckpoints: Map<object, PreparedOrdinaryFeedStoreCheckpoint>;
  readonly discardFeedStages: () => void;
  readonly markQueriesReady: () => void;
  readonly sourceGuard: () => boolean;
  readonly metadataRegistrations: ReadonlyMap<
    object,
    { readonly owner: Owner; readonly registration: object }
  >;
  readonly derivedReceipts: ReadonlyMap<
    object,
    { readonly owner: Owner; readonly receipt: ActualReactiveConstruction }
  >;
  readonly hasMetadata: boolean;
  readonly recheck: () => void;
  used: boolean;
}

interface OrdinaryResumeCaptureBuildState {
  native?: ReturnType<typeof prepareRequiredTransferCapture>;
  discardGraph?: () => void;
  discardSources?: () => void;
  sealGraph?: () => void;
}

const ordinaryResumeSourcePreparations = new WeakMap<
  PreparedOrdinaryResumeSources,
  OrdinaryResumeSourcePreparationState
>();
const ordinaryResumeCaptureCandidates = new WeakMap<
  ServerSessionState,
  PreparedOrdinaryResumeCapture
>();

function hasPerformedMetadataSources(session: ServerSessionState): boolean {
  return [...session.records.keys()].some((owner) =>
    (ownerPerformedResumeSources.get(owner) ?? []).some((source) =>
      performedMetadataResumeCalls.has(source.actual),
    ),
  );
}

function assertOrdinaryResumeSession(
  session: ServerRenderSession,
  state: ServerSessionState,
): void {
  session.owner.assertActive();

  if (
    serverSessionObjects.get(session.owner) !== session ||
    session.owner !== state.owner ||
    session.identity !== state.identity ||
    serverSessions.get(session.owner.context) !== state
  )
    throw new RenderFault(
      "resume-source",
      "The ordinary capture belongs to another server session",
    );

  assertServerSessionDataBindingReady(state);
}

function captureInputsForOrdinaryResume(
  records: readonly (readonly [Owner, PendingComponentRecord])[],
): ReadonlyMap<PendingComponentRecord, OrdinaryResumeCaptureInputs> {
  const inputs = new Map<PendingComponentRecord, OrdinaryResumeCaptureInputs>();

  for (const [, record] of records) {
    const captures = record.captures();

    if (!Array.isArray(captures))
      throw new RenderFault("resume-capture", "A generated component capture is not an array");

    const effects = new Map<PendingEffectRecord, readonly ResumeCapture[]>();

    for (const effect of record.effects) {
      const effectCaptures = effect.captures();

      if (!Array.isArray(effectCaptures))
        throw new RenderFault("resume-capture", "A generated effect capture is not an array");

      effects.set(effect, effectCaptures);
    }

    const sourceRoots = record.sourceRoots?.() ?? [];

    if (!Array.isArray(sourceRoots))
      throw new RenderFault(
        "resume-source",
        "A generated component source-root list is not an array",
      );

    inputs.set(record, { captures, effects, sourceRoots });
  }

  return inputs;
}

function beginOrdinaryResumeSourcePreparation(session: ServerRenderSession): {
  readonly token: PreparedOrdinaryResumeSources;
  readonly state: OrdinaryResumeSourcePreparationState;
} {
  const state = serverSessions.get(session.owner.context);

  if (!state)
    throw new RenderFault("resume-source", "The ordinary capture has no live server session");

  assertOrdinaryResumeSession(session, state);
  const records = [...state.records.entries()];
  const owners = serverOwnersByIdentity(session.owner);
  const rootOutput = state.rootOutput;
  const rootOutputSet = state.rootOutputSet;
  const ownerRecords = new Map(records);
  const rawInputs = captureInputsForOrdinaryResume(records);
  const bridgeValues = new Map<ResumeBindingBridge, StagedResumeBridgeValue>();
  const requiredSources = new Map<object, ActualResumeSource>();
  const queryPreparations = new Map<object, PreparedQueryResumeSource>();
  const feedPreparations = new Map<
    object,
    {
      readonly source: ActualResumeSource;
      readonly feed: ActualFeedPreparation;
    }
  >();
  const feedStages = new Map<
    object,
    {
      readonly source: ActualResumeSource;
      readonly feed: ActualFeedPreparation;
      readonly stage: ActualPositionedFeedStage;
      readonly stageFeed: ActualFeedPreparation;
    }
  >();
  const feedStoreCheckpoints = new Map<object, PreparedOrdinaryFeedStoreCheckpoint>();
  const metadataRegistrations = new Map<
    object,
    { readonly owner: Owner; readonly registration: object }
  >();
  const derivedReceipts = new Map<
    object,
    { readonly owner: Owner; readonly receipt: ActualReactiveConstruction }
  >();
  const expandedSources = new Set<object>();
  const expandedFeedGroups = new Set<object>();
  const hasMetadata = hasPerformedMetadataSources(state);
  let queriesReady = false;

  const readBridge = (owner: Owner, bridge: ResumeBindingBridge): unknown => {
    const issued = resumeBindingBridges.get(bridge);

    if (!issued || issued.owner.context !== session.owner.context)
      throw new RenderFault(
        "resume-capture",
        "A captured binding has no live response-owned bridge",
      );

    owner.assertActive();
    issued.owner.assertActive();
    const existing = bridgeValues.get(bridge);

    if (existing) {
      if (existing.owner !== issued.owner || existing.token !== issued.token)
        throw new RenderFault("resume-capture", "A captured bridge changed its issuer");

      return existing.value;
    }

    const value = issued.read();

    bridgeValues.set(bridge, { bridge, owner: issued.owner, token: issued.token, value });
    return value;
  };

  const readQuery = (query: ActualQueryPreparationSnapshot): void => {
    if (
      query.owner.context !== session.owner.context ||
      serverSessions.get(query.owner.context) !== state
    )
      throw new RenderFault("resume-source", "A required Query belongs to another server response");

    const prepared = prepareQueryResumeSource(query.owner, query.view);

    if (!prepared)
      throw new RenderFault("resume-source", "A required Query has no exact preparation receipt");

    const existing = queryPreparations.get(prepared.view);

    if (existing) {
      if (
        existing.owner !== prepared.owner ||
        existing.preparationDelivered !== prepared.preparationDelivered
      )
        throw new RenderFault("resume-source", "A required Query changed its actual preparation");

      return;
    }

    const snapshot = prepared.snapshot();

    if (snapshot.owner !== prepared.owner || snapshot.view !== prepared.view)
      throw new RenderFault("resume-source", "A required Query lost its actual Owner and view");

    if (snapshot.phaseState === "validating" && !prepared.preparationDelivered)
      throw new RenderFault("resume-source", "A validating Query has no actual readiness Promise");

    queryPreparations.set(prepared.view, prepared);
  };

  const sourceForValue = (owner: Owner, value: unknown): ActualResumeSource | undefined =>
    readActualResumeSourceOrNative(owner, value);

  const queryForValue = (
    owner: Owner,
    value: unknown,
  ): ActualQueryPreparationSnapshot | undefined =>
    readActualQueryPreparationInContext(owner.context, value) ??
    readActualQueryPreparationForSource(owner.context, value);

  const addSource = (source: ActualResumeSource, expectedOwner: Owner): void => {
    if (source.owner !== expectedOwner || source.owner.context !== session.owner.context)
      throw new RenderFault("resume-source", "A required source has no same-Owner lexical bridge");

    const record = ownerRecords.get(source.owner);

    if (!record || !source.use.component || source.use.component !== record.componentId)
      throw new RenderFault(
        "resume-source",
        "A required source has no actual component occurrence",
      );

    if (source.use.kind === "channel") {
      checkedChannelPreparation(source);
      requiredSources.set(source.actual, source);
      return;
    }

    if (source.use.kind === "query") {
      const query = readActualQueryPreparation(source.owner, source.actual);

      if (!query)
        throw new RenderFault("resume-source", "A Query source lost its actual preparation");

      requiredSources.set(source.actual, source);
      readQuery(query);
      return;
    }

    if (source.use.kind === "feed") {
      const existing = requiredSources.get(source.actual);

      if (existing !== undefined) {
        if (existing !== source)
          throw new RenderFault(
            "resume-source",
            "A required Feed changed its exact source identity",
          );

        return;
      }

      const feed = readActualFeedPreparation(source.owner, source.actual, source.use);

      if (
        !source.feed ||
        !feed ||
        feed.receipt !== source.feed.receipt ||
        feed.checkedUse !== source.use ||
        feed.view !== source.actual ||
        feed.facts.owner !== source.owner ||
        feed.facts.declaration.kind !== "positioned-stream"
      )
        throw new RenderFault(
          "resume-source",
          "A required positioned Feed lost its actual Data receipt",
        );

      const groupIdentity = feed.baseGroup.identity;

      if (
        (typeof groupIdentity !== "object" && typeof groupIdentity !== "function") ||
        groupIdentity === null
      )
        throw new RenderFault(
          "resume-source",
          "A Feed source has no exact controller-group identity",
        );

      if (feed.view !== feed.baseGroup.baseView) {
        const performed = readPerformedFeedProjectionCall(
          source.owner,
          source.actual,
          false,
          false,
        );

        if (performed.source !== source)
          throw new RenderFault(
            "resume-source",
            "A projected Feed changed its performed source receipt",
          );

        const baseSource = performed.baseSource;

        if (
          baseSource.owner !== expectedOwner ||
          baseSource.actual !== feed.baseGroup.baseView ||
          baseSource.use.kind !== "feed"
        )
          throw new RenderFault(
            "resume-source",
            "A projected Feed has no actual same-Owner base source",
          );

        const existingBase = requiredSources.get(baseSource.actual);

        if (existingBase !== undefined && existingBase !== baseSource)
          throw new RenderFault("resume-source", "A projected Feed changed its exact base source");

        if (existingBase === undefined) addSource(baseSource, expectedOwner);
        const afterBase = requiredSources.get(source.actual);

        if (afterBase !== undefined) {
          if (afterBase !== source)
            throw new RenderFault(
              "resume-source",
              "A projected Feed changed its exact retained source",
            );

          return;
        }
      }

      feed.recheck();
      requiredSources.set(source.actual, source);
      feedPreparations.set(source.actual, { source, feed });

      if (!expandedFeedGroups.has(groupIdentity)) {
        expandedFeedGroups.add(groupIdentity);
        const baseView = feed.baseGroup.baseView;
        const baseSource = resumeSources.get(baseView);

        if (
          !baseSource ||
          baseSource.owner !== expectedOwner ||
          baseSource.actual !== baseView ||
          baseSource.use.kind !== "feed"
        )
          throw new RenderFault(
            "resume-source",
            "A Feed group has no actual same-Owner base source",
          );

        if (requiredSources.get(baseView) !== baseSource) addSource(baseSource, expectedOwner);
        const currentBase = readActualFeedPreparation(expectedOwner, baseView, baseSource.use);

        if (
          !currentBase ||
          currentBase.baseGroup.identity !== groupIdentity ||
          currentBase.baseGroup.baseView !== baseView
        )
          throw new RenderFault("resume-source", "A Feed source changed its actual base group");

        for (const projection of currentBase.baseGroup.projections) {
          if (projection.checkedUse === undefined) continue;
          const projectedSource = resumeSources.get(projection.view);

          if (
            !projectedSource ||
            projectedSource.owner !== expectedOwner ||
            projectedSource.use !== projection.checkedUse ||
            projectedSource.actual !== projection.view
          )
            throw new RenderFault(
              "resume-source",
              "A Feed group has an unretained checked projection source",
            );

          readPerformedFeedProjectionCall(expectedOwner, projectedSource.actual, false, false);
          addSource(projectedSource, expectedOwner);
        }
      }

      return;
    }

    if (source.use.kind !== "state" && source.use.kind !== "derived")
      throw new RenderFault(
        "resume-source",
        "An ordinary source has no supported reactive constructor",
      );

    if (
      !source.reactive ||
      source.reactive.kind !== source.use.kind ||
      readActualReactiveConstruction(source.owner, source.actual) !== source.reactive
    )
      throw new RenderFault(
        "resume-source",
        "A required reactive source lost its actual construction",
      );

    requiredSources.set(source.actual, source);
    if (expandedSources.has(source.actual) || source.use.kind === "state") return;
    expandedSources.add(source.actual);

    let bindings: readonly { readonly bindingId: string; readonly bridge: ResumeBindingBridge }[];

    if (performedMetadataResumeCalls.has(source.actual)) {
      const performed = readPerformedMetadataResumeCall(source.owner, source.actual);

      metadataRegistrations.set(source.actual, {
        owner: source.owner,
        registration: performed.call.registration,
      });
      bindings = performed.bindings;
    } else if (performedDerivedResumeCalls.has(source.actual)) {
      const performed = readPerformedDerivedResumeCall(source.owner, source.actual);

      if (performed.source !== source || performed.receipt !== source.reactive)
        throw new RenderFault("resume-source", "A Derived closure lost its actual source receipt");

      derivedReceipts.set(source.actual, { owner: source.owner, receipt: performed.receipt });
      bindings = performed.bindings;
    } else {
      throw new RenderFault(
        "resume-source",
        "A required cold Derived has no compiler-issued lexical bridge receipt",
      );
    }

    for (const { bridge } of bindings) {
      const value = readBridge(source.owner, bridge);
      const dependency = sourceForValue(source.owner, value);

      if (dependency) {
        addSource(dependency, source.owner);
        continue;
      }

      const query = queryForValue(source.owner, value);

      if (query) {
        readQuery(query);
        const querySource = resumeSources.get(query.view);

        if (querySource) addSource(querySource, source.owner);
        continue;
      }

      if (typeof value === "function" || typeof value === "symbol")
        throw new RenderFault(
          "resume-source",
          "A cold metadata or Derived callback has an unrepresented callable dependency",
        );
    }
  };

  for (const [owner, record] of records) {
    const inputs = rawInputs.get(record)!;

    for (const root of inputs.sourceRoots) {
      const source = sourceForValue(owner, root.source);

      if (!source || source.use !== root.use)
        throw new RenderFault(
          "resume-source",
          "A required component source root lost its actual checked use",
        );

      addSource(source, owner);
    }

    for (const capture of [...inputs.captures, ...[...inputs.effects.values()].flat()]) {
      if (capture.sourceUseAlias === undefined) continue;
      const value = capture.bridge ? readBridge(owner, capture.bridge) : capture.value;

      if (capture.sourceUseAlias === "awaited") {
        const alias = readActualAwaitedQueryAlias(owner, capture, value);

        addSource(alias.source, alias.source.owner);
        continue;
      }

      if (capture.sourceUseAlias === "channel") {
        const channel = sourceForValue(owner, value);

        if (
          !channel ||
          channel.use.id !== capture.sourceUseId ||
          channel.use.kind !== "channel" ||
          channel.use.component !== capture.sourceComponentId ||
          channel.actual !== value
        )
          throw new RenderFault("resume-source", "A Channel alias has no original member result");

        addSource(channel, owner);
        continue;
      }

      const baseAlias = capture.sourceUseAlias === "base-feed";
      const projectedAlias = capture.sourceUseAlias === "projected-feed";

      if (
        (!baseAlias && !projectedAlias) ||
        capture.kind !== "value" ||
        capture.sourceKind !== "feed" ||
        typeof capture.sourceUseId !== "string" ||
        !capture.sourceUseId ||
        capture.sourceComponentId !== record.componentId ||
        capture.sourceOwnerId !== owner.identity ||
        capture.sourceConsumerOwnerId !== owner.identity
      )
        throw new RenderFault("resume-source", "A continuation has an unsupported source alias");

      const feedSource = sourceForValue(owner, value);
      const feed = feedSource?.feed
        ? readActualFeedPreparation(feedSource.owner, feedSource.actual, feedSource.use)
        : undefined;

      if (
        !feedSource ||
        !feed ||
        feedSource.owner !== owner ||
        feedSource.use.kind !== "feed" ||
        feedSource.use.id !== capture.sourceUseId ||
        feedSource.use.component !== capture.sourceComponentId ||
        feedSource.actual !== value ||
        feed.view !== value ||
        (baseAlias && feed.baseGroup.baseView !== value) ||
        (projectedAlias && feed.baseGroup.baseView === value)
      )
        throw new RenderFault(
          "resume-source",
          "A continuation Feed alias has no exact same-Owner Data view",
        );

      if (projectedAlias) readPerformedFeedProjectionCall(owner, feedSource.actual, false, false);
      addSource(feedSource, owner);
    }

    if (hasMetadata) {
      const inputs = rawInputs.get(record)!;

      for (const capture of [...inputs.captures, ...[...inputs.effects.values()].flat()]) {
        if (!capture.bridge || capture.sourceUseAlias === "awaited") continue;
        const value = readBridge(owner, capture.bridge);
        const source = sourceForValue(resumeBindingBridges.get(capture.bridge)!.owner, value);

        if (source) {
          if (source.owner !== owner)
            throw new RenderFault(
              "resume-source",
              "A continuation source belongs to another component Owner",
            );

          if (
            capture.sourceUseId &&
            (source.use.id !== capture.sourceUseId ||
              source.use.component !== capture.sourceComponentId ||
              source.use.kind !== capture.sourceKind)
          )
            throw new RenderFault(
              "resume-source",
              "A continuation bridge changed its checked source identity",
            );

          addSource(source, owner);
        } else if (capture.sourceUseId) {
          throw new RenderFault(
            "resume-source",
            "A checked continuation source has no actual source receipt",
          );
        } else {
          const query = queryForValue(owner, value);

          if (query) readQuery(query);
        }
      }
    }

    for (const source of ownerPerformedResumeSources.get(owner) ?? [])
      if (performedMetadataResumeCalls.has(source.actual)) addSource(source, owner);
  }

  const required = [...requiredSources.values()];
  const guardRoots = required.map((source) => ({
    owner: source.owner,
    use: source.use,
    value: source.actual,
  }));
  const sourceGuard = prepareCheckedResumeSourceGuard(session.owner, guardRoots, {
    preparations: feedPreparations,
    stages: feedStages,
  });
  const recordSnapshot = records;

  const recheck = (): void => {
    assertOrdinaryResumeSession(session, state);
    const currentOwners = serverOwnersByIdentity(session.owner);

    if (
      currentOwners.size !== owners.size ||
      [...owners].some(([id, owner]) => currentOwners.get(id) !== owner) ||
      state.rootOutput !== rootOutput ||
      state.rootOutputSet !== rootOutputSet
    )
      throw new RenderFault(
        "resume-source",
        "The ordinary Owner or output population changed during preparation",
      );

    const currentRecords = [...state.records.entries()];

    if (
      currentRecords.length !== recordSnapshot.length ||
      currentRecords.some(
        ([owner, record], index) =>
          owner !== recordSnapshot[index]![0] || record !== recordSnapshot[index]![1],
      )
    )
      throw new RenderFault(
        "resume-source",
        "The ordinary component population changed during preparation",
      );

    for (const [owner, record] of recordSnapshot) {
      const inputs = rawInputs.get(record)!;

      for (const capture of [...inputs.captures, ...[...inputs.effects.values()].flat()])
        if (capture.dormantMutation !== undefined) recheckDormantMutationCapture(owner, capture);
    }

    for (const source of required) {
      if (
        readActualResumeSourceOrNative(source.owner, source.actual) !== source ||
        (source.reactive &&
          readActualReactiveConstruction(source.owner, source.actual) !== source.reactive)
      )
        throw new RenderFault(
          "resume-source",
          "A required source changed during ordinary preparation",
        );
    }

    for (const [value, entry] of metadataRegistrations) {
      const current = readMetadataSourceCall(entry.owner, value);

      if (current.registration !== entry.registration)
        throw new RenderFault(
          "metadata-source",
          "A metadata registration changed during preparation",
        );
    }

    for (const [value, entry] of derivedReceipts) {
      const performed = performedDerivedResumeCalls.get(value);

      if (
        !performed ||
        performed.source.owner !== entry.owner ||
        performed.receipt !== entry.receipt ||
        readActualReactiveConstruction(entry.owner, value) !== entry.receipt
      )
        throw new RenderFault("resume-source", "A Derived receipt changed during preparation");
    }

    for (const entry of bridgeValues.values()) {
      const issued = resumeBindingBridges.get(entry.bridge);

      if (
        !issued ||
        issued.owner !== entry.owner ||
        issued.token !== entry.token ||
        !Object.is(issued.read(), entry.value)
      )
        throw new RenderFault(
          "resume-capture",
          "A captured lexical binding changed during preparation",
        );
    }

    for (const query of queryPreparations.values()) {
      query.recheck();
      const snapshot = query.snapshot();

      if (
        snapshot.owner !== query.owner ||
        snapshot.view !== query.view ||
        (queriesReady && snapshot.phaseState === "validating")
      )
        throw new RenderFault(
          "resume-source",
          "A required Query did not reach its actual ready state",
        );
    }

    for (const entry of feedPreparations.values()) entry.feed.recheck();

    for (const source of required) {
      if (source.use.kind !== "feed") continue;
      const feed = feedPreparations.get(source.actual)?.feed;

      if (!feed || feed.view === feed.baseGroup.baseView) continue;
      const staged = feedStages.has(source.actual);

      readPerformedFeedProjectionCall(source.owner, source.actual, staged, staged);
    }

    for (const entry of feedStages.values()) {
      entry.feed.recheck();
      entry.stage.recheck();

      if (
        !sameActualFeedControllerGroupSnapshot(entry.stage.snapshot, entry.feed.baseGroup) ||
        entry.stage.source !== entry.feed.baseGroup.backingSource
      )
        throw new RenderFault("resume-source", "A staged Feed lost its exact Data group snapshot");

      if (feedStoreCheckpoints.size) {
        const union = feedStoreCheckpoints.get(entry.stage.source);
        const stageCheckpoint = entry.stage.checkpoint;

        if (
          !union ||
          !union.aliases.includes(entry.stage.source) ||
          !isPositionedStoreCheckpointCurrent(stageCheckpoint) ||
          stageCheckpoint.sourceIdentity !== union.checkpoint.sourceIdentity ||
          stageCheckpoint.sessionIdentity !== union.checkpoint.sessionIdentity
        )
          throw new RenderFault(
            "resume-source",
            "A staged Feed lost its authenticated Store union",
          );
      }
    }

    for (const [source, entry] of feedStoreCheckpoints) {
      if (
        !entry.aliases.includes(source) ||
        !entry.checkpoint.resumable ||
        !isPositionedStoreCheckpointCurrent(entry.checkpoint)
      )
        throw new RenderFault(
          "resume-source",
          "A prepared positioned Store union changed during capture",
        );
    }

    if (!sourceGuard())
      throw new RenderFault(
        "resume-source",
        "The checked source population changed during preparation",
      );
  };

  let feedStagesDiscarded = false;
  const discardFeedStages = (): void => {
    if (feedStagesDiscarded) return;
    feedStagesDiscarded = true;
    const failures: unknown[] = [];
    const discardedGroups = new Set<object>();

    for (const entry of feedStages.values()) {
      const identity = entry.stage.snapshot.identity;

      if (discardedGroups.has(identity)) continue;
      discardedGroups.add(identity);

      try {
        entry.stageFeed.discardStage();
      } catch (reason) {
        failures.push(reason);
      }
    }

    feedStages.clear();
    if (failures.length === 1) throw failures[0];

    if (failures.length > 1)
      throw new AggregateError(failures, "Ordinary Feed stage cleanup failed", {
        cause: failures[0],
      });
  };
  const preparation: OrdinaryResumeSourcePreparationState = {
    session,
    state,
    records,
    owners,
    rootOutput,
    rootOutputSet,
    rawInputs,
    bridgeValues,
    requiredSources: required,
    queryPreparations,
    feedPreparations,
    feedStages,
    feedStoreCheckpoints,
    discardFeedStages,
    markQueriesReady: () => {
      queriesReady = true;
    },
    sourceGuard,
    metadataRegistrations,
    derivedReceipts,
    hasMetadata,
    recheck,
    used: false,
  };

  session.owner.onRelease(discardFeedStages);
  const token: PreparedOrdinaryResumeSources = Object.freeze({
    recheck,
    discard: discardFeedStages,
  });

  ordinaryResumeSourcePreparations.set(token, preparation);
  return { token, state: preparation };
}

function captureOrdinaryFeedStoreCheckpoints(
  requiredSources: readonly ActualResumeSource[],
  feedStages: ReadonlyMap<
    object,
    {
      readonly source: ActualResumeSource;
      readonly feed: ActualFeedPreparation;
      readonly stage: ActualPositionedFeedStage;
      readonly stageFeed: ActualFeedPreparation;
    }
  >,
): Map<object, PreparedOrdinaryFeedStoreCheckpoint> | undefined {
  type GroupStages = {
    readonly sources: Set<object>;
    readonly groups: Map<
      object,
      {
        readonly stage: ActualPositionedFeedStage;
        readonly selectedUses: Set<object>;
        hasBase: boolean;
      }
    >;
  };
  const stores = new Map<object, Map<object, GroupStages>>();

  for (const source of requiredSources) {
    if (source.use.kind !== "feed") continue;
    const entry = feedStages.get(source.actual);
    const feed = entry?.feed;

    if (
      !entry ||
      entry.source !== source ||
      !source.feed ||
      !feed ||
      feed.receipt !== source.feed.receipt ||
      feed.checkedUse !== source.use ||
      feed.view !== source.actual ||
      feed.facts.owner !== source.owner
    )
      throw new RenderFault("resume-source", "A required Feed lost its prepared Data stage");

    const stage = entry.stage;
    const snapshot = stage.snapshot;
    const identity = snapshot.identity;
    const backingSource = stage.source;

    if (
      stage.owner !== source.owner ||
      stage.owner !== entry.stageFeed.facts.owner ||
      stage.checkedUse !== entry.stageFeed.checkedUse ||
      stage.receipt !== entry.stageFeed.receipt ||
      stage.receipt !== feed.receipt ||
      stage.source !== snapshot.backingSource ||
      identity !== feed.baseGroup.identity ||
      (typeof identity !== "object" && typeof identity !== "function") ||
      identity === null ||
      (typeof backingSource !== "object" && typeof backingSource !== "function") ||
      backingSource === null
    )
      throw new RenderFault(
        "resume-source",
        "A positioned Feed lost its staged Store group identity",
      );

    const stageCheckpoint = stage.checkpoint;

    if (!isPositionedStoreCheckpointCurrent(stageCheckpoint)) return undefined;

    if (!stage.resumable || !stageCheckpoint.resumable)
      throw new RenderFault("resume-source", "A Feed stage has a current non-resumable checkpoint");

    let sessions = stores.get(stageCheckpoint.sourceIdentity);

    if (!sessions) {
      sessions = new Map();
      stores.set(stageCheckpoint.sourceIdentity, sessions);
    }

    let storeGroup = sessions.get(stageCheckpoint.sessionIdentity);

    if (!storeGroup) {
      storeGroup = { sources: new Set(), groups: new Map() };
      sessions.set(stageCheckpoint.sessionIdentity, storeGroup);
    }

    storeGroup.sources.add(backingSource);

    let group = storeGroup.groups.get(identity);

    if (!group) {
      group = { stage, selectedUses: new Set(), hasBase: false };
      storeGroup.groups.set(identity, group);
    } else if (
      group.stage.source !== stage.source ||
      !sameActualFeedControllerGroupSnapshot(group.stage.snapshot, snapshot)
    ) {
      throw new RenderFault(
        "resume-source",
        "A shared positioned Feed group changed during union capture",
      );
    }

    group.selectedUses.add(source.use);

    if (feed.view === snapshot.baseView) {
      group.hasBase = true;
    } else if (
      !snapshot.projections.some(
        (projection) => projection.view === feed.view && projection.checkedUse === source.use,
      )
    ) {
      throw new RenderFault("resume-source", "A selected Feed use has no actual staged projection");
    }
  }

  const result = new Map<object, PreparedOrdinaryFeedStoreCheckpoint>();

  for (const [sourceIdentity, sessions] of stores)
    for (const [sessionIdentity, storeGroup] of sessions) {
      const primaryGroup = [...storeGroup.groups.values()].find((group) => group.hasBase);

      if (!primaryGroup)
        throw new RenderFault(
          "resume-source",
          "A required Feed Store has no actual primary base use",
        );

      const representativeSource = primaryGroup.stage.source;

      const projectionHandles: object[] = [];
      const seenHandles = new Set<object>();

      for (const group of storeGroup.groups.values()) {
        for (const projection of group.stage.snapshot.projections) {
          if (!group.selectedUses.has(projection.checkedUse)) continue;
          const handle = projection.backingProjection;

          if ((typeof handle !== "object" && typeof handle !== "function") || handle === null)
            throw new RenderFault(
              "resume-source",
              "A selected Feed projection has no Native handle",
            );

          if (seenHandles.has(handle))
            throw new RenderFault(
              "resume-source",
              "Two checked Feed uses share one Native projection handle",
            );

          seenHandles.add(handle);
          projectionHandles.push(handle);
        }
      }

      for (const group of storeGroup.groups.values()) {
        const checkpoint = group.stage.checkpoint;

        if (!isPositionedStoreCheckpointCurrent(checkpoint)) return undefined;

        if (
          !checkpoint.resumable ||
          checkpoint.sourceIdentity !== sourceIdentity ||
          checkpoint.sessionIdentity !== sessionIdentity
        )
          throw new RenderFault(
            "resume-source",
            "A Feed stage changed its authenticated Native session",
          );
      }

      const orderedHandles = Object.freeze(projectionHandles);
      const checkpoint = capturePositionedStore(
        representativeSource as Parameters<typeof capturePositionedStore>[0],
        orderedHandles as Parameters<typeof capturePositionedStore>[1],
      );

      if (
        checkpoint.sourceIdentity !== sourceIdentity ||
        checkpoint.sessionIdentity !== sessionIdentity
      )
        throw new RenderFault(
          "resume-source",
          "A Feed Store union changed its authenticated Native session",
        );

      const aliases = Object.freeze([...storeGroup.sources]);
      const prepared = {
        source: representativeSource,
        aliases,
        projectionHandles: orderedHandles,
        checkpoint,
      };

      for (const source of aliases) {
        if (result.has(source))
          throw new RenderFault(
            "resume-source",
            "A Feed wrapper belongs to more than one current Store session",
          );

        result.set(source, prepared);
      }
    }

  return result;
}

/** @internal Prepare only actual metadata and captured continuation sources before projection. */
export async function prepareOrdinaryResumeSources(
  session: ServerRenderSession,
): Promise<PreparedOrdinaryResumeSources> {
  const begun = beginOrdinaryResumeSourcePreparation(session);

  try {
    begun.state.recheck();
    const gates: Promise<void>[] = [];

    for (const query of begun.state.queryPreparations.values()) {
      const snapshot = query.snapshot();

      if (snapshot.phaseState === "validating" && !query.preparationDelivered)
        throw new RenderFault(
          "resume-source",
          "A validating Query has no original readiness Promise",
        );

      if (query.preparationDelivered) gates.push(query.preparationDelivered);
    }

    if (gates.length) await Promise.all(gates);
    begun.state.markQueriesReady();
    begun.state.recheck();
    const feedsByGroup = new Map<
      object,
      {
        readonly identity: object;
        readonly entries: {
          readonly source: ActualResumeSource;
          readonly feed: ActualFeedPreparation;
        }[];
      }
    >();

    for (const entry of begun.state.feedPreparations.values()) {
      const identity = entry.feed.baseGroup.identity;

      if ((typeof identity !== "object" && typeof identity !== "function") || identity === null)
        throw new RenderFault(
          "resume-source",
          "A Feed has no stable actual controller-group identity",
        );

      const group = feedsByGroup.get(identity) ?? { identity, entries: [] };

      group.entries.push(entry);
      feedsByGroup.set(identity, group);
    }

    begun.state.recheck();
    type StagedOrdinaryFeedGroup = {
      readonly identity: object;
      readonly entries: readonly {
        readonly source: ActualResumeSource;
        readonly feed: ActualFeedPreparation;
      }[];
      readonly opener: {
        readonly source: ActualResumeSource;
        readonly feed: ActualFeedPreparation;
      };
      stage: ActualPositionedFeedStage;
    };
    const stagedGroups: StagedOrdinaryFeedGroup[] = [];

    for (const group of feedsByGroup.values()) {
      const opener = group.entries[0]!;
      const stage = opener.feed.stage();
      const stagedGroup: StagedOrdinaryFeedGroup = {
        identity: group.identity,
        entries: group.entries,
        opener,
        stage,
      };

      stagedGroups.push(stagedGroup);
      begun.state.feedStages.set(opener.source.actual, {
        source: opener.source,
        feed: opener.feed,
        stage,
        stageFeed: opener.feed,
      });

      if (
        stage.owner !== opener.feed.facts.owner ||
        stage.checkedUse !== opener.feed.checkedUse ||
        stage.receipt !== opener.feed.receipt ||
        stage.snapshot.identity !== group.identity ||
        stage.source !== stage.snapshot.backingSource
      )
        throw new RenderFault(
          "resume-source",
          "A positioned Feed stage lost its exact Data receipt",
        );

      for (const entry of group.entries) {
        const current = readActualFeedPreparation(
          entry.source.owner,
          entry.source.actual,
          entry.source.use,
        );

        if (
          !current ||
          current.receipt !== entry.feed.receipt ||
          current.checkedUse !== entry.source.use ||
          current.view !== entry.source.actual ||
          current.facts.owner !== entry.source.owner
        )
          throw new RenderFault(
            "resume-source",
            "A checked Feed view changed while its group was staged",
          );

        if (!sameActualFeedControllerGroupSnapshot(stage.snapshot, current.baseGroup))
          throw new RenderFault(
            "resume-source",
            "A Feed view no longer matches its actual staged controller group",
          );

        begun.state.feedPreparations.set(entry.source.actual, {
          source: entry.source,
          feed: current,
        });
        begun.state.feedStages.set(entry.source.actual, {
          source: entry.source,
          feed: current,
          stage,
          stageFeed: opener.feed,
        });
      }
    }

    const installStageGroup = (
      stagedGroup: StagedOrdinaryFeedGroup,
      stage: ActualPositionedFeedStage,
    ): void => {
      const opener = stagedGroup.opener;
      const checkpointCurrent = stage.isCheckpointCurrent();

      if (
        stage.owner !== opener.feed.facts.owner ||
        stage.checkedUse !== opener.feed.checkedUse ||
        stage.receipt !== opener.feed.receipt ||
        stage.snapshot.identity !== stagedGroup.identity ||
        stage.source !== stage.snapshot.backingSource
      )
        throw new RenderFault("resume-source", "A refreshed Feed stage changed its actual issuer");

      stagedGroup.stage = stage;
      begun.state.feedStages.set(opener.source.actual, {
        source: opener.source,
        feed: opener.feed,
        stage,
        stageFeed: opener.feed,
      });

      for (const entry of stagedGroup.entries) {
        const current = readActualFeedPreparation(
          entry.source.owner,
          entry.source.actual,
          entry.source.use,
        );

        if (
          !current ||
          current.receipt !== entry.feed.receipt ||
          current.checkedUse !== entry.source.use ||
          current.view !== entry.source.actual ||
          current.facts.owner !== entry.source.owner
        )
          throw new RenderFault(
            "resume-source",
            "A checked Feed view changed while readiness was refreshed",
          );

        begun.state.feedPreparations.set(entry.source.actual, {
          source: entry.source,
          feed: current,
        });
        begun.state.feedStages.set(entry.source.actual, {
          source: entry.source,
          feed: current,
          stage,
          stageFeed: opener.feed,
        });
        if (checkpointCurrent) current.recheck();

        if (!sameActualFeedControllerGroupSnapshot(stage.snapshot, current.baseGroup))
          throw new RenderFault("resume-source", "A refreshed Feed view changed its actual group");
      }
    };

    let waitingGroups = stagedGroups;

    while (waitingGroups.length) {
      const refreshed = await Promise.all(
        waitingGroups.map((group) => group.stage.waitForResumable()),
      );

      for (let index = 0; index < waitingGroups.length; index++) {
        const stage = refreshed[index]!;

        if (!stage.resumable && stage.isCheckpointCurrent())
          throw new RenderFault(
            "resume-source",
            "A Feed readiness wait returned a current non-resumable stage",
          );

        installStageGroup(waitingGroups[index]!, stage);
      }

      const staleGroups = stagedGroups.filter((group) => !group.stage.isCheckpointCurrent());

      if (staleGroups.length) {
        waitingGroups = staleGroups;
        continue;
      }

      for (const group of stagedGroups) {
        for (const entry of group.entries) {
          const current = begun.state.feedPreparations.get(entry.source.actual)?.feed;

          if (!current)
            throw new RenderFault(
              "resume-source",
              "A refreshed Feed lost its current Data preparation",
            );

          current.recheck();
        }

        group.stage.recheck();
      }

      const staleAfterRecheck = stagedGroups.filter((group) => !group.stage.isCheckpointCurrent());

      if (staleAfterRecheck.length) {
        waitingGroups = staleAfterRecheck;
        continue;
      }

      const storeCheckpoints = captureOrdinaryFeedStoreCheckpoints(
        begun.state.requiredSources,
        begun.state.feedStages,
      );

      if (!storeCheckpoints) {
        const stale = stagedGroups.filter((group) => !group.stage.isCheckpointCurrent());

        if (!stale.length)
          throw new RenderFault(
            "resume-source",
            "A Feed Store stage lost its authenticated checkpoint",
          );

        waitingGroups = stale;
        continue;
      }

      const staleAfterUnion = stagedGroups.filter((group) => !group.stage.isCheckpointCurrent());

      if (staleAfterUnion.length) {
        waitingGroups = staleAfterUnion;
        continue;
      }

      const expectedStores = new Set(stagedGroups.map((group) => group.stage.source));

      if (
        storeCheckpoints.size !== expectedStores.size ||
        [...expectedStores].some((source) => !storeCheckpoints.has(source))
      )
        throw new RenderFault(
          "resume-source",
          "The positioned Feed Store union lost an actual source group",
        );

      const staleCheckpoint = [...storeCheckpoints.entries()].find(
        ([source, entry]) =>
          !entry.aliases.includes(source) || !isPositionedStoreCheckpointCurrent(entry.checkpoint),
      );

      if (staleCheckpoint)
        throw new RenderFault(
          "resume-source",
          "A positioned Feed Store union changed during capture",
        );

      const nonResumableCheckpoint = [...storeCheckpoints.values()].find(
        (entry) => !entry.checkpoint.resumable,
      );

      if (nonResumableCheckpoint)
        throw new RenderFault(
          "resume-source",
          "A current positioned Feed Store union is not resumable after its stages became ready",
        );

      begun.state.feedStoreCheckpoints.clear();

      for (const [source, entry] of storeCheckpoints)
        begun.state.feedStoreCheckpoints.set(source, entry);

      waitingGroups = [];
    }

    begun.state.recheck();
    return begun.token;
  } catch (reason) {
    try {
      begun.state.discardFeedStages();
    } catch (cleanup) {
      throw new AggregateError(
        [reason, cleanup],
        "Ordinary source preparation failed during cleanup",
        {
          cause: reason,
        },
      );
    }

    throw reason;
  }
}

function prepareOrdinaryResumeSourcesSync(
  session: ServerRenderSession,
): PreparedOrdinaryResumeSources {
  const begun = beginOrdinaryResumeSourcePreparation(session);

  try {
    begun.state.recheck();

    if (begun.state.queryPreparations.size > 0 || begun.state.feedPreparations.size > 0)
      throw new RenderFault(
        "resume-source",
        "Synchronous capture cannot join required Query or positioned Feed preparation",
      );

    begun.state.markQueriesReady();
    begun.state.recheck();
    return begun.token;
  } catch (reason) {
    try {
      begun.state.discardFeedStages();
    } catch (cleanup) {
      throw new AggregateError([reason, cleanup], "Synchronous source preparation cleanup failed", {
        cause: reason,
      });
    }

    throw reason;
  }
}

function assertPreparedOrdinaryResumeSources(
  session: ServerRenderSession,
  preparedSources: PreparedOrdinaryResumeSources,
): OrdinaryResumeSourcePreparationState {
  const preparation = ordinaryResumeSourcePreparations.get(preparedSources);

  if (!preparation || preparation.session !== session)
    throw new RenderFault(
      "resume-source",
      "Ordinary capture requires its issuer-owned readiness handle",
    );

  assertOrdinaryResumeSession(session, preparation.state);

  if (preparation.used)
    throw new RenderFault("resume-source", "Ordinary source readiness was already consumed");

  preparation.used = true;
  preparation.recheck();
  return preparation;
}

function createPendingOrdinaryResumeCapture(
  preparation: OrdinaryResumeSourcePreparationState,
  snapshot: ServerResumeRecord,
  build: OrdinaryResumeCaptureBuildState,
  publication?: PreparedProgressiveCapturePublicationV1,
): PreparedOrdinaryResumeCapture {
  const state = preparation.state;

  if (ordinaryResumeCaptureCandidates.has(state))
    throw new RenderFault("resume-source", "Another ordinary capture is still pending");

  let phase: "pending" | "native-published" | "committed" | "discarded" = "pending";
  let candidate: PreparedOrdinaryResumeCapture | undefined;
  const recheck = (): void => {
    if (
      !candidate ||
      phase !== "pending" ||
      ordinaryResumeCaptureCandidates.get(state) !== candidate
    )
      throw new RenderFault("resume-source", "The ordinary capture candidate is no longer pending");

    preparation.recheck();
    publication?.recheck();
  };
  const commit = (): void => {
    recheck();

    if (!publication) {
      phase = "committed";
      ordinaryResumeCaptureCandidates.delete(state);
      return;
    }

    const nativeCommit = publication.seal?.();

    if (!nativeCommit)
      throw new RenderFault("resume-source", "The ordinary Native capture became stale");

    nativeCommit.publish();
    phase = "native-published";
    publication.publish();
    phase = "committed";
    ordinaryResumeCaptureCandidates.delete(state);

    const failures: unknown[] = [];

    try {
      nativeCommit.notifications.deliver();
    } catch (reason) {
      failures.push(reason);
    }

    try {
      publication.notify();
    } catch (reason) {
      failures.push(reason);
    }

    try {
      build.sealGraph?.();
    } catch (reason) {
      failures.push(reason);
    }

    if (failures.length === 1) throw failures[0];

    if (failures.length > 1)
      throw new AggregateError(failures, "Ordinary capture publication notification failed", {
        cause: failures[0],
      });
  };
  const discard = (): void => {
    if (phase !== "pending") return;
    phase = "discarded";
    ordinaryResumeCaptureCandidates.delete(state);
    const failures: unknown[] = [];

    try {
      build.native?.discard();
    } catch (reason) {
      failures.push(reason);
    }

    try {
      build.discardGraph?.();
    } catch (reason) {
      failures.push(reason);
    }

    try {
      build.discardSources?.();
    } catch (reason) {
      failures.push(reason);
    }

    if (failures.length === 1) throw failures[0];

    if (failures.length > 1)
      throw new AggregateError(failures, "Ordinary capture cleanup failed", { cause: failures[0] });
  };

  candidate = Object.freeze({
    snapshot,
    ...(build.native ? { retired: build.native.retired } : {}),
    recheck,
    commit,
    discard,
  });
  ordinaryResumeCaptureCandidates.set(state, candidate);
  return candidate;
}

function buildOrdinaryResumeCapture(
  preparation: OrdinaryResumeSourcePreparationState,
  build: OrdinaryResumeCaptureBuildState,
): PreparedOrdinaryResumeCapture {
  const { session, state } = preparation;

  build.discardSources = preparation.discardFeedStages;
  assertOrdinaryResumeSession(session, state);
  preparation.recheck();

  if (state.rootOutputSet) assertServerStructuralOutputPrepared(state.rootOutput);

  if (!preparation.hasMetadata && preparation.requiredSources.length === 0) {
    const snapshot: ServerResumeRecord = {
      version: 1,
      identity: session.identity,
      graph: encodeServerResumeGraph(
        snapshotRecords(state, false, preparation.rawInputs, undefined),
        session.owner.context,
      ),
    };

    return createPendingOrdinaryResumeCapture(preparation, snapshot, build);
  }

  const records = preparation.records.map(([, record]) => record);
  const snapshotComponent = createComponentRecordSnapshotter(
    state,
    false,
    true,
    preparation.rawInputs,
    preparation.bridgeValues,
  );
  const components = records.map((record) => snapshotComponent(record));
  const encoder = createResumeGraphEncoderSessionWithRecipes<never>(
    sessionOwnerContext(state),
    () => undefined,
  );
  const slots = new Map<object, unknown>();

  function registerSource(readable: object): RequiredRouteSourcePrior;
  function registerSource(readable: object, slot: unknown): void;
  function registerSource(readable: object, slot?: unknown): RequiredRouteSourcePrior | void {
    if (arguments.length === 1)
      return slots.has(readable)
        ? { present: true, source: readable, slot: slots.get(readable) }
        : { present: false };

    slots.set(readable, slot);
  }

  const capture: { required: ReturnType<typeof prepareRecordedRequiredTransfer> } = {
    required: undefined,
  };
  let prepared: ReturnType<typeof encoder.prepare> | undefined;

  prepared = encoder.prepare(components, (encode) => {
    capture.required = prepareRecordedRequiredTransfer(
      state,
      records,
      encode,
      registerSource,
      "ordinary",
      (plan) => {
        build.native = plan;
      },
      new Map(
        preparation.records.map(([, record]) => [
          record,
          preparation.rawInputs.get(record)!.sourceRoots,
        ]),
      ),
      preparation.feedStages,
      preparation.feedStoreCheckpoints,
      components,
    );
    const transfer = capture.required?.transfer;

    return transfer;
  });
  build.discardGraph = () => prepared?.discard();
  build.sealGraph = () => encoder.seal();

  if (
    !capture.required?.plan ||
    !capture.required.transfer ||
    prepared.delta.requiredTransfer !== capture.required.transfer
  )
    throw new RenderFault(
      "resume-source",
      "Ordinary metadata has no genuine same-arena Native capture",
    );

  const native = capture.required.plan;
  const publication = prepareFramePublication(
    { ...prepared, native, sourceGuard: capture.required.guard },
    () => {
      assertOrdinaryResumeSession(session, state);
      preparation.recheck();
    },
    () => {},
  );
  const asyncBoundaries = state.rootOutputSet
    ? reachableServerProgressiveAsyncBoundaries(session.owner, state.rootOutput)
    : [];
  const snapshot: ServerResumeRecord = {
    version: 1,
    identity: session.identity,
    ...(asyncBoundaries.length ? { asyncBoundaries } : {}),
    graph: {
      version: 1,
      root: prepared.delta.root,
      objects: prepared.delta.objects,
      requiredTransfer: prepared.delta.requiredTransfer,
    },
  };

  return createPendingOrdinaryResumeCapture(preparation, snapshot, build, publication);
}

async function cleanupOrdinaryResumeCaptureBuild(
  build: OrdinaryResumeCaptureBuildState,
  reason: unknown,
): Promise<never> {
  const failures: unknown[] = [];

  try {
    build.native?.discard();
  } catch (cleanup) {
    failures.push(cleanup);
  }

  try {
    build.discardGraph?.();
  } catch (cleanup) {
    failures.push(cleanup);
  }

  try {
    build.discardSources?.();
  } catch (cleanup) {
    failures.push(cleanup);
  }

  if (build.native?.retired) {
    try {
      await build.native.retired;
    } catch (cleanup) {
      failures.push(cleanup);
    }
  }

  if (failures.length)
    throw new AggregateError([reason, ...failures], "Ordinary capture preparation cleanup failed", {
      cause: reason,
    });

  throw reason;
}

const nativeOrdinaryPromiseThen = Promise.prototype.then;
const nativeOrdinaryReflectApply = Reflect.apply;

function observeSynchronousOrdinaryRetirement(retired: Promise<void> | undefined): void {
  if (retired)
    nativeOrdinaryReflectApply(nativeOrdinaryPromiseThen, retired, [undefined, () => undefined]);
}

function cleanupOrdinaryResumeCaptureBuildSync(
  build: OrdinaryResumeCaptureBuildState,
  reason: unknown,
): never {
  const failures: unknown[] = [];

  try {
    observeSynchronousOrdinaryRetirement(build.native?.retired);
  } catch (cleanup) {
    failures.push(cleanup);
  }

  try {
    build.native?.discard();
  } catch (cleanup) {
    failures.push(cleanup);
  }

  try {
    build.discardGraph?.();
  } catch (cleanup) {
    failures.push(cleanup);
  }

  try {
    build.discardSources?.();
  } catch (cleanup) {
    failures.push(cleanup);
  }

  if (failures.length)
    throw new AggregateError([reason, ...failures], "Ordinary capture preparation cleanup failed", {
      cause: reason,
    });

  throw reason;
}

/** @internal Prepare a same-arena ordinary graph and leave Native publication pending. */
export async function prepareOrdinaryResumeCapture(
  session: ServerRenderSession,
  preparedSources: PreparedOrdinaryResumeSources,
): Promise<PreparedOrdinaryResumeCapture> {
  const build: OrdinaryResumeCaptureBuildState = { discardSources: preparedSources.discard };

  try {
    const preparation = assertPreparedOrdinaryResumeSources(session, preparedSources);

    build.discardSources = preparation.discardFeedStages;
    return buildOrdinaryResumeCapture(preparation, build);
  } catch (reason) {
    return cleanupOrdinaryResumeCaptureBuild(build, reason);
  }
}

function snapshotRecords(
  session: ServerSessionState,
  route = false,
  preparedInputs?: ReadonlyMap<PendingComponentRecord, OrdinaryResumeCaptureInputs>,
  stagedBridgeValues?: ReadonlyMap<ResumeBindingBridge, StagedResumeBridgeValue>,
): readonly ComponentResumeRecord[] {
  const snapshot = createComponentRecordSnapshotter(
    session,
    route,
    route,
    preparedInputs,
    stagedBridgeValues,
  );

  return [...session.records.values()].map((record) => snapshot(record));
}

function assertServerStructuralOutputPrepared(output: Rendered): void {
  const pending: unknown[] = [output];
  const seen = new WeakSet<object>();

  while (pending.length) {
    const value = pending.pop();

    if (Array.isArray(value)) {
      if (seen.has(value)) continue;
      seen.add(value);

      for (const child of value) pending.push(child);

      continue;
    }

    if (typeof value !== "object" || value === null || seen.has(value)) continue;
    seen.add(value);

    const reference = serverRenderReference(value);

    if (!reference) continue;

    const structural = serverStructuralRegions.get(value);

    if (structural && (!structural.segments?.length || structural.revision < 1))
      throw new RenderFault(
        "resume-structure",
        "A reachable structural region was captured before Host layout preparation",
      );

    if (reference.kind === "component") pending.push(reference.output);
    else {
      const node = value as ServerNode;

      if (node.type !== "text") for (const child of node.children) pending.push(child);
    }
  }
}

/**
 * Record one actual server component occurrence and render its generated output.
 * Ordinary browser mounts call only `render`; no capture work changes that path.
 */
export function captureComponent<T extends Rendered>(
  owner: Owner,
  componentId: string,
  continuationId: string,
  captures: () => readonly ResumeCapture[],
  render: () => T,
  sourceRoots?: () => readonly { readonly use: ResumeSourceUse; readonly source: unknown }[],
): T {
  const session = serverSessions.get(owner.context);

  if (session) {
    owner.assertActive();
    assertServerSessionDataBindingReady(session);
    session.renderStarted = true;

    if (session.records.has(owner))
      throw new RenderFault("resume-component", "A component occurrence was captured twice");

    const record: PendingComponentRecord = {
      owner: owner.identity,
      parent: owner.parent?.identity ?? null,
      ancestry: ownerAncestry(owner),
      componentId,
      continuationId,
      captures,
      effects: session.effects.get(owner) ?? [],
      sourceRoots,
    };

    session.records.set(owner, record);

    owner.onRelease(() => {
      session.records.delete(owner);

      session.effects.delete(owner);
      session.nativeRanges.delete(owner.identity);
    });
  }

  return render();
}

function ownerAncestry(owner: Owner): string[] {
  const ancestry: string[] = [];

  for (let parent = owner.parent; parent; parent = parent.parent) ancestry.unshift(parent.identity);

  return ancestry;
}

/** @internal Read one actual base Feed joined to this metadata occurrence. */
/** @internal Read one actual base or reduce-projection Feed joined to this metadata occurrence. */
export function readResumeFeedCapture(
  owner: Owner,
  record: Pick<ComponentResumeRecord, "owner" | "componentId" | "captures">,
  bindingId: string,
  captureId: string,
  sourceOwnerId: string,
  useId: string,
  componentId: string,
  occurrence: string,
  rank: number,
): unknown {
  owner.assertActive();
  const candidate = sourceCandidatesByOwner.get(owner);

  if (
    !candidate ||
    candidate.kind !== "ordinary" ||
    candidate.owners.get(owner.identity) !== owner ||
    readOwnResumeField(record as object, "owner").value !== owner.identity ||
    !bindingId ||
    !captureId ||
    sourceOwnerId !== owner.identity ||
    !useId ||
    !componentId ||
    !occurrence ||
    !Number.isSafeInteger(rank) ||
    rank < 0
  )
    throw new RenderFault(
      "resume-source",
      "A Feed metadata binding has no exact same-Owner ordinary candidate",
    );

  candidate.assertCurrent();

  const captureTable = readOwnResumeField(record as object, "captures");

  if (!captureTable.present)
    throw new RenderFault("resume-source", "A Feed binding has no capture table");

  const captures = readDenseOrdinaryResumeArray(captureTable.value, "component captures");
  let sourceCapture: object | undefined;
  let metadataCapture: object | undefined;
  let sourceCallsCapture: object | undefined;
  let sourceEventsCapture: object | undefined;

  for (const item of captures) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
    const id = readOwnResumeField(item, "id").value;

    if (id === captureId) {
      if (sourceCapture) throw new RenderFault("resume-source", "A Feed capture id is duplicated");
      sourceCapture = item;
    }

    if (id === "hesperia:metadata-calls") {
      if (metadataCapture) throw new RenderFault("metadata-source", "Metadata rows are duplicated");
      metadataCapture = item;
    }

    if (id === "hesperia:source-calls") {
      if (sourceCallsCapture)
        throw new RenderFault("resume-source", "Source-call rows are duplicated");

      sourceCallsCapture = item;
    }

    if (id === "hesperia:source-events") {
      if (sourceEventsCapture)
        throw new RenderFault("resume-source", "Source-event rows are duplicated");

      sourceEventsCapture = item;
    }
  }

  const alias = sourceCapture
    ? readOwnResumeField(sourceCapture, "sourceUseAlias").value
    : undefined;

  if (
    !sourceCapture ||
    (alias !== "base-feed" && alias !== "projected-feed") ||
    readOwnResumeField(sourceCapture, "bindingId").value !== bindingId ||
    readOwnResumeField(sourceCapture, "kind").value !== "value" ||
    readOwnResumeField(sourceCapture, "value").value !== undefined ||
    readOwnResumeField(sourceCapture, "sourceKind").value !== "feed" ||
    readOwnResumeField(sourceCapture, "sourceOwnerId").value !== sourceOwnerId ||
    readOwnResumeField(sourceCapture, "sourceConsumerOwnerId").value !== owner.identity ||
    readOwnResumeField(sourceCapture, "sourceUseId").value !== useId ||
    readOwnResumeField(sourceCapture, "sourceComponentId").value !== componentId ||
    !metadataCapture ||
    !sourceCallsCapture ||
    !sourceEventsCapture
  )
    throw new RenderFault(
      "resume-source",
      "A Feed capture lost its exact normalized metadata source marker",
    );

  const metadataValue = readOwnResumeField(metadataCapture, "value");

  if (!metadataValue.present) throw new RenderFault("metadata-source", "Metadata rows are absent");
  const metadataRows = readDenseOrdinaryResumeArray(metadataValue.value, "metadata rows");
  let metadataRow: object | undefined;

  for (const item of metadataRows) {
    if (
      typeof item !== "object" ||
      item === null ||
      Array.isArray(item) ||
      readOwnResumeField(item, "occurrence").value !== occurrence ||
      readOwnResumeField(item, "rank").value !== rank
    )
      continue;

    if (metadataRow)
      throw new RenderFault("metadata-source", "A metadata occurrence is duplicated");

    metadataRow = item;
  }

  if (!metadataRow)
    throw new RenderFault("metadata-source", "A Feed binding has no exact metadata occurrence");

  const bindingTable = readOwnResumeField(metadataRow, "bindings");

  if (!bindingTable.present)
    throw new RenderFault("metadata-source", "A metadata occurrence has no binding table");

  const bindings = readDenseOrdinaryResumeArray(bindingTable.value, "metadata bindings");
  let bindingRow: object | undefined;

  for (const item of bindings) {
    if (
      typeof item !== "object" ||
      item === null ||
      Array.isArray(item) ||
      readOwnResumeField(item, "bindingId").value !== bindingId ||
      readOwnResumeField(item, "captureId").value !== captureId
    )
      continue;

    if (bindingRow)
      throw new RenderFault("metadata-source", "A metadata Feed binding is duplicated");

    bindingRow = item;
  }

  if (
    !bindingRow ||
    readOwnResumeField(bindingRow, "sourceUseAlias").value !== alias ||
    readOwnResumeField(bindingRow, "sourceOwnerId").value !== sourceOwnerId ||
    readOwnResumeField(bindingRow, "sourceConsumerOwnerId").value !== owner.identity ||
    readOwnResumeField(bindingRow, "sourceUseId").value !== useId ||
    readOwnResumeField(bindingRow, "sourceComponentId").value !== componentId
  )
    throw new RenderFault(
      "metadata-source",
      "A Feed binding changed its exact metadata row coordinates",
    );

  const candidateSource = resolveActualResumeSource(owner, useId, componentId, "feed");
  const baseArguments = ordinaryResumeFeedArguments
    .get(candidate)
    ?.get(ordinaryResumeQueryArgumentKey(owner.identity, useId));
  const projectionArguments = ordinaryResumeFeedProjectionArguments
    .get(candidate)
    ?.get(ordinaryResumeQueryArgumentKey(owner.identity, useId));
  const supplied = alias === "base-feed" ? baseArguments : projectionArguments;

  if (!supplied || supplied.ownerId !== owner.identity || supplied.componentId !== componentId)
    throw new RenderFault(
      "resume-source",
      "A Feed binding has no same-candidate argument or policy row",
    );

  if (alias === "projected-feed") {
    if (
      projectionArguments!.record !== record ||
      readOwnResumeField(record as object, "componentId").value !== componentId
    )
      throw new RenderFault(
        "resume-capture",
        "A projected Feed metadata row has another admitted component record",
      );

    const token = readOwnResumeField(sourceCapture as object, "bridgeToken");
    const mutable = readOwnResumeField(sourceCapture as object, "bridgeMutable");
    const admitted = projectionArguments!.sourceCaptures.find(
      (entry) => entry.bindingId === bindingId && entry.captureId === captureId,
    );

    if (
      !admitted ||
      !token.present ||
      token.value !== admitted.bridgeToken ||
      !mutable.present ||
      mutable.value !== admitted.bridgeMutable
    )
      throw new RenderFault(
        "resume-capture",
        "A projected Feed metadata binding lost its admitted bridge row",
      );

    recheckOrdinaryFeedProjectionCaptureBindings(
      projectionArguments!.record,
      projectionArguments!.sourceCaptures,
    );
  }

  const sourceCallValue = readOwnResumeField(sourceCallsCapture, "value");
  const sourceEventValue = readOwnResumeField(sourceEventsCapture, "value");

  if (!sourceCallValue.present || !sourceEventValue.present)
    throw new RenderFault("resume-source", "A Feed binding has no source-event tables");

  const sourceCalls = readDenseOrdinaryResumeArray(sourceCallValue.value, "source-call rows");
  const sourceEvents = readDenseOrdinaryResumeArray(sourceEventValue.value, "source-event rows");
  const findCallRow = (
    rowOwner: string,
    rowUse: string,
    rowComponent: string,
    argumentCount: number,
  ): object => {
    let found: object | undefined;

    for (const item of sourceCalls) {
      if (
        typeof item !== "object" ||
        item === null ||
        Array.isArray(item) ||
        readOwnResumeField(item, "kind").value !== "feed" ||
        readOwnResumeField(item, "ownerId").value !== rowOwner ||
        readOwnResumeField(item, "useId").value !== rowUse ||
        readOwnResumeField(item, "componentId").value !== rowComponent ||
        readOwnResumeField(item, "argumentCount").value !== argumentCount
      )
        continue;

      if (found) throw new RenderFault("resume-source", "A Feed source-call row is duplicated");
      found = item;
    }

    if (!found) throw new RenderFault("resume-source", "A Feed source-call row is absent");
    return found;
  };
  const feedCallRow = findCallRow(owner.identity, useId, componentId, supplied.argumentArity);
  const feedEventIndex = (target: object): number => {
    let found = -1;

    for (let index = 0; index < sourceEvents.length; index++) {
      if (sourceEvents[index] !== target) continue;
      if (found >= 0) throw new RenderFault("resume-source", "A Feed event row is duplicated");
      found = index;
    }

    return found;
  };
  let baseCallRow: object | undefined;

  if (alias === "projected-feed") {
    const projection = projectionArguments!;
    const baseSource = resolveActualResumeSource(
      owner,
      projection.baseUseId,
      projection.baseComponentId,
      "feed",
    );

    if (
      baseSource.actual === candidateSource.actual ||
      baseSource.owner !== owner ||
      baseSource.use.component !== componentId
    )
      throw new RenderFault(
        "resume-source",
        "A projected Feed capture lost its actual same-group base",
      );

    const baseArgs = ordinaryResumeFeedArguments
      .get(candidate)
      ?.get(ordinaryResumeQueryArgumentKey(owner.identity, projection.baseUseId));

    if (!baseArgs || baseArgs.componentId !== projection.baseComponentId)
      throw new RenderFault(
        "resume-source",
        "A projected Feed capture has no selected base argument row",
      );

    baseCallRow = findCallRow(
      owner.identity,
      projection.baseUseId,
      projection.baseComponentId,
      baseArgs.argumentArity,
    );
  }

  let metadataEventIndex = -1;

  for (let index = 0; index < sourceEvents.length; index++) {
    if (sourceEvents[index] !== metadataRow) continue;

    if (metadataEventIndex >= 0)
      throw new RenderFault("metadata-source", "A metadata event row is duplicated");

    metadataEventIndex = index;
  }

  const feedEventIndexValue = feedEventIndex(feedCallRow);

  if (
    metadataEventIndex < 0 ||
    feedEventIndexValue < 0 ||
    feedEventIndexValue >= metadataEventIndex
  )
    throw new RenderFault(
      "resume-source",
      "A Feed event is not the exact earlier producer for this metadata occurrence",
    );

  if (baseCallRow) {
    const baseEventIndex = feedEventIndex(baseCallRow);

    if (baseEventIndex < 0 || baseEventIndex >= feedEventIndexValue)
      throw new RenderFault(
        "resume-source",
        "A projected Feed event has no earlier exact base event",
      );
  }

  const feed = readActualFeedPreparation(owner, candidateSource.actual, candidateSource.use);

  if (
    !candidateSource.feed ||
    !feed ||
    candidateSource.feed.receipt !== feed.receipt ||
    candidateSource.feed.facts !== feed.facts ||
    candidateSource.owner !== owner ||
    candidateSource.use.kind !== "feed" ||
    candidateSource.actual !== feed.view ||
    feed.checkedUse !== candidateSource.use
  )
    throw new RenderFault(
      "resume-source",
      "A Feed binding has no joined actual candidate and Data source",
    );

  if (alias === "base-feed") {
    if (feed.baseGroup.baseView !== feed.view)
      throw new RenderFault("resume-source", "A base Feed binding resolved to a projection");

    const witness = candidateFeedCapabilityWitnesses.get(candidate)?.get(candidateSource);

    if (!witness || witness.source !== candidateSource || witness.owner !== owner)
      throw new RenderFault("resume-source", "A base Feed binding lost its candidate capability");

    recheckCandidateFeedCapabilityWitness(candidate, witness);
  } else {
    if (feed.baseGroup.baseView === feed.view)
      throw new RenderFault("resume-source", "A projected Feed binding resolved to its base");

    const witness = candidateFeedProjectionCapabilityWitnesses.get(candidate)?.get(candidateSource);

    if (
      !witness ||
      witness.source !== candidateSource ||
      witness.owner !== owner ||
      witness.projectUse !== candidateSource.use ||
      witness.baseUse.id !== projectionArguments!.baseUseId ||
      witness.projectionOrdinal !== projectionArguments!.projectionOrdinal
    )
      throw new RenderFault(
        "resume-source",
        "A projected Feed binding lost its candidate capability",
      );

    recheckCandidateFeedProjectionCapabilityWitness(candidate, witness, false);
    const baseWitness = candidateFeedCapabilityWitnesses.get(candidate)?.get(witness.baseSource);

    if (!baseWitness || baseWitness.source !== witness.baseSource)
      throw new RenderFault(
        "resume-source",
        "A projected Feed binding lost its actual base capability",
      );

    recheckCandidateFeedCapabilityWitness(candidate, baseWitness, false);
  }

  feed.recheck();
  candidate.assertCurrent();
  return candidateSource.actual;
}

/** Resolve a Channel alias only on its original component and use. @internal */
export function readResumeChannelCapture(
  owner: Owner,
  record: Pick<ComponentResumeRecord, "captures">,
  id: string,
  useId: string,
  componentId: string,
): unknown {
  owner.assertActive();
  const captures = record.captures.filter((candidate) => candidate.id === id);
  const capture = captures[0];
  const entry = pageChannels.get(owner)?.get(useId);
  const candidate = preparingSourceCandidates.get(owner) ?? sourceCandidatesByOwner.get(owner);

  if (
    captures.length !== 1 ||
    !capture ||
    capture.value !== undefined ||
    capture.kind !== "value" ||
    capture.sourceKind !== "channel" ||
    capture.sourceUseAlias !== "channel" ||
    capture.sourceOwnerId !== owner.identity ||
    capture.sourceConsumerOwnerId !== owner.identity ||
    capture.sourceUseId !== useId ||
    capture.sourceComponentId !== componentId ||
    !candidate ||
    !entry ||
    !entry.recheck ||
    entry.candidate !== candidate ||
    entry.owner !== owner ||
    !entry.source ||
    resolveActualResumeSource(owner, useId, componentId, "channel") !== entry.source
  )
    throw new RenderFault("resume-source", "A Channel alias has no checked receiver");

  entry.recheck();

  return entry.source.actual;
}

/** Restore a generated capture once. References to a state slot share its accessor. */
export function readResumeCapture(
  owner: Owner,
  record: Pick<ComponentResumeRecord, "captures">,
  id: string,
): unknown {
  owner.assertActive();

  const capture = record.captures.find((capture) => capture.id === id);

  if (!capture) throw new RenderFault("resume-capture", `Required resume capture ${id} is missing`);

  if (capture.dormantMutation !== undefined) {
    const prepared = dormantMutationReceivers.get(owner)?.current?.captures.get(capture);

    if (!prepared)
      throw new RenderFault("resume-source", "A Mutation capture was not prepared for this Owner");

    return prepared.task;
  }

  if (capture.sourceUseAlias === "channel") {
    if (!capture.sourceUseId || !capture.sourceComponentId)
      throw new RenderFault("resume-source", "The Channel alias is incomplete");

    return readResumeChannelCapture(
      owner,
      record,
      id,
      capture.sourceUseId,
      capture.sourceComponentId,
    );
  }

  if (capture.sourceUseAlias === "awaited") {
    const prepared = preparedAwaitedQueryCaptures.get(capture);

    if (
      !prepared ||
      prepared.consumer !== owner ||
      prepared.captureId !== capture.id ||
      prepared.alias.owner !== owner ||
      prepared.alias.id !== capture.sourceAliasId ||
      prepared.accessor !== prepared.alias.accessor ||
      prepared.candidate.owners.get(owner.identity) !== owner ||
      prepared.candidate.owners.get(prepared.source.owner.identity) !== prepared.source.owner ||
      prepared.source.use.id !== capture.sourceUseId ||
      prepared.source.use.component !== capture.sourceComponentId ||
      prepared.source.owner.identity !== capture.sourceOwnerId ||
      prepared.consumer.identity !== capture.sourceConsumerOwnerId
    )
      throw new RenderFault(
        "resume-source",
        "An awaited Query capture has no current receiver alias",
      );

    prepared.candidate.assertCurrent();
    owner.assertActive();
    prepared.source.owner.assertActive();
    prepared.query.recheckSourceAliases();
    return prepared.accessor;
  }

  if (capture.sourceUseAlias === "base-feed") {
    const candidate = sourceCandidatesByOwner.get(owner);

    if (
      !candidate ||
      candidate.kind !== "ordinary" ||
      candidate.owners.get(owner.identity) !== owner ||
      capture.kind !== "value" ||
      capture.sourceKind !== "feed" ||
      capture.sourceOwnerId !== owner.identity ||
      capture.sourceConsumerOwnerId !== owner.identity ||
      typeof capture.sourceUseId !== "string" ||
      !capture.sourceUseId ||
      typeof capture.sourceComponentId !== "string" ||
      !capture.sourceComponentId ||
      capture.value !== undefined
    )
      throw new RenderFault(
        "resume-source",
        "A Feed capture has no same-Owner ordinary candidate source",
      );

    candidate.assertCurrent();
    const source = resolveActualResumeSource(
      owner,
      capture.sourceUseId,
      capture.sourceComponentId,
      "feed",
    );
    const supplied = ordinaryResumeFeedArguments
      .get(candidate)
      ?.get(ordinaryResumeQueryArgumentKey(owner.identity, capture.sourceUseId));
    const witness = candidateFeedCapabilityWitnesses.get(candidate)?.get(source);
    const feed = readActualFeedPreparation(owner, source.actual, source.use);

    if (
      !supplied ||
      supplied.ownerId !== owner.identity ||
      supplied.componentId !== capture.sourceComponentId ||
      !witness ||
      witness.source !== source ||
      source.owner !== owner ||
      source.actual !== feed?.view ||
      !feed ||
      !source.feed ||
      source.feed.receipt !== feed.receipt ||
      source.feed.facts !== feed.facts ||
      feed.checkedUse !== source.use ||
      feed.baseGroup.baseView !== feed.view
    )
      throw new RenderFault(
        "resume-source",
        "A Feed capture lost its actual candidate source and call row",
      );

    recheckCandidateFeedCapabilityWitness(candidate, witness, false);
    feed.recheck();
    candidate.assertCurrent();
    return source.actual;
  }

  if (capture.sourceUseAlias === "projected-feed") {
    const candidate = sourceCandidatesByOwner.get(owner);

    if (
      !candidate ||
      candidate.kind !== "ordinary" ||
      candidate.owners.get(owner.identity) !== owner ||
      capture.kind !== "value" ||
      capture.sourceKind !== "feed" ||
      capture.sourceOwnerId !== owner.identity ||
      capture.sourceConsumerOwnerId !== owner.identity ||
      typeof capture.sourceUseId !== "string" ||
      !capture.sourceUseId ||
      typeof capture.sourceComponentId !== "string" ||
      !capture.sourceComponentId ||
      capture.value !== undefined
    )
      throw new RenderFault(
        "resume-source",
        "A projected Feed capture has no same-Owner ordinary candidate source",
      );

    candidate.assertCurrent();
    const source = resolveActualResumeSource(
      owner,
      capture.sourceUseId,
      capture.sourceComponentId,
      "feed",
    );
    const supplied = ordinaryResumeFeedProjectionArguments
      .get(candidate)
      ?.get(ordinaryResumeQueryArgumentKey(owner.identity, capture.sourceUseId));
    const witness = candidateFeedProjectionCapabilityWitnesses.get(candidate)?.get(source);
    const feed = readActualFeedPreparation(owner, source.actual, source.use);
    const recordOwner = readOwnResumeField(record as object, "owner").value;
    const recordComponent = readOwnResumeField(record as object, "componentId").value;
    const captureId = readOwnResumeField(capture as object, "id").value;
    const bindingId = readOwnResumeField(capture as object, "bindingId").value;
    const bridgeToken = readOwnResumeField(capture as object, "bridgeToken");
    const bridgeMutable = readOwnResumeField(capture as object, "bridgeMutable");
    let admittedBinding: OrdinaryResumeFeedProjectionBinding | undefined;

    if (supplied)
      for (const binding of supplied.sourceCaptures)
        if (binding.bindingId === bindingId && binding.captureId === captureId) {
          if (admittedBinding)
            throw new RenderFault(
              "resume-capture",
              "A projected Feed capture binding is duplicated",
            );

          admittedBinding = binding;
        }

    if (
      !supplied ||
      supplied.record !== record ||
      recordOwner !== owner.identity ||
      recordComponent !== capture.sourceComponentId ||
      supplied.componentId !== capture.sourceComponentId ||
      typeof captureId !== "string" ||
      typeof bindingId !== "string" ||
      !admittedBinding ||
      !bridgeToken.present ||
      bridgeToken.value !== admittedBinding.bridgeToken ||
      !bridgeMutable.present ||
      bridgeMutable.value !== admittedBinding.bridgeMutable ||
      !witness ||
      witness.source !== source ||
      witness.owner !== owner ||
      source.owner !== owner ||
      source.actual !== feed?.view ||
      !feed ||
      !source.feed ||
      source.feed.receipt !== feed.receipt ||
      source.feed.facts !== feed.facts ||
      feed.checkedUse !== source.use ||
      feed.baseGroup.baseView === feed.view
    )
      throw new RenderFault(
        "resume-source",
        "A projected Feed capture lost its admitted record and actual candidate source",
      );

    recheckOrdinaryFeedProjectionCaptureBindings(supplied.record, supplied.sourceCaptures);
    recheckCandidateFeedProjectionCapabilityWitness(candidate, witness, false);
    const baseWitness = candidateFeedCapabilityWitnesses.get(candidate)?.get(witness.baseSource);

    if (!baseWitness || baseWitness.source !== witness.baseSource)
      throw new RenderFault(
        "resume-source",
        "A projected Feed capture lost its actual base capability",
      );

    recheckCandidateFeedCapabilityWitness(candidate, baseWitness, false);
    feed.recheck();
    candidate.assertCurrent();
    return source.actual;
  }

  if (capture.sourceSlot !== undefined) {
    if (
      typeof capture.sourceSlot !== "string" ||
      !capture.sourceSlot ||
      typeof capture.sourceUseId !== "string" ||
      !capture.sourceUseId ||
      typeof capture.sourceComponentId !== "string" ||
      !capture.sourceComponentId ||
      (capture.sourceKind !== "state" && capture.sourceKind !== "derived") ||
      (capture.sourceProjection !== "accessor" && capture.sourceProjection !== "native")
    )
      throw new RenderFault(
        "resume-source",
        "A lexical source capture lost its checked slot identity",
      );

    return preparingResumeSourceOwners.has(owner)
      ? readPreparedResumeSourceProjection(
          owner,
          capture.sourceSlot,
          capture.sourceUseId,
          capture.sourceComponentId,
          capture.sourceKind,
          capture.sourceProjection,
        )
      : readValidatedCapturedReactiveSource(owner, capture);
  }

  let value = capture.value;

  if (preparedResumeInputs.has(record)) value = materializePreparedResumeOperand(value);

  if (routeMappings.has(owner.context) && capture.kind !== "state") return value;

  if (capture.binding) {
    if (
      typeof value !== "object" ||
      value === null ||
      !("optional" in value) ||
      typeof value.optional !== "boolean" ||
      !("owner" in value) ||
      typeof value.owner !== "string"
    )
      throw new RenderFault("resume-binding", "Invalid recorded binding identity");

    const bindings = restoredBindings.get(owner.context) ?? new WeakMap<object, Binding<unknown>>();
    let binding = bindings.get(value);

    if (!binding) {
      const creator = originOwner(owner, value.owner);

      binding = value.optional ? createBinding(creator, true) : createBinding(creator, false);

      bindings.set(value, binding);
    }

    restoredBindings.set(owner.context, bindings);

    value = binding;
  } else if (capture.kind === "state") {
    if (
      readActualReactiveConstruction(owner, value) ||
      readActualResumeSource(owner.context, value)
    )
      return value;

    if (
      typeof capture.value !== "object" ||
      capture.value === null ||
      !("value" in capture.value) ||
      !("owner" in capture.value) ||
      typeof capture.value.owner !== "string" ||
      !("site" in capture.value) ||
      typeof capture.value.site !== "string"
    )
      throw new RenderFault("resume-state", "A resumed state capture has no transferred value");

    const states = restoredStates.get(owner.context) ?? new WeakMap<object, unknown>();

    value = states.get(capture.value);

    if (!value) {
      value = createClient(originOwner(owner, capture.value.owner)).state(capture.value.value);

      states.set(capture.value, value);
    }

    restoredStates.set(owner.context, states);
  } else if (capture.mappedProps && typeof value === "object" && value !== null) {
    const props = restoredProps.get(owner.context) ?? new WeakMap<object, unknown>();

    if (!props.has(value)) props.set(value, restoreMappedProps(owner, value));

    value = props.get(value);

    restoredProps.set(owner.context, props);
  }

  return value;
}

/** Record server effect captures without evaluating the effect callback. */
export function recordResumeEffect(
  owner: Owner,
  id: string,
  captures: () => readonly ResumeCapture[],
): void {
  const session = serverSessions.get(owner.context);

  if (!session) return;

  owner.assertActive();

  const effects = session.effects.get(owner) ?? [];

  effects.push({ id, captures });

  session.effects.set(owner, effects);
}

function serverTextContentValue(value: unknown): string {
  if (value === null || value === undefined) return "";

  return `${value as string | number | bigint | boolean | object}`;
}

function assertServerTemplateTextContentRepresentable(
  tag: string,
  namespace: string | undefined,
  textContent: string,
): void {
  if (
    tag.toLowerCase() !== "template" ||
    (namespace !== undefined && namespace !== "http://www.w3.org/1999/xhtml") ||
    textContent.length === 0
  )
    return;

  throw new RenderFault(
    "server-output",
    "A nonempty template.textContent write creates ordinary childNodes " +
      "that cannot roundtrip through template.content serialization",
  );
}

/** @internal Produce server native output without resolving any browser capability. */
export function serverElement(
  owner: Owner,
  tag: string,
  props: Readonly<Record<string, unknown>>,
  children: readonly Rendered[],
  namespace?: string,
  occurrence?: string,
): ServerNode {
  owner.assertActive();

  startServerRender(owner);

  if (["iframe", "embed", "object"].includes(tag.toLowerCase()))
    throw new RenderFault(
      "embed-required",
      "Use Hesperia's official Embed component instead of creating embedded-document elements directly",
    );

  const attributes: Record<string, unknown> = Object.create(null) as Record<string, unknown>;

  let hasTextContent = false;
  let textContent = "";

  for (const [name, value] of Object.entries(props)) {
    if (name === "key" || name === "bind" || name.startsWith("on:")) continue;

    const current = isDynamic(value) ? value.read() : value;

    if (name === "textContent") {
      textContent = serverTextContentValue(current);
      hasTextContent = true;

      continue;
    }

    attributes[name] = current;
  }

  assertServerTemplateTextContentRepresentable(tag, namespace, textContent);

  const childrenWithTextContent = hasTextContent
    ? [serverText(owner, () => textContent), ...children]
    : children;

  const node: ServerNode = {
    type: "element",
    ...(occurrence === undefined ? {} : { key: resumeNodeKey(owner, occurrence) }),
    tag,
    ...(namespace === undefined ? {} : { namespace }),
    attributes,
    children: childrenWithTextContent,
  };

  if (props.bind !== undefined)
    attachElementBinding(props.bind as Binding<Element>, owner, node as unknown as Element);

  return recordNativeOutput(owner, node);
}

/**
 * @internal Create an HTML template after its ordered props, then evaluate its deferred content.
 *
 * Nonempty template.textContent writes ordinary element childNodes and cannot roundtrip through
 * template.content. Reject that exact server projection before evaluating descendants.
 */
export function serverTemplateElement(
  owner: Owner,
  occurrence: string,
  props: Readonly<Record<string, unknown>>,
  createChildren: () => Rendered,
): ServerNode {
  owner.assertActive();
  startServerRender(owner);

  const snapshot: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  let templateTextContent = "";

  for (const [name, value] of Object.entries(props)) {
    if (name === "key" || name === "bind" || name.startsWith("on:")) {
      snapshot[name] = value;
      continue;
    }

    if (isDynamic(value)) {
      const current = value.read();

      if (name === "textContent") {
        const textContent = serverTextContentValue(current);

        snapshot[name] = dynamic(() => textContent);
        templateTextContent = textContent;
      } else snapshot[name] = dynamic(() => current);

      continue;
    }

    if (name === "textContent") {
      const textContent = serverTextContentValue(value);

      snapshot[name] = textContent;
      templateTextContent = textContent;
    } else snapshot[name] = value;
  }

  assertServerTemplateTextContentRepresentable("template", undefined, templateTextContent);

  return serverElement(owner, "template", snapshot, [createChildren()], undefined, occurrence);
}

/** @internal Produce a text operation; object children remain explicit contract failures. */
export function serverText(
  owner: Owner,
  read: () => unknown,
  occurrence?: string,
): Extract<ServerNode, { readonly type: "text" }> {
  owner.assertActive();

  startServerRender(owner);

  const value = read();

  if ((typeof value === "object" && value !== null) || typeof value === "function")
    throw new RenderFault(
      "render-value",
      "Read reactive values explicitly; objects are not text children",
    );

  const node: Extract<ServerNode, { readonly type: "text" }> = {
    type: "text",
    ...(occurrence === undefined ? {} : { key: resumeNodeKey(owner, occurrence) }),
    value: value === null || value === undefined || typeof value === "boolean" ? "" : String(value),
  };

  return recordNativeOutput(owner, node);
}

/** @internal Produce a child range without constructing native DOM nodes. */
export function serverChild(owner: Owner, read: () => unknown, occurrence?: string): ServerNode {
  owner.assertActive();

  startServerRender(owner);

  const value = read();
  const children = Array.isArray(value) ? (value as readonly Rendered[]) : [value as Rendered];

  return recordNativeOutput(owner, {
    type: "child",
    ...(occurrence === undefined ? {} : { key: resumeNodeKey(owner, occurrence) }),
    children,
  });
}

const nativeFeedPromiseThen = Promise.prototype.then;
const nativeFeedApply = Reflect.apply;
const nativeFeedWithResolvers = Promise.withResolvers.bind(Promise);
const nativeFeedAddListener = EventTarget.prototype.addEventListener;
const nativeFeedRemoveListener = EventTarget.prototype.removeEventListener;
const nativeFeedAbort = AbortController.prototype.abort;
const nativeFeedAborted = Object.getOwnPropertyDescriptor(AbortSignal.prototype, "aborted")!.get!;
const nativeFeedAbortReason = Object.getOwnPropertyDescriptor(
  AbortSignal.prototype,
  "reason",
)!.get!;

type RequiredFeedRow = NonNullable<RequiredResumeCaptureImage["feeds"]>[number];
type FeedCheckpoint = import("aeolia").PositionedStoreRestoreSeed<
  unknown,
  unknown,
  readonly unknown[]
>;
type FeedClaim = NonNullable<
  import("../data/contract.ts").ActualFeedPreparation["attachment"]
>["claim"];

interface RequiredFeedAttempt {
  readonly checkpoint: FeedCheckpoint;
  readonly preparations: readonly import("../data/contract.ts").ActualFeedPreparation[];
  readonly ready: Promise<void>;
  claim: FeedClaim | undefined;
  recheck(): void;
  publish(): void;
  activate(): void;
  discard(): void;
}

const requiredFeedAttempts = new WeakMap<
  object,
  {
    readonly image: object;
    readonly guard: () => boolean;
    readonly attempts: Map<object, RequiredFeedAttempt>;
  }
>();
const requiredFeedClaims = new WeakMap<object, RequiredFeedAttempt>();

function ownFeedData(record: object, name: string): unknown {
  const field = Object.getOwnPropertyDescriptor(record, name);

  if (!field || !("value" in field))
    throw new RenderFault("resume-feed", "A required Feed field is not own data: " + name);

  return field.value;
}

function decodeRequiredFeedCheckpoint(value: unknown, projectionCount: number): FeedCheckpoint {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new RenderFault("resume-feed", "A required Feed checkpoint is not an object");

  const boundary = ownFeedData(value, "boundary");
  const base = ownFeedData(value, "base");
  const values = ownFeedData(value, "values");

  if (
    typeof boundary !== "object" ||
    boundary === null ||
    Array.isArray(boundary) ||
    typeof base !== "object" ||
    base === null ||
    Array.isArray(base) ||
    !Array.isArray(values)
  )
    throw new RenderFault("resume-feed", "A required Feed checkpoint lost its Native shape");

  const kind = ownFeedData(boundary, "kind");

  ownFeedData(boundary, "after");
  const present = ownFeedData(base, "present");

  if (
    (kind !== "event" && kind !== "initial") ||
    (present !== true && present !== false) ||
    values.length !== projectionCount
  )
    throw new RenderFault("resume-feed", "A required Feed checkpoint lost its boundary or tuple");

  if (present) ownFeedData(base, "value");
  else if (Object.hasOwn(base, "value"))
    throw new RenderFault("resume-feed", "An absent Feed base cannot carry a value");

  for (let index = 0; index < values.length; index++) ownFeedData(values, String(index));

  return value as FeedCheckpoint;
}

function observeRequiredFeedOriginal(
  original: unknown,
  fulfilled: (value: unknown) => void,
  rejected: (reason: unknown) => void,
  observationFailed: (reason: unknown) => void,
): void {
  try {
    nativeFeedApply(nativeFeedPromiseThen, original, [
      (value: unknown) => {
        try {
          fulfilled(value);
        } catch (reason) {
          observationFailed(reason);
        }
      },
      (reason: unknown) => {
        try {
          rejected(reason);
        } catch (failure) {
          observationFailed(failure);
        }
      },
    ]);
  } catch (reason) {
    observationFailed(reason);
  }
}

function requiredFeedFailure(failures: readonly unknown[]): unknown {
  return failures.length === 1
    ? failures[0]
    : new AggregateError(failures, "Required Feed preparation and cleanup failed", {
        cause: failures[0],
      });
}

function prepareRequiredFeedAttempt(
  context: import("./route-resume.ts").RouteResumePreparedSourcesContext,
  descriptor: NonNullable<RequiredResumeCaptureImage["image"]["positioned"]>[number],
  rows: readonly RequiredFeedRow[],
  physical: RequiredResumeCaptureImage["image"]["stores"][number],
  guard: () => boolean,
): RequiredFeedAttempt {
  context.assertCurrent();
  const prepared = rows.map((row) => {
    const creator = context.owners.get(row.ownerId);

    if (!creator || creator.context !== context.rootOwner.context)
      throw new RenderFault("resume-feed", "A required Feed has no actual candidate Owner");

    const source = resolveActualResumeSource(creator, row.useId, row.componentId, "feed");
    const receipt = readActualFeedPreparation(creator, source.actual, source.use);

    if (!receipt || receipt.checkedUse !== source.use || receipt.view !== source.actual)
      throw new RenderFault("resume-feed", "A required Feed has no actual checked Data call");

    return { row, creator, source, receipt };
  });

  context.assertCurrent();

  const primary = prepared.filter((entry) => entry.row.primary);

  if (primary.length !== 1)
    throw new RenderFault("resume-feed", "A positioned group has no unique actual source call");

  const first = primary[0]!;

  if (prepared.some((entry) => entry.receipt.attachment !== undefined))
    throw new RenderFault(
      "resume-feed",
      "A published basis Feed needs its existing route arena correspondence",
    );

  const facts = first.receipt.facts;

  if (
    physical.kind !== "stream" ||
    physical.graph !== first.row.graph ||
    physical.bound !== (facts.binding !== undefined)
  )
    throw new RenderFault(
      "resume-feed",
      "A Feed group lost its actual Native physical source role",
    );

  const policies: import("aeolia").ProjectionPolicy<unknown, unknown>[] = [];
  const assigned = new Set<number>();
  const groupOrdinals = new Map<object, readonly number[]>();
  const groupSelections = new Map<
    object,
    readonly import("../data/contract.ts").ActualFeedPreparation["baseGroup"]["projections"][number][]
  >();
  const groupReceipts = new Map<object, import("../data/contract.ts").ActualFeedPreparation>();

  for (const entry of prepared) {
    const current = entry.receipt;
    const original = current.facts;

    if (
      entry.row.group !== descriptor.slot ||
      entry.row.storeSlot !== descriptor.store ||
      entry.row.graph !== first.row.graph ||
      original.graph !== facts.graph ||
      original.declaration !== facts.declaration ||
      original.member !== facts.member
    )
      throw new RenderFault("resume-feed", "A required Feed group crossed its actual source");

    groupReceipts.set(current.baseGroup.baseView, current);

    if (entry.row.projection === undefined) {
      if (current.view !== current.baseGroup.baseView)
        throw new RenderFault("resume-feed", "A base Feed row resolved to a projection");

      continue;
    }

    const index = entry.row.projection;
    const projection = current.baseGroup.projections.find(
      (candidate) => candidate.view === current.view && candidate.checkedUse === current.checkedUse,
    );

    if (
      !projection ||
      !Number.isSafeInteger(index) ||
      index < 0 ||
      index >= descriptor.projections ||
      (assigned.has(index) && policies[index] !== projection.policy)
    )
      throw new RenderFault("resume-feed", "A Feed projection lost its actual Native ordinal");

    assigned.add(index);
    policies[index] = projection.policy as import("aeolia").ProjectionPolicy<unknown, unknown>;
  }

  if (assigned.size !== descriptor.projections)
    throw new RenderFault("resume-feed", "A required Native fold has no actual target constructor");

  for (const [base, receipt] of groupReceipts) {
    const selected = receipt.baseGroup.projections.filter((projection) =>
      prepared.some(
        (candidate) =>
          candidate.receipt.baseGroup.baseView === base &&
          candidate.receipt.view === projection.view &&
          candidate.receipt.checkedUse === projection.checkedUse,
      ),
    );
    const ordinals = selected.map((projection) => {
      const entry = prepared.find(
        (candidate) =>
          candidate.receipt.baseGroup.baseView === base &&
          candidate.receipt.view === projection.view &&
          candidate.receipt.checkedUse === projection.checkedUse,
      );

      if (!entry || entry.row.projection === undefined)
        throw new RenderFault(
          "resume-feed",
          "An actual target projection has no required source row",
        );

      return entry.row.projection;
    });

    groupOrdinals.set(base, Object.freeze(ordinals));
    groupSelections.set(base, Object.freeze(selected));
  }

  const checkpoint = decodeRequiredFeedCheckpoint(
    context.decodeSameArena(descriptor.seed),
    descriptor.projections,
  );

  context.assertCurrent();

  const acquire = facts.acquireReader;

  if (typeof acquire !== "function")
    throw new RenderFault("resume-feed", "Required automatic Feed resumption needs acquireReader");

  const ready = nativeFeedWithResolvers<void>();
  const cleanup = nativeFeedWithResolvers<void>();
  const registration = nativeFeedWithResolvers<void>();
  const resource = nativeFeedWithResolvers<void>();
  const failures: unknown[] = [];
  const stopListeners: (() => void)[] = [];
  const acquisitionController = new AbortController();
  const acquisitionSignal = acquisitionController.signal;
  const retainedOriginals = new Set<unknown>();
  let invoking = true;
  let originalPending = false;
  let processing = false;
  let releasePending = false;
  let callerOwnsReader = false;
  let reader: unknown;
  let native: FeedClaim | undefined;
  let readySettled = false;
  let cleanupSettled = false;
  let cancelled = false;
  let cancellationReason: unknown;
  let published = false;
  let discardStarted = false;
  let releaseStarted = false;
  let incomplete = false;
  let originalAcquisition: unknown;
  let originalRelease: unknown;

  for (const carrier of [ready.promise, cleanup.promise, registration.promise, resource.promise])
    observeRequiredFeedOriginal(
      carrier,
      () => {},
      () => {},
      () => {},
    );

  context.enrollRetirement(undefined, cleanup.promise);
  context.enrollRetirement(undefined, registration.promise);
  context.enrollRetirement(undefined, resource.promise);

  const settleReady = (failed: boolean, reason?: unknown): void => {
    if (readySettled) return;
    readySettled = true;

    if (failed) ready.reject(reason);
    else ready.resolve();
  };

  const finishCleanup = (): void => {
    if (
      cleanupSettled ||
      invoking ||
      originalPending ||
      processing ||
      releasePending ||
      callerOwnsReader ||
      (native && !published && !discardStarted)
    )
      return;

    for (const stop of stopListeners.splice(0)) {
      try {
        stop();
      } catch (reason) {
        failures.push(reason);
      }
    }

    cleanupSettled = true;

    if (failures.length || incomplete) cleanup.reject(requiredFeedFailure(failures));
    else cleanup.resolve();
  };

  const fail = (reason: unknown, unobservable = false): void => {
    if (unobservable) {
      failures.push(reason);
      incomplete = true;
    }

    settleReady(true, reason);
  };

  const failCleanup = (reason: unknown): void => {
    failures.push(reason);
    settleReady(true, reason);
  };

  const releaseReader = (): void => {
    if (!callerOwnsReader || releaseStarted) return;
    releaseStarted = true;
    callerOwnsReader = false;

    try {
      originalRelease = nativeFeedApply(facts.releaseReader, facts.source, [facts.input, reader]);

      if (
        (typeof originalRelease === "object" && originalRelease !== null) ||
        typeof originalRelease === "function"
      ) {
        retainedOriginals.add(originalRelease);
        releasePending = true;
        observeRequiredFeedOriginal(
          originalRelease,
          () => {
            retainedOriginals.delete(originalRelease);
            releasePending = false;
            finishCleanup();
          },
          (reason) => {
            retainedOriginals.delete(originalRelease);
            releasePending = false;
            failCleanup(reason);
            finishCleanup();
          },
          (reason) => {
            releasePending = false;
            fail(reason, true);
            finishCleanup();
          },
        );
      }
    } catch (reason) {
      failCleanup(reason);
    }
  };

  const discardNative = (): void => {
    if (!native || discardStarted || published) return;
    discardStarted = true;
    const operations = [() => native!.discard(), () => native!.restoration.discard()];

    for (const operation of operations) {
      try {
        operation();
      } catch (reason) {
        failCleanup(reason);
      }
    }
  };

  const cancel = (reason: unknown): void => {
    if (published || cancelled) return;
    cancelled = true;
    cancellationReason = reason;

    try {
      nativeFeedApply(nativeFeedAbort, acquisitionController, [reason]);
    } catch (failure) {
      failCleanup(failure);
    }

    settleReady(true, reason);

    if (!invoking && !processing) {
      if (native) discardNative();
      else releaseReader();
    }

    finishCleanup();
  };

  const listen = (signal: AbortSignal): void => {
    const reason = (): unknown => nativeFeedApply(nativeFeedAbortReason, signal, []);
    const onAbort = (): void => cancel(reason());

    if (nativeFeedApply(nativeFeedAborted, signal, [])) {
      cancel(reason());
      return;
    }

    nativeFeedApply(nativeFeedAddListener, signal, ["abort", onAbort, { once: true }]);
    stopListeners.push(() => nativeFeedApply(nativeFeedRemoveListener, signal, ["abort", onAbort]));
  };

  const assertCurrent = (): void => {
    context.assertCurrent();

    if (cancelled || nativeFeedApply(nativeFeedAborted, acquisitionSignal, []))
      throw cancellationReason;

    for (const entry of prepared) {
      entry.creator.assertActive();
      const current = readActualFeedPreparation(
        entry.creator,
        entry.source.actual,
        entry.source.use,
      );

      if (
        !current ||
        current.receipt !== entry.receipt.receipt ||
        current.facts !== entry.receipt.facts ||
        current.baseGroup.identity !== entry.receipt.baseGroup.identity ||
        current.baseGroup.baseView !== entry.receipt.baseGroup.baseView ||
        current.baseGroup.version !== entry.receipt.baseGroup.version
      )
        throw new RenderFault(
          "resume-feed",
          "The actual Feed constructors changed during acquisition",
        );

      current.recheck();
    }

    context.assertCurrent();

    if (cancelled || nativeFeedApply(nativeFeedAborted, acquisitionSignal, []))
      throw cancellationReason;
  };

  const attempt: RequiredFeedAttempt = {
    checkpoint,
    preparations: Object.freeze(prepared.map((entry) => entry.receipt)),
    ready: ready.promise,
    claim: undefined,
    recheck() {
      assertCurrent();

      if (!guard())
        throw new RenderFault(
          "resume-feed",
          "The original required source population or Native attachment changed",
        );

      context.assertCurrent();
    },
    publish() {
      published = true;
    },
    activate() {
      const errors: unknown[] = [];

      for (const stop of stopListeners.splice(0)) {
        try {
          stop();
        } catch (reason) {
          errors.push(reason);
        }
      }

      failures.push(...errors);
      finishCleanup();
      if (errors.length) throw requiredFeedFailure(errors);
    },
    discard() {
      if (!published) cancel(new RenderFault("resume-feed", "The Feed candidate was discarded"));
    },
  };

  try {
    first.creator.onCleanup(() => cleanup.promise);
    listen(context.signal);
    const signals = new Set<AbortSignal>();

    for (const entry of prepared) {
      signals.add(entry.creator.signal);
      signals.add(entry.receipt.facts.environment.lifetime);
      const originalSignal = entry.receipt.facts.options?.abortSignal;

      if (originalSignal !== undefined) signals.add(originalSignal);
    }

    for (const signal of signals) listen(signal);
    assertCurrent();

    originalAcquisition = nativeFeedApply(acquire, facts.source, [
      {
        input: facts.input,
        checkpoint,
        signal: acquisitionSignal,
      },
    ]);
    originalPending = true;
    retainedOriginals.add(originalAcquisition);
    invoking = false;

    try {
      context.enrollRetirement(originalAcquisition as Promise<unknown>, cleanup.promise);
    } catch (reason) {
      failCleanup(reason);
      cancel(reason);
    }

    observeRequiredFeedOriginal(
      originalAcquisition,
      (envelope) => {
        retainedOriginals.delete(originalAcquisition);
        originalPending = false;
        processing = true;

        try {
          if (typeof envelope !== "object" || envelope === null)
            throw new RenderFault(
              "resume-feed",
              "acquireReader did not return its Reader envelope",
            );

          const field = Object.getOwnPropertyDescriptor(envelope, "reader");

          if (!field || !("value" in field))
            throw new RenderFault("resume-feed", "The Reader envelope needs an own data reader");

          reader = field.value;
          callerOwnsReader = true;
          const envelopePrototypes = new Set<object>();
          let envelopePart: object | null = envelope;

          while (envelopePart !== null) {
            if (envelopePrototypes.has(envelopePart))
              throw new RenderFault("resume-feed", "The Reader envelope has a cyclic prototype");

            envelopePrototypes.add(envelopePart);
            const then = Object.getOwnPropertyDescriptor(envelopePart, "then");

            if (then && (!("value" in then) || typeof then.value === "function"))
              throw new RenderFault("resume-feed", "The Reader envelope must be nonthenable");

            envelopePart = Object.getPrototypeOf(envelopePart) as object | null;
          }

          assertCurrent();

          native = preparePassiveTransferClaim(
            facts.graph,
            facts.member,
            facts.input,
            facts.options,
            { policies, seed: checkpoint, reader },
          );
          callerOwnsReader = false;
          attempt.claim = native;
          requiredFeedClaims.set(native, attempt);

          const bindRetirement = (
            readOriginal: () => Promise<unknown>,
            carrier: {
              readonly promise: Promise<void>;
              resolve(): void;
              reject(reason: unknown): void;
            },
          ): void => {
            let original: Promise<unknown>;

            try {
              original = readOriginal();
            } catch (reason) {
              fail(reason, true);
              carrier.reject(reason);
              return;
            }

            retainedOriginals.add(original);

            try {
              context.enrollRetirement(original, carrier.promise);
            } catch (reason) {
              failCleanup(reason);
            }

            observeRequiredFeedOriginal(
              original,
              () => {
                retainedOriginals.delete(original);
                carrier.resolve();
              },
              (reason) => {
                retainedOriginals.delete(original);
                carrier.reject(reason);
              },
              (reason) => {
                fail(reason, true);
                carrier.reject(reason);
              },
            );
          };

          bindRetirement(() => native!.retired, registration);
          bindRetirement(() => native!.restoration.retired, resource);

          if (readySettled)
            throw new RenderFault(
              "resume-feed",
              "The actual Native retirement could not be retained",
            );

          assertCurrent();

          for (const [base, receipt] of groupReceipts)
            receipt.attachNativeRestoration(
              native,
              checkpoint,
              groupOrdinals.get(base)!,
              groupSelections.get(base)!,
            );

          assertCurrent();
          settleReady(false);
        } catch (reason) {
          fail(reason);

          if (native) discardNative();
          else releaseReader();
        } finally {
          processing = false;

          if (!native) {
            registration.resolve();
            resource.resolve();
          }

          if (cancelled) {
            if (native) discardNative();
            else releaseReader();
          }

          finishCleanup();
        }
      },
      (reason) => {
        retainedOriginals.delete(originalAcquisition);
        originalPending = false;
        fail(reason);
        registration.resolve();
        resource.resolve();
        finishCleanup();
      },
      (reason) => {
        originalPending = false;
        fail(reason, true);
        cancel(reason);
        registration.resolve();
        resource.resolve();
        finishCleanup();
      },
    );
  } catch (reason) {
    invoking = false;
    originalPending = false;
    fail(reason);

    if (native) discardNative();
    else releaseReader();

    if (!native) {
      registration.resolve();
      resource.resolve();
    }

    finishCleanup();
  }

  return attempt;
}

function ownRouteReactiveData(record: object, name: string): unknown {
  const field = Object.getOwnPropertyDescriptor(record, name);

  if (!field || !("value" in field))
    throw new RenderFault("resume-source", "A reactive transfer field is not own data: " + name);

  return field.value;
}

function prepareRouteReactiveSourceGate(
  context: import("./route-resume.ts").RouteResumePreparedSourcesContext,
  sidecar: object,
): void {
  context.assertCurrent();
  const image = ownRouteReactiveData(sidecar, "image");
  const rows = ownRouteReactiveData(sidecar, "reactive");
  const imageIdField = Object.getOwnPropertyDescriptor(sidecar, "sourceImageId");

  if (
    imageIdField &&
    (!("value" in imageIdField) || typeof imageIdField.value !== "string" || !imageIdField.value)
  )
    throw new RenderFault("resume-source", "A Native image coordinate is not own data");

  const imageId = imageIdField && "value" in imageIdField ? imageIdField.value : undefined;

  if (typeof image !== "object" || image === null || Array.isArray(image) || !Array.isArray(rows))
    throw new RenderFault("resume-source", "A reactive transfer has no actual image and row array");

  const version = ownRouteReactiveData(image, "version");

  if (
    ownRouteReactiveData(image, "format") !== "aeolia-required-transfer" ||
    (version !== 1 && version !== 2 && version !== 3)
  )
    throw new RenderFault("resume-source", "A reactive transfer has no supported Native image");

  const nodes = ownRouteReactiveData(image, "nodes");

  if (!Array.isArray(nodes))
    throw new RenderFault("resume-source", "A reactive transfer has no Native node array");

  const nodeSlots = new Map<
    string,
    { readonly node: object; readonly kind: unknown; readonly index: number }
  >();

  for (let index = 0; index < nodes.length; index++) {
    const node = ownRouteReactiveData(nodes, String(index));

    if (typeof node !== "object" || node === null || Array.isArray(node))
      throw new RenderFault("resume-source", "A Native node descriptor is malformed");

    const slot = ownRouteReactiveData(node, "slot");
    const kind = ownRouteReactiveData(node, "kind");
    const sources = ownRouteReactiveData(node, "sources");

    if (
      typeof slot !== "string" ||
      !slot ||
      nodeSlots.has(slot) ||
      !Array.isArray(sources) ||
      typeof ownRouteReactiveData(node, "hasValue") !== "boolean" ||
      typeof ownRouteReactiveData(node, "hasError") !== "boolean"
    )
      throw new RenderFault(
        "resume-source",
        "A Native reactive node lost its unique slot or shape",
      );

    for (let sourceIndex = 0; sourceIndex < sources.length; sourceIndex++) {
      const dependency = ownRouteReactiveData(sources, String(sourceIndex));

      if (typeof dependency !== "string" || !dependency)
        throw new RenderFault("resume-source", "A Native reactive dependency has no slot");
    }

    nodeSlots.set(slot, { node, kind, index });
  }

  const sources = new Map<string, ActualResumeSource>();
  const snapshots: {
    readonly row: object;
    readonly node: object;
    readonly owner: Owner;
    readonly slot: string;
    readonly useId: string;
    readonly componentId: string | undefined;
    readonly kind: "state" | "derived";
    readonly source: ActualResumeSource;
    readonly nodeIndex: number;
  }[] = [];
  const slots = new Set<string>();
  const actualSources = new Set<object>();

  for (let index = 0; index < rows.length; index++) {
    const row = ownRouteReactiveData(rows, String(index));

    if (typeof row !== "object" || row === null || Array.isArray(row))
      throw new RenderFault("resume-source", "A reactive source correspondence is malformed");

    const slot = ownRouteReactiveData(row, "slot");
    const ownerId = ownRouteReactiveData(row, "ownerId");
    const useId = ownRouteReactiveData(row, "useId");
    const componentField = Object.getOwnPropertyDescriptor(row, "componentId");
    const componentId =
      componentField && "value" in componentField ? componentField.value : undefined;
    const kind = ownRouteReactiveData(row, "kind");

    if (
      typeof slot !== "string" ||
      !slot ||
      slots.has(slot) ||
      typeof ownerId !== "string" ||
      !ownerId ||
      typeof useId !== "string" ||
      !useId ||
      (componentField !== undefined && !("value" in componentField)) ||
      (componentId !== undefined && (typeof componentId !== "string" || !componentId)) ||
      (kind !== "state" && kind !== "derived")
    )
      throw new RenderFault(
        "resume-source",
        "A reactive row lost its unique checked source identity",
      );

    const native = nodeSlots.get(slot);
    const owner = context.owners.get(ownerId);

    if (
      !native ||
      native.kind !== (kind === "state" ? "state" : "computed") ||
      !owner ||
      owner.context !== context.rootOwner.context
    )
      throw new RenderFault(
        "resume-source",
        "A reactive row has no matching Native node and Owner",
      );

    const source = resolveCandidateReactiveSource(owner, slot, useId, componentId, kind);

    if (actualSources.has(source.actual))
      throw new RenderFault("resume-source", "Two Native slots cannot share one actual source");

    actualSources.add(source.actual);
    slots.add(slot);
    sources.set(JSON.stringify([ownerId, slot]), source);
    snapshots.push({
      row,
      node: native.node,
      nodeIndex: native.index,
      owner,
      slot,
      useId,
      componentId,
      kind,
      source,
    });
  }

  if (!snapshots.length) {
    assertPreparedSourceCapturesBound(context.owners);
    return;
  }

  const checkedOwners = [...new Set(snapshots.map((entry) => entry.owner))];
  const checked = checkedOwners.map((owner) => ({
    owner,
    prepared: prepareCheckedResumeSourceProof(
      owner,
      snapshots
        .filter((entry) => entry.owner === owner)
        .map(({ source }) => ({ owner, use: source.use, value: source.actual })),
    ),
  }));
  let association: ValidatedRouteReactiveSources | undefined;
  const nodeCount = nodes.length;
  const guard = (): boolean => {
    context.assertCurrent();
    const currentImageId = Object.getOwnPropertyDescriptor(sidecar, "sourceImageId");

    if (
      (currentImageId === undefined) !== (imageIdField === undefined) ||
      (currentImageId !== undefined && !("value" in currentImageId)) ||
      (currentImageId && "value" in currentImageId ? currentImageId.value : undefined) !==
        imageId ||
      ownRouteReactiveData(sidecar, "image") !== image ||
      ownRouteReactiveData(image, "format") !== "aeolia-required-transfer" ||
      ownRouteReactiveData(image, "version") !== version ||
      ownRouteReactiveData(sidecar, "reactive") !== rows ||
      ownRouteReactiveData(image, "nodes") !== nodes ||
      nodes.length !== nodeCount ||
      rows.length !== snapshots.length
    )
      return false;

    for (let index = 0; index < snapshots.length; index++) {
      const entry = snapshots[index]!;
      const componentField = Object.getOwnPropertyDescriptor(entry.row, "componentId");

      if (
        (componentField !== undefined && !("value" in componentField)) ||
        ownRouteReactiveData(rows, String(index)) !== entry.row ||
        ownRouteReactiveData(nodes, String(entry.nodeIndex)) !== entry.node ||
        context.owners.get(entry.owner.identity) !== entry.owner ||
        ownRouteReactiveData(entry.row, "slot") !== entry.slot ||
        ownRouteReactiveData(entry.row, "ownerId") !== entry.owner.identity ||
        ownRouteReactiveData(entry.row, "useId") !== entry.useId ||
        ownRouteReactiveData(entry.row, "kind") !== entry.kind ||
        (componentField && "value" in componentField ? componentField.value : undefined) !==
          entry.componentId ||
        ownRouteReactiveData(entry.node, "slot") !== entry.slot ||
        ownRouteReactiveData(entry.node, "kind") !==
          (entry.kind === "state" ? "state" : "computed") ||
        resolveCandidateReactiveSource(
          entry.owner,
          entry.slot,
          entry.useId,
          entry.componentId,
          entry.kind,
        ) !== entry.source
      )
        return false;
    }

    return checked.every(({ owner, prepared }) =>
      association?.committed
        ? recheckRetainedCheckedResumeSourceProof(prepared.proof, owner, context.owners)
        : prepared.recheck(),
    );
  };

  if (!guard())
    throw new RenderFault("resume-source", "The checked reactive source population changed");

  const candidates = validatedRouteReactiveSources.get(sidecar) ?? new Map();

  association = candidates.get(context.candidate.identity);

  if (association && (association.image !== image || !association.guard()))
    throw new RenderFault("resume-source", "A route source candidate changed its Native image");

  if (!association) {
    association = { candidate: context.candidate, image, sources, guard, committed: false };
    const captured = association;

    candidates.set(context.candidate.identity, captured);
    validatedRouteReactiveSources.set(sidecar, candidates);
    const staged = candidateReactiveAssociations.get(context.candidate.identity) ?? new Set();

    staged.add(captured);
    candidateReactiveAssociations.set(context.candidate.identity, staged);
    const remove = (): void => {
      if (candidates.get(context.candidate.identity) === captured)
        candidates.delete(context.candidate.identity);

      const staged = candidateReactiveAssociations.get(context.candidate.identity);

      staged?.delete(captured);
      if (staged?.size === 0) candidateReactiveAssociations.delete(context.candidate.identity);
    };

    context.signal.addEventListener("abort", remove, { once: true });
    context.rootOwner.onRelease(remove);
  }

  for (const entry of snapshots) {
    if (
      association.sources.get(JSON.stringify([entry.owner.identity, entry.slot])) !== entry.source
    )
      throw new RenderFault("resume-source", "A Native image changed its exact receiver source");

    for (const link of preparedSourceCapturesByOwner.get(entry.owner) ?? []) {
      if (
        link.candidate !== context.candidate ||
        link.slot !== entry.slot ||
        link.useId !== entry.useId ||
        link.componentId !== entry.componentId ||
        link.kind !== entry.kind ||
        link.source !== entry.source
      )
        continue;

      if (link.pending) {
        if (
          (link.association && link.association !== association) ||
          (link.sidecar && link.sidecar !== sidecar)
        )
          throw new RenderFault(
            "resume-source",
            "A prepared capture cannot change its Native image",
          );

        link.sidecar = sidecar;
        link.association = association;
        link.pending = false;
      }
    }
  }

  assertPreparedSourceCapturesBound(context.owners);
}

function readValidatedCapturedReactiveSource(owner: Owner, capture: ResumeCapture): unknown {
  const link = preparedSourceCaptureLinks.get(capture);
  const association = link?.association;
  const sidecar = link?.sidecar;

  if (
    !link ||
    link.pending ||
    link.owner !== owner ||
    !association ||
    !sidecar ||
    link.candidate !== association.candidate ||
    capture.id !== link.captureId ||
    capture.sourceSlot !== link.slot ||
    capture.sourceUseId !== link.useId ||
    capture.sourceComponentId !== link.componentId ||
    capture.sourceKind !== link.kind ||
    capture.sourceProjection !== link.projection ||
    validatedRouteReactiveSources.get(sidecar)?.get(association.candidate.identity) !==
      association ||
    association.candidate.owners.get(owner.identity) !== owner ||
    !association.guard() ||
    association.sources.get(JSON.stringify([owner.identity, link.slot])) !== link.source
  )
    throw new RenderFault(
      "resume-dependency-unavailable",
      "A lexical source lost its exact Native image and receiver",
    );

  if (link.projection === "native") {
    if (!link.source.reactive)
      throw new RenderFault(
        "resume-source",
        "A Native projection lost its actual reactive construction",
      );

    return link.source.reactive.source;
  }

  return link.source.actual;
}

/** @internal Resolve a slot only through a current candidate's checked Native image. */
export function resolveValidatedRouteReactiveSource(
  sidecar: unknown,
  owner: Owner,
  slot: string,
  useId: string,
  componentId: string | undefined,
  kind: "state" | "derived",
  sourceImageId?: string,
): ActualResumeSource {
  owner.assertActive();

  if (typeof sidecar !== "object" || sidecar === null || Array.isArray(sidecar))
    throw new RenderFault(
      "resume-dependency-unavailable",
      "A reactive recipe has no exact Native image",
    );

  if (
    sourceImageId !== undefined &&
    (!sourceImageId || ownRouteReactiveData(sidecar, "sourceImageId") !== sourceImageId)
  )
    throw new RenderFault("resume-source", "A reactive recipe has another Native image coordinate");

  const rows = ownRouteReactiveData(sidecar, "reactive");

  if (!Array.isArray(rows))
    throw new RenderFault("resume-source", "A retained image lost its source rows");

  let matches = 0;

  for (let index = 0; index < rows.length; index++) {
    const row = ownRouteReactiveData(rows, String(index));

    if (typeof row !== "object" || row === null || Array.isArray(row))
      throw new RenderFault("resume-source", "A retained source row is malformed");

    const field = Object.getOwnPropertyDescriptor(row, "componentId");

    if (field !== undefined && !("value" in field))
      throw new RenderFault("resume-source", "A retained source component is not own data");

    if (
      ownRouteReactiveData(row, "slot") === slot &&
      ownRouteReactiveData(row, "ownerId") === owner.identity &&
      ownRouteReactiveData(row, "useId") === useId &&
      (field && "value" in field ? field.value : undefined) === componentId &&
      ownRouteReactiveData(row, "kind") === kind
    )
      matches++;
  }

  if (matches !== 1)
    throw new RenderFault(
      "resume-source",
      "A reactive recipe has no unique row in its exact Native image",
    );

  let found: ActualResumeSource | undefined;
  let observed: ActualResumeSource | undefined;

  for (const association of validatedRouteReactiveSources.get(sidecar)?.values() ?? []) {
    if (association.candidate.owners.get(owner.identity) !== owner) continue;
    const source = association.sources.get(JSON.stringify([owner.identity, slot]));

    if (!source) continue;

    if (
      source.use.id !== useId ||
      source.use.component !== componentId ||
      source.use.kind !== kind ||
      (observed && observed !== source)
    )
      throw new RenderFault("resume-source", "A route slot has conflicting actual source custody");

    observed = source;
    if (association.guard()) found = source;
  }

  if (!found)
    throw new RenderFault(
      "resume-dependency-unavailable",
      "A route source slot is not yet validated",
    );

  return found;
}

/** Prepare the actual required reactive sources and Feed groups before route recipe materialization. @internal */
export async function prepareRequiredResumeSources(
  context: import("./route-resume.ts").RouteResumePreparedSourcesContext,
): Promise<void> {
  context.assertCurrent();

  if (context.requiredTransfer === undefined) {
    assertPreparedSourceCapturesBound(context.owners);
    return;
  }

  const sidecar = context.requiredTransfer;

  if (typeof sidecar !== "object" || sidecar === null)
    throw new RenderFault("resume-feed", "The required source image is not an object");

  assertQueryTransferShape(sidecar, context.candidate.kind);

  prepareRouteReactiveSourceGate(context, sidecar);

  const image = ownFeedData(sidecar, "image") as RequiredResumeCaptureImage["image"];
  const field = Object.getOwnPropertyDescriptor(sidecar, "feeds");

  if (field && !("value" in field))
    throw new RenderFault("resume-feed", "The Feed correspondence is not own data");

  const rows = field?.value;

  if (rows === undefined) {
    if (image.positioned?.length)
      throw new RenderFault(
        "resume-feed",
        "Positioned sources have no genuine Data Feed correspondence",
      );

    return;
  }

  if (!Array.isArray(rows))
    throw new RenderFault("resume-feed", "The Feed correspondence is not an array");

  if (rows.length === 0) {
    if (image.positioned?.length)
      throw new RenderFault(
        "resume-feed",
        "Positioned sources have no genuine Data Feed correspondence",
      );

    return;
  }

  if (
    typeof image !== "object" ||
    image === null ||
    ownFeedData(image, "format") !== "aeolia-required-transfer" ||
    (ownFeedData(image, "version") !== 2 && ownFeedData(image, "version") !== 3)
  )
    throw new RenderFault(
      "resume-feed",
      "The Feed correspondence needs a Native version two or three image",
    );

  const groups = ownFeedData(image, "positioned");
  const stores = ownFeedData(image, "stores");
  const graphs = ownFeedData(image, "graphs");

  if (!Array.isArray(groups) || !Array.isArray(stores) || !Array.isArray(graphs))
    throw new RenderFault("resume-feed", "The Native Feed image lost its own descriptor arrays");

  const groupSlots = new Set<string>();
  const groupStores = new Set<string>();

  for (let index = 0; index < groups.length; index++) {
    const group = ownFeedData(groups, String(index));

    if (typeof group !== "object" || group === null)
      throw new RenderFault("resume-feed", "A Native positioned group is malformed");

    const slot = ownFeedData(group, "slot");
    const store = ownFeedData(group, "store");
    const count = ownFeedData(group, "projections");

    ownFeedData(group, "seed");

    if (
      typeof slot !== "string" ||
      !/^p[0-9]+$/.test(slot) ||
      groupSlots.has(slot) ||
      typeof store !== "string" ||
      !/^s[0-9]+$/.test(store) ||
      groupStores.has(store) ||
      typeof count !== "number" ||
      !Number.isSafeInteger(count) ||
      count < 0
    )
      throw new RenderFault(
        "resume-feed",
        "A Native positioned group lost its unique physical descriptor",
      );

    groupSlots.add(slot);
    groupStores.add(store);
  }

  for (let index = 0; index < rows.length; index++) {
    const row = ownFeedData(rows, String(index));

    if (
      typeof row !== "object" ||
      row === null ||
      typeof ownFeedData(row, "ownerId") !== "string" ||
      typeof ownFeedData(row, "useId") !== "string" ||
      typeof ownFeedData(row, "primary") !== "boolean"
    )
      throw new RenderFault("resume-feed", "A Feed correspondence lost its exact checked call");

    const graph = ownFeedData(row, "graph");
    const group = ownFeedData(row, "group");
    const store = ownFeedData(row, "storeSlot");

    if (
      typeof graph !== "number" ||
      !Number.isSafeInteger(graph) ||
      graph < 0 ||
      graph >= graphs.length ||
      typeof ownFeedData(graphs, String(graph)) !== "string" ||
      typeof group !== "string" ||
      !groupSlots.has(group) ||
      typeof store !== "string"
    )
      throw new RenderFault("resume-feed", "A Feed correspondence lost its Native graph or group");
  }

  let candidate = requiredFeedAttempts.get(context.candidate.identity);

  if (candidate && candidate.image !== image)
    throw new RenderFault(
      "resume-feed",
      "A source candidate changed its original Native transfer image",
    );

  if (!candidate) {
    const roots = (rows as readonly RequiredFeedRow[]).map((row) => {
      const creator = context.owners.get(row.ownerId);

      if (!creator || creator.context !== context.rootOwner.context)
        throw new RenderFault("resume-feed", "A required Feed has no actual source Owner");

      const source = resolveActualResumeSource(creator, row.useId, row.componentId, "feed");

      return { owner: creator, use: source.use, value: source.actual };
    });
    const guard = prepareCheckedResumeSourceGuard(context.rootOwner, roots);

    candidate = { image, guard, attempts: new Map() };
    requiredFeedAttempts.set(context.candidate.identity, candidate);
  }

  const attempts = candidate.attempts;

  for (const descriptor of groups as NonNullable<
    RequiredResumeCaptureImage["image"]["positioned"]
  >) {
    const physical = (stores as RequiredResumeCaptureImage["image"]["stores"]).filter(
      (store) => ownFeedData(store, "slot") === descriptor.store,
    );

    if (
      physical.length !== 1 ||
      ownFeedData(physical[0]!, "kind") !== "stream" ||
      typeof ownFeedData(physical[0]!, "bound") !== "boolean"
    )
      throw new RenderFault(
        "resume-feed",
        "A positioned group lost its unique Native stream Store",
      );

    ownFeedData(physical[0]!, "graph");
    const selected = (rows as readonly RequiredFeedRow[]).filter(
      (row) => row.group === descriptor.slot,
    );

    if (!selected.length)
      throw new RenderFault(
        "resume-feed",
        "A required positioned group has no actual Feed constructor",
      );

    let attempt = attempts.get(descriptor as object);

    if (!attempt) {
      attempt = prepareRequiredFeedAttempt(
        context,
        descriptor,
        selected,
        physical[0]!,
        candidate.guard,
      );
      attempts.set(descriptor as object, attempt);
    }

    await attempt.ready;
    context.assertCurrent();
  }

  for (const attempt of attempts.values()) attempt.recheck();

  if (context.candidate.kind === "ordinary") {
    for (const row of rows as readonly RequiredFeedRow[]) {
      const creator = context.owners.get(row.ownerId);

      if (!creator) throw new RenderFault("resume-feed", "A candidate Feed row has no exact Owner");
      const source = resolveActualResumeSource(creator, row.useId, row.componentId, "feed");

      if (row.projection === undefined) {
        const witness = candidateFeedCapabilityWitnesses.get(context.candidate)?.get(source);

        if (!witness)
          throw new RenderFault("resume-feed", "A base Feed lost its actual candidate witness");

        recheckCandidateFeedCapabilityWitness(context.candidate, witness, true);
      } else {
        const witness = candidateFeedProjectionCapabilityWitnesses
          .get(context.candidate)
          ?.get(source);

        if (!witness || witness.projectionOrdinal !== row.projection)
          throw new RenderFault(
            "resume-feed",
            "A projected Feed lost its actual candidate witness",
          );

        recheckCandidateFeedProjectionCapabilityWitness(context.candidate, witness, true);
      }
    }
  }

  if (
    (rows as readonly RequiredFeedRow[]).some(
      (row) => !groups.some((group) => group.slot === row.group),
    )
  )
    throw new RenderFault("resume-feed", "A Feed row names no actual positioned source group");
}

function publishRequiredFeedClaim(claim: object): void {
  requiredFeedClaims.get(claim)?.publish();
}

function activateRequiredFeedClaim(claim: object): void {
  requiredFeedClaims.get(claim)?.activate();
}

function discardRequiredFeedClaim(claim: object): void {
  requiredFeedClaims.get(claim)?.discard();
}
