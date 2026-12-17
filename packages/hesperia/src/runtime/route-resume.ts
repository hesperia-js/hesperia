import {
  readActualResumeSource,
  resolveActualResumeSource,
  resolveValidatedRouteReactiveSource,
  setRouteMappedInputsContext,
  resumeNodeKey,
  type ComponentResumeRecord,
  type ComponentResumeDescriptor,
  type NativeRangeSegmentReference,
  type NativeLayoutRangeResumeRecord,
  type StructuralSourceAddendum,
} from "./host.ts";
import { readActualFeedPreparation } from "../data/contract.ts";
import {
  createRouteMappedInputsRestoreContext,
  recordedMappedPropsOrigin,
  restoreComponentInstance,
  type Component,
  type ComponentInstance,
  type RouteMappedInputsAttachmentV1,
  type RouteMappedInputsCandidateAllocationV1,
  type RouteMappedInputsRecordV1,
  type RouteMappedInputsRestoreContext,
  type PropSchema,
} from "./components.ts";
import { RenderFault, Owner, createOwnerStagingFactory, type RuntimeContext } from "./owner.ts";
import { claimedRangeOutput, type RuntimeRoot, type Rendered } from "./dom.ts";
import {
  createProgressiveResumeGraphArenaV1,
  createResumeGraphEncoderSessionWithRecipes,
  prepareResumeTreeWithSourceGate,
  readNativeRangeSegments,
  type ResumePreparationCandidate,
  type ResumePreparedSourceInput,
  type AsyncBoundaryClaimV1,
  type AsyncBoundaryHostRecordV1,
  type ErrorBoundaryClaimV1,
  type ErrorBoundaryHostRecordV1,
  type ProgressiveResumeGraphArenaV1,
  type ProgressiveResumeGraphMaterializerV1,
  type RenderReferenceResolver,
  type ResumeGraphDeltaV1,
  type ResumeGraphEncoderSession,
  type ResumeGraphRecipeInspectionV1,
  type ResumeObject,
  type ResumeValue,
  type PreparedResumeTree,
  type ProgressiveResumeOwnerRecordV1,
  type NativeResumeOwnerRecord,
} from "./resume.ts";
import {
  prepareResumeQueryAccessor,
  readActualQueryPreparation,
  readActualQueryPreparationInContext,
} from "../data/query.ts";
import type { PassiveQueryObservationCohort } from "../data/observation.ts";
import {
  recordedQuerySnapshot,
  readonlyQueryParams,
  type ReadonlyQueryParams,
} from "../routing/query.ts";
import type { RouteParams } from "../routing/manifest.ts";
import { bindingResumeOrigin, createBinding } from "./binding.ts";
import {
  asyncBoundaryControlFor,
  type AsyncBoundaryControl,
  type SelectedAsyncView,
} from "./async.ts";
import { errorBoundaryControlFor, type ErrorBoundaryControl } from "./error-boundary.ts";
import {
  readClosedClosureBindingsV1,
  sameClosedClosureBindings,
  type ClosedClosureBindingsV1,
} from "./closure-evidence.ts";

import type {
  ProgressiveBoundaryHostV1,
  ProgressiveBoundaryIdentityV1,
  ProgressiveBoundaryTerminalFrameV1,
  ProgressiveErrorBoundarySelectionV1,
  ProgressivePreparedAdmission,
  ProgressiveRouteMappedInputsAllocationV1,
  ProgressiveShellFrameV2,
} from "./progressive-protocol.ts";

/** @internal The route carrier is separate from generic ServerResumeRecord V1. */
export interface RouteResumeCarrierV1 {
  readonly kind: "hesperia-route-adoption";
  readonly version: 1;
  readonly responseIdentity: string;
  readonly buildIdentity: string;
  readonly renderIdentity: string;
  readonly request: RouteResumeRequestV1;
  readonly graph: RouteResumeGraphV1;
}

/** @internal Complete route carrier with explicit selected async-host ownership. */
export interface RouteResumeCarrierV2 extends Omit<RouteResumeCarrierV1, "version"> {
  readonly version: 2;
  /** Exact async ranges and actual selected host state; an empty list is explicit. */
  readonly asyncBoundaries: readonly AsyncBoundaryHostRecordV1[];
  /** Actual selected error ranges and retained view/content Owners; an empty list is explicit. */
  readonly errorBoundaries: readonly ProgressiveErrorBoundarySelectionV1[];
}

/** @internal Complete carrier whose actual target closures are bound before route graph decoding. */
export interface RouteResumeCarrierV3 extends Omit<RouteResumeCarrierV2, "version"> {
  readonly version: 3;
  readonly closureBindings: ClosedClosureBindingsV1;
}

/** @internal The checked build's requestless identity for one generated static document. */
export interface StaticRouteResumeBindingV1 {
  readonly version: 1;
  readonly variantId: string;
  readonly routeId: string;
  readonly pathname: string;
  readonly mountPath: string;
  readonly params: RouteParams;
  readonly data: "none" | "associated";
  readonly scope: {
    readonly applicationId: string;
    readonly publicationId: string;
    readonly partitionId: string;
  } | null;
}

/** @internal Static route identity contains no visitor transport. */
export interface StaticRouteResumeIdentityV1 extends StaticRouteResumeBindingV1 {
  readonly kind: "static-variant";
  readonly buildIdentity: string;
  readonly renderIdentity: string;
  readonly closureBindings: ClosedClosureBindingsV1;
}

/** @internal The route graph's dynamic request or checked static variant identity. */
export type RouteResumeCaptureIdentityV1 = RouteResumeRequestV1 | StaticRouteResumeIdentityV1;

/** @internal Complete static capture whose graph is bound to the selected variant. */
export interface StaticRouteResumeCaptureV1 extends Omit<RouteResumeCarrierV3, "request"> {
  readonly request: StaticRouteResumeIdentityV1;
}

/** @internal Legacy static document carrier with its original generation request. */
export interface StaticRouteResumeCarrierV1 {
  readonly kind: "hesperia-static-route-adoption";
  readonly version: 1;
  readonly binding: StaticRouteResumeBindingV1;
  readonly route: RouteResumeCarrierV3;
}

/** @internal A static document retains its capture without treating it as a delivery URL. */
export interface StaticRouteResumeCarrierV2 {
  readonly kind: "hesperia-static-route-adoption";
  readonly version: 2;
  readonly binding: StaticRouteResumeBindingV1;
  readonly route: StaticRouteResumeCaptureV1;
}

export type StaticRouteResumeCarrier = StaticRouteResumeCarrierV1 | StaticRouteResumeCarrierV2;

/** @internal Older complete consumers retain their exact wire versions. */
export type RouteResumeCarrier =
  | RouteResumeCarrierV1
  | RouteResumeCarrierV2
  | RouteResumeCarrierV3
  | StaticRouteResumeCaptureV1;

export interface RouteResumeRequestV1 {
  readonly href: string;
  readonly mountPath: string;
  readonly routeId: string;
  readonly params: RouteParams;
  readonly querySearch: string;
}

export interface RouteResumeGraphV1 {
  readonly version: 1;
  readonly root: ResumeValue;
  readonly objects: readonly (ResumeObject | RouteResumeObjectV1)[];
  readonly requiredTransfer?: unknown;
}

type RouteRecipeAuthority = {
  readonly type: "route-recipe";
  readonly responseIdentity: string;
};

export type RouteResumeObjectV1 = RouteRecipeAuthority &
  (
    | ({
        readonly recipe: "required-query-source";
        readonly ownerId: string;
        readonly useId: string;
        readonly componentId?: string;
      } & (
        | { readonly projection: "view" }
        | {
            readonly projection: "accessor";
            readonly consumerOwnerId: string;
            readonly aliasId: number;
          }
      ))
    | {
        readonly recipe: "required-reactive-source";
        readonly ownerId: string;
        readonly useId: string;
        readonly componentId: string;
        readonly kind: "state" | "derived";
        readonly projection: "accessor" | "native";
        readonly slot: unknown;
        readonly sourceImageId: string;
      }
    | ({
        readonly recipe: "required-feed-source";
        readonly ownerId: string;
        readonly useId: string;
        readonly componentId: string;
        readonly kind: "feed";
      } & (
        | { readonly projection: "view" }
        | {
            readonly projection: "accessor";
            readonly field: "value" | "pending" | "error" | "status" | "project";
          }
        | { readonly projection: "store" }
        | {
            readonly projection: "mirror";
            readonly field: "sourceCell" | "projectedValue" | "failure" | "projectionFailure";
          }
      ))
    | {
        readonly recipe: "mapped-props-projection";
        readonly mappingId: string;
        readonly componentId: string;
        readonly ownerId: string;
        readonly projection: "container" | "slot" | "route-data-reader";
        readonly slotName?: string;
        readonly routeNodeId?: string;
      }
    | {
        readonly recipe: "active-route-query-reader";
        readonly routeNodeId: string;
        readonly ownerId: string;
        readonly slot: "queryParams";
      }
    | {
        readonly recipe: "readonly-query-snapshot";
        readonly routeNodeId: string;
        readonly search: string;
      }
    | { readonly recipe: "owner-binding"; readonly ownerId: string; readonly optional: boolean }
    | {
        readonly recipe: "qualified-behavior";
        readonly ownerId: string;
        readonly componentId: string;
        readonly moduleId: string;
        readonly exportName: string;
        readonly closureIdentity: string;
      }
  );

export type FilesystemRouteRole = "layout" | "page" | "loading" | "error";
export type RouteContentRole = "page" | "loading" | "error";

export interface RouteRootInstanceV1 {
  readonly role: "application-shell";
  readonly ownerId: "root";
  readonly parentOwnerId: null;
  readonly moduleId: string;
  readonly componentId: string;
  readonly mappedInputsId: string;
  readonly output: RouteOutputReferenceV1;
  readonly childOutletId: string;
}

export interface RouteResumeGraphRootV1 {
  readonly kind: "filesystem-route-adoption";
  readonly responseIdentity: string;
  readonly buildIdentity: string;
  readonly renderIdentity: string;
  readonly request: RouteResumeCaptureIdentityV1;
  readonly application: RouteRootInstanceV1;
  readonly routeHost: {
    readonly ownerId: "route-host";
    readonly parentOwnerId: "root";
    readonly rootOutletId: string;
    readonly activeRole: RouteContentRole;
    readonly styleCompositionId?: string;
  };
  readonly mappedInputs: readonly RouteMappedInputsRecordV1[];
  readonly routeNodes: readonly {
    readonly role: FilesystemRouteRole;
    readonly routeNodeId: string;
    readonly moduleId: string;
    readonly componentId: string;
    readonly ownerId: string;
    readonly parentOwnerId: string;
    readonly parentOutletId: string;
    readonly contentOwnerId?: string;
    readonly errorBoundaryOwnerId?: string;
    readonly childOutletId?: string;
    readonly boundaryNodeId?: string;
  }[];
  readonly outlets: readonly RouteOutletRecordV1[];
  readonly instances: readonly (RouteInstanceRecordV1 | ProgressiveRouteInstanceRecordV1)[];
  readonly components: readonly ComponentResumeRecord[];
  readonly structuralSources?: readonly StructuralSourceAddendum[];
  readonly componentOutputs?: readonly {
    readonly ownerId: string;
    readonly componentId: string;
    readonly output: Rendered;
  }[];
}

export interface RouteOutletRecordV1 {
  readonly id: string;
  readonly ownerId: string;
  readonly occurrence: string;
  readonly key: string;
  readonly parentOutletId?: string;
  readonly childRole: FilesystemRouteRole;
}

export type RouteOutputReferenceV1 =
  | { readonly kind: "component-output"; readonly ownerId: string }
  | { readonly kind: "route-outlet"; readonly outletId: string };

export interface RouteInstanceRecordV1 {
  readonly role: FilesystemRouteRole;
  readonly routeNodeId: string;
  readonly moduleId: string;
  readonly componentId: string;
  readonly ownerId: string;
  readonly parentOwnerId: string;
  readonly mappedInputsId: string;
  readonly output: RouteOutputReferenceV1;
  readonly parentOutletId: string;
  readonly childOutletIds: readonly string[];
}

/** @internal Progressive metadata may defer an input mapping until its hidden outlet is delivered. */
export type ProgressiveRouteInstanceRecordV1 = Omit<RouteInstanceRecordV1, "mappedInputsId"> & {
  readonly mappedInputsId?: string;
};

/** @internal An actual Page source, supplied by the compositor or the pending Router transaction. */
export interface RouteQueryAuthority {
  readonly routeNodeId: string;
  readonly ownerId: string;
  readonly read: () => ReadonlyQueryParams;
}

/** @internal The runtime compositor supplies identities, never a second serialized graph. */
export interface FilesystemResumeCompositionInput {
  readonly buildIdentity: string;
  readonly renderIdentity: string;
  readonly request: RouteResumeCaptureIdentityV1;
  readonly application: Omit<RouteRootInstanceV1, "mappedInputsId">;
  readonly routeHost: RouteResumeGraphRootV1["routeHost"];
  readonly routeNodes: RouteResumeGraphRootV1["routeNodes"];
  readonly outlets: readonly RouteOutletRecordV1[];
  readonly instances: readonly Omit<RouteInstanceRecordV1, "mappedInputsId">[];
  readonly query: RouteQueryAuthority;
}

declare const compositionAuthority: unique symbol;

/** @internal Request-local authority issued only by the runtime compositor. */
export interface FilesystemResumeComposition {
  readonly [compositionAuthority]: true;
}

/** @internal Native claim returns both endpoints for retained RouteHost operations. */
export interface ClaimedRouteRange {
  readonly start: Comment;
  readonly end: Comment;
  readonly segments?: readonly {
    readonly ordinal: number;
    readonly parent: Node;
    readonly start: Comment;
    readonly end: Comment;
  }[];
}

/** @internal All live authorities come from one pending browser transaction. */
export interface RouteResumeDecodeAuthority {
  readonly responseIdentity: string;
  readonly buildIdentity: string;
  readonly renderIdentity: string;
  readonly request: RouteResumeCaptureIdentityV1;
  readonly root: RuntimeRoot;
  readonly owners: ReadonlyMap<string, Owner>;
  /** Current filesystem transaction signal linked to each route candidate. */
  readonly signal?: AbortSignal;
  /** Parent-owned runtime Host transfer gate, used only for an actual required transfer. */
  readonly prepareRequiredResumeSources?: PrepareRequiredResumeSources;
  readonly definitions: ReadonlyMap<string, Component<unknown>>;
  readonly query: RouteQueryAuthority;
  readonly validateComposition: (
    root: RouteResumeGraphRootV1,
    visibility?: ProgressiveRouteVisibility,
  ) => void;
  /** Selected complete-carrier error views whose exact native ranges are restored below. */
  readonly errorBoundaries?: readonly ProgressiveErrorBoundarySelectionV1[];
  /** Complete V2 async selections used to recognize an actual pending filesystem route role. */
  readonly asyncBoundaries?: readonly AsyncBoundaryHostRecordV1[];
  /** Restore a filesystem +loading host without entering its route body. */
  readonly restoreFilesystemBoundary?: (
    claim: AsyncBoundaryClaimV1,
    route: RouteResumeGraphRootV1["routeNodes"][number],
    instances: ReadonlyMap<string, ComponentInstance>,
    mappings: RouteMappedInputsRestoreContext,
    mappingId: string,
  ) => boolean;
  /** Restore a filesystem +error host before any descendant continuation runs. */
  readonly restoreFilesystemErrorBoundary?: (
    claim: ErrorBoundaryClaimV1,
    route: RouteResumeGraphRootV1["routeNodes"][number],
  ) => boolean;
}

/** @internal Exact Host gate context for one route candidate and one graph arena. */
export interface RouteResumePreparedSourcesContext {
  readonly candidate: ResumePreparationCandidate;
  readonly rootOwner: Owner;
  readonly owners: ReadonlyMap<string, Owner>;
  readonly requiredTransfer: unknown;
  readonly decodeSameArena: (value: unknown) => unknown;
  readonly signal: AbortSignal;
  assertCurrent(): void;
  enrollRetirement(original: Promise<unknown> | undefined, cleanup: Promise<unknown>): void;
}

/** @internal Parent-owned Host acquisition/native claim port. */
export type PrepareRequiredResumeSources = (
  context: RouteResumePreparedSourcesContext,
) => Promise<void>;

export interface DecodedRouteResumeGraph {
  readonly finishPreparation?: () => void;
  readonly publication?: PreparedRouteResumeTree["publication"];
  readonly discard?: () => void;
  readonly root: RouteResumeGraphRootV1;
  readonly mappings: RouteMappedInputsRestoreContext;
  readonly pendingRouteMappings: ReadonlySet<string>;
  readonly pendingRouteOwners: ReadonlySet<string>;
}

/** @internal Only candidate bootstrap receives these live maps and paired ranges. */
export interface PreparedRouteResumeTree {
  /** Pending logical publication; native images use this exact shared object decoder. */
  readonly publication?: {
    readonly mappings: RouteMappedInputsRestoreContext;
    readonly requiredTransfer?: unknown;
    readonly mappedStateWrites: import("./components.ts").RouteMappedInputsCandidateV1["mappedStateWrites"];
    recheck(): void;
    publish(): void;
    decode(value: unknown): unknown;
  };
  readonly root: RouteResumeGraphRootV1;
  readonly claim: PreparedResumeTree;
  readonly instances: ReadonlyMap<string, ComponentInstance>;
  readonly outlets: ReadonlyMap<string, ClaimedRouteRange>;
  readonly outletOutputs: ReadonlyMap<string, Rendered>;
  /** Exact complete V2 route roles whose content is pending under a selected loading host. */
  readonly pendingRouteMappings: ReadonlySet<string>;
  readonly pendingRouteOwners: ReadonlySet<string>;
  readonly progressive?: PreparedProgressiveRouteResume;
  activate(): void;
  rollback(reason?: unknown): void;
}

/** @internal Persistent route state shared by one progressive shell and its terminals. */
export interface PreparedProgressiveRouteResume {
  /** Exact shell boundary Owner/range authority admitted by the initial claim. */
  readonly boundaries: ReadonlyMap<
    string,
    {
      readonly descriptor: ProgressiveBoundaryIdentityV1;
      readonly owner: Owner;
      readonly range: ClaimedRouteRange;
    }
  >;
  /** Exact all-visible async-host selections admitted across response regions. */
  readonly asyncBoundaries: ReadonlyMap<
    string,
    {
      readonly record: AsyncBoundaryHostRecordV1;
      readonly boundaryOwner: Owner;
      readonly loadingOwner: Owner;
      readonly contentOwner: Owner;
      readonly range: ClaimedRouteRange;
      readonly control: AsyncBoundaryControl;
    }
  >;
  /** Actual loading/content Owner pairs for each currently admitted async range. */
  readonly boundaryHosts: ReadonlyMap<
    string,
    {
      readonly descriptor: ProgressiveBoundaryIdentityV1;
      readonly loadingOwner: Owner;
      readonly contentOwner: Owner;
      readonly control: AsyncBoundaryControl;
    }
  >;
  /** Actual selected state and claimed range for each visible error boundary. */
  readonly errorBoundaries: ReadonlyMap<
    string,
    {
      readonly selection: ProgressiveErrorBoundarySelectionV1;
      readonly owner: Owner;
      readonly range: ClaimedRouteRange;
      readonly control: ErrorBoundaryControl;
    }
  >;
  /** Return one exact allocation from the validated initial shell inventory. */
  initialAllocationFor(mappingId: string): ProgressiveRouteMappedInputsAllocationV1 | undefined;
  /** Decode one terminal into the already claimed route and stage its real continuations. */
  prepareBoundaryWithSourceGate(
    frame: ProgressiveBoundaryTerminalFrameV1,
    region?: DocumentFragment,
  ): Promise<PreparedProgressiveRouteBoundary>;
  /** Capture the shell's exact selected loading generations after their Owners are committed. */
  captureInitialSelections(): void;
  /** Prove a child descriptor descends from the actual still-admitted host Owner. */
  isDescendant(
    parent: ProgressiveBoundaryIdentityV1,
    child: ProgressiveBoundaryIdentityV1,
  ): boolean;
  /** Prove an async child is within the exact selected error-view Owner. */
  isErrorViewDescendant(viewOwnerId: string, child: ProgressiveBoundaryIdentityV1): boolean;
  /** Whether the exact selected client boundary authorizes server deferral. */
  allowsClientDeferred(boundary: ProgressiveBoundaryIdentityV1): boolean;
  /** Count the persistent graph after committed deltas. */
  graphObjectCount(): number;
  /** Require every allocated mapping to be attached or retired by its exact boundary. */
  finish(): void;
  /** Revoke the response and dispose only this candidate's route Owners. */
  abort(reason: unknown): void;
}

/** @internal Shared wire identity retained for one admitted protocol terminal. */
interface PreparedProgressiveRouteBoundaryBase extends Omit<
  ProgressivePreparedAdmission,
  "preparePublication" | "recheck" | "seal" | "publish" | "activate" | "rollback"
> {
  readonly observationCohort?: PassiveQueryObservationCohort | undefined;
  readonly frame: ProgressiveBoundaryTerminalFrameV1;
  readonly newOwners: readonly Owner[];
  readonly owners: ReadonlyMap<string, Owner>;
  readonly newInstances: ReadonlyMap<string, ComponentInstance>;
  readonly requiredTransfer?: unknown;
  decodeRequiredTransfer(value: unknown): unknown;
  readonly mappedStateWrites: import("./components.ts").RouteMappedInputsCandidateV1["mappedStateWrites"];
  readonly mappings: RouteMappedInputsRestoreContext;
  preparePublication(): void;
  recheck(): void;
  publish(): void;
  activate(): void;
  /** Existing route-host activation point; logical publication has already completed. */
  commit(): void | PromiseLike<void>;
  rollback(reason: unknown): void | PromiseLike<void>;
}

/** @internal A live terminal with real claimed route Owners and range. */
export interface PreparedProgressiveRouteBoundaryLive extends PreparedProgressiveRouteBoundaryBase {
  readonly admission: "live";
  /** Mark the exact point after the replacement nodes enter the retained route range. */
  markPublished(): void;
  readonly owner: Owner;
  readonly range: ClaimedRouteRange;
  readonly boundaryHost?: {
    readonly descriptor: ProgressiveBoundaryIdentityV1;
    readonly loadingOwner: Owner;
    readonly contentOwner: Owner;
    readonly control: AsyncBoundaryControl;
  };
  readonly newBoundaryHosts: readonly {
    readonly descriptor: ProgressiveBoundaryIdentityV1;
    readonly owner: Owner;
    readonly range: ClaimedRouteRange;
    readonly loadingOwner: Owner;
    readonly contentOwner: Owner;
    readonly control: AsyncBoundaryControl;
  }[];
  readonly selectedError?: {
    readonly selection: ProgressiveErrorBoundarySelectionV1;
    readonly previousSelection: ProgressiveErrorBoundarySelectionV1;
    readonly owner: Owner;
    readonly contentOwner: Owner;
    readonly range: ClaimedRouteRange;
    readonly control: ErrorBoundaryControl;
    readonly errorOwner: Owner;
    readonly failure: unknown;
  };
  readonly failedBoundary?: {
    readonly control: AsyncBoundaryControl;
    readonly selectedOwner: Owner;
    readonly failure: unknown;
  };
  readonly cancelledBoundary?: {
    readonly control: AsyncBoundaryControl;
    readonly selectedOwner: Owner;
  };
  readonly region?: DocumentFragment;
  readonly output?: Rendered;
}

/** @internal An authentic terminal whose original route occurrence has been revoked. */
export interface PreparedProgressiveRouteBoundaryWireOnly extends PreparedProgressiveRouteBoundaryBase {
  readonly admission: "wire-only";
  readonly boundaries: readonly [];
  readonly asyncBoundaries: readonly [];
  readonly boundaryHosts?: readonly [];
  readonly errorBoundaries?: readonly [];
  commit(): void | PromiseLike<void>;
  rollback(reason: unknown): void | PromiseLike<void>;
}

/** @internal One decoded terminal held for logical publication and later range activation. */
export type PreparedProgressiveRouteBoundary =
  | PreparedProgressiveRouteBoundaryLive
  | PreparedProgressiveRouteBoundaryWireOnly;

/** @internal Restore and claim in the existing runtime while Router/RouteHost remain unpublished. */
export async function prepareRouteResumeTree(
  target: Element,
  carrier: RouteResumeCarrier,
  authority: Omit<RouteResumeDecodeAuthority, "owners"> & {
    readonly descriptors: readonly (ComponentResumeDescriptor | Function)[];
    readonly onOwners: (owners: ReadonlyMap<string, Owner>) => void;
    readonly existingOwners?: readonly Owner[];
  },
): Promise<PreparedRouteResumeTree> {
  authority.root.owner.assertActive();

  if (
    authority.root.owner.parent ||
    authority.root.owner.state !== "building" ||
    authority.root.context.document !== target.ownerDocument ||
    carrier.responseIdentity !== authority.responseIdentity ||
    carrier.buildIdentity !== authority.buildIdentity ||
    carrier.renderIdentity !== authority.renderIdentity
  )
    return routeFault(
      "A route claim requires the exact fresh runtime and admitted carrier identity",
    );

  let decoded: DecodedRouteResumeGraph | undefined;
  const instances = new Map<string, ComponentInstance>();
  const nativeRanges = new Map<
    string,
    { readonly range: ClaimedRouteRange; readonly output: Rendered }
  >();
  let claim: PreparedResumeTree;

  try {
    claim = await prepareResumeTreeWithSourceGate(
      target,
      { version: 1, identity: carrier.responseIdentity, graph: carrier.graph },
      authority.descriptors,
      {},
      {
        root: authority.root,
        signal: authority.signal,
        initialSourceInput() {
          return decoded?.publication
            ? {
                requiredTransfer: decoded.publication.requiredTransfer,
                decodeSameArena: decoded.publication.decode,
              }
            : undefined;
        },
        awaitPreparedSources(candidate, input) {
          const preparedInput =
            input ??
            (decoded?.publication
              ? {
                  requiredTransfer: decoded.publication.requiredTransfer,
                  decodeSameArena: decoded.publication.decode,
                }
              : undefined);

          return awaitRoutePreparedSources(authority, candidate, preparedInput);
        },

        nativeRange(_ownerId, key, range) {
          const output = claimedRangeOutput(range.start, range.end, range.segments);

          nativeRanges.set(key, { range, output });

          return output;
        },

        structuralSources: () => decoded?.root.structuralSources ?? [],
        restoreStructuralInstance(owner, descriptor, inputs, output) {
          if (!decoded || !descriptor.definition || !inputs || typeof inputs !== "object")
            return routeFault("A structural item has no actual decoded route input mapping");

          const selector = inputs as {
            type?: unknown;
            id?: unknown;
            ownerId?: unknown;
            componentId?: unknown;
          };
          const definition = authority.definitions.get(descriptor.componentId);
          const mapping = decoded.root.mappedInputs.find((entry) => entry.id === selector.id);

          if (
            selector.type !== "route-mapped-inputs" ||
            !mapping ||
            definition !== descriptor.definition ||
            selector.ownerId !== owner.identity ||
            selector.componentId !== descriptor.componentId ||
            mapping.ownerId !== owner.identity ||
            mapping.componentId !== descriptor.componentId
          )
            return routeFault("A structural item selector has no exact actual route mapping");

          const instance = restoreComponentInstance(
            owner,
            definition,
            output,
            decoded.mappings,
            mapping.id,
            true,
          );

          instances.set(owner.identity, instance);
          return instance;
        },
        decode(
          rendered,
          owners,
          _claimRange,
          _hasClaimRange,
          _registerAsyncBoundary,
          stageLayouts,
        ) {
          for (const owner of authority.existingOwners ?? []) {
            owner.assertActive();

            if (
              owner.context !== authority.root.context ||
              owners.has(owner.identity) ||
              !owner.parent ||
              owners.get(owner.parent.identity) !== owner.parent
            )
              return routeFault("An adopted owner does not belong to the exact candidate ancestry");

            owners.set(owner.identity, owner);
          }

          const constructStagedOwner = createOwnerStagingFactory(authority.root.owner);

          for (const component of routeResumeOwnerRecords(carrier.graph)) {
            let parent: Owner | null = null;

            for (const identity of [...component.ancestry, component.owner]) {
              let owner = owners.get(identity);

              if (!owner) {
                if (!parent) return routeFault("A route occurrence has no actual root ancestor");

                owner = constructStagedOwner(parent, identity);

                owners.set(identity, owner);
              } else if (owner.parent !== parent)
                return routeFault("Conflicting route owner ancestry");

              parent = owner;
            }
          }

          const sourceWire = progressiveWireMetadata(carrier.graph.objects, carrier.graph.root);
          const sourceNative = readProgressiveNativeLayoutMetadata(sourceWire, carrier.graph.root);

          createProgressiveOwners(authority.root, owners, sourceNative.owners);
          stageLayouts(sourceNative.ranges);
          authority.onOwners(owners);

          decoded = decodeRouteResumeGraph(
            carrier.graph,
            {
              ...authority,
              owners,
              ...(carrier.version === 2 || carrier.version === 3
                ? {
                    asyncBoundaries: carrier.asyncBoundaries,
                    errorBoundaries: carrier.errorBoundaries,
                  }
                : {}),
            },
            rendered,
            true,
          );

          setRouteMappedInputsContext(authority.root.owner, decoded.mappings);

          return decoded.root.components;
        },
        asyncBoundaries:
          carrier.version === 2 || carrier.version === 3 ? carrier.asyncBoundaries : undefined,
        errorBoundaries:
          carrier.version === 2 || carrier.version === 3 ? carrier.errorBoundaries : undefined,
        errorFailure:
          carrier.version === 2 || carrier.version === 3
            ? (selection) => {
                if (!decoded)
                  return routeFault("A selected complete error view has no decoded route graph");

                return capturedRouteBoundaryFailure(
                  decoded.root,
                  decoded.mappings,
                  selection,
                  authority.definitions,
                );
              }
            : undefined,
        afterPrepare() {
          if (!decoded) return routeFault("The complete constructor pass lost its decoded route");

          decoded.finishPreparation?.();
        },
        componentOutputs: () => decoded?.root.componentOutputs,
        prepareComponentSources(owner, record, descriptor, observationCohort) {
          const mapping = decoded?.root.mappedInputs.find(
            (entry) => entry.ownerId === record.owner,
          );
          const definition = authority.definitions.get(record.componentId);

          if (!mapping || !definition || !decoded)
            return routeFault("A complete constructor has no exact input mapping");

          decoded.mappings.prepareResumeSources(
            owner,
            definition,
            mapping.id,
            record,
            descriptor,
            observationCohort,
          );
        },
        beforeCommit() {
          decoded?.mappings.finalize();
        },
        beforeResume(prepared) {
          if (carrier.version !== 2 && carrier.version !== 3) return;
          if (!decoded) return routeFault("Complete boundary hosts have no decoded route graph");

          for (const record of carrier.asyncBoundaries) {
            if (record.boundary.slot !== "async:filesystem-loading") continue;
            const routeNode = decoded.root.routeNodes.find(
              (route) => route.contentOwnerId === record.contentOwnerId,
            );

            if (!routeNode) continue;
            const parent = prepared.owners.get(record.parentOwnerId);

            if (!parent)
              return routeFault("A complete filesystem async host has no actual parent Owner");

            const asyncClaim = prepared.takeAsyncBoundary(parent, record.boundary.slot);

            if (
              asyncClaim.descriptor.ownerId !== record.boundary.ownerId ||
              asyncClaim.descriptor.key !== record.boundary.key ||
              asyncClaim.loadingOwner.identity !== record.loadingOwnerId ||
              asyncClaim.contentOwner.identity !== record.contentOwnerId ||
              asyncClaim.selected !== record.selected
            )
              return routeFault(
                "A complete filesystem async host differs from its claimed Owner record",
              );

            const instance = decoded.root.instances.find(
              (entry) =>
                entry.ownerId === record.contentOwnerId &&
                entry.routeNodeId === routeNode.routeNodeId,
            );

            if (
              !instance ||
              !instance.mappedInputsId ||
              !authority.restoreFilesystemBoundary?.(
                asyncClaim,
                routeNode,
                instances,
                decoded.mappings,
                instance.mappedInputsId,
              )
            )
              return routeFault("A complete filesystem async host has no actual RouteHost writer");
          }

          for (const selection of carrier.errorBoundaries) {
            if (selection.boundary.slot !== "filesystem-error") continue;
            const routeNode = decoded.root.routeNodes.find(
              (route) => route.errorBoundaryOwnerId === selection.boundary.ownerId,
            );

            if (!routeNode) continue;
            const boundaryOwner = prepared.owners.get(selection.boundary.ownerId);
            const parent = boundaryOwner?.parent;

            if (!parent)
              return routeFault("A complete filesystem error host has no actual parent Owner");

            const errorClaim = prepared.takeErrorBoundary(parent, selection.boundary.slot);

            if (
              boundaryIdentity(errorClaim.descriptor) !== boundaryIdentity(selection.boundary) ||
              (selection.kind === "content"
                ? errorClaim.selected !== "content" ||
                  errorClaim.contentOwner.identity !== selection.contentOwnerId
                : errorClaim.selected !== "error" ||
                  errorClaim.errorOwner.identity !== selection.viewOwnerId)
            )
              return routeFault(
                "A complete filesystem error host differs from its claimed Owner record",
              );

            if (!authority.restoreFilesystemErrorBoundary?.(errorClaim, routeNode))
              return routeFault("A complete filesystem error host has no actual RouteHost writer");
          }
        },
      },
    );
  } catch (error) {
    try {
      decoded?.discard?.();
    } catch (cleanupFailure) {
      throw new AggregateError(
        [error, cleanupFailure],
        "Route source preparation and decode cleanup failed",
        { cause: error },
      );
    }

    throw error;
  }

  try {
    if (!decoded) return routeFault("The route graph was not decoded");

    const outlets = new Map<string, ClaimedRouteRange>();
    const outletOutputs = new Map<string, Rendered>();

    for (const outlet of decoded.root.outlets) {
      const owner = claim.owners.get(outlet.ownerId);

      if (!owner || outlets.has(outlet.id))
        return routeFault("Invalid route outlet owner or identity");

      const range = claim.range(owner, outlet.key);

      outlets.set(outlet.id, range);
      outletOutputs.set(
        outlet.id,
        nativeRanges.get(outlet.key)?.output ??
          claimedRangeOutput(range.start, range.end, range.segments),
      );
    }

    for (const input of [decoded.root.application, ...decoded.root.instances]) {
      if (decoded.pendingRouteOwners.has(input.ownerId)) {
        if (
          !input.mappedInputsId ||
          !decoded.pendingRouteMappings.has(input.mappedInputsId) ||
          claim.outputs.has(input.ownerId)
        )
          return routeFault(
            "A selected-loading route instance has a conflicting continuation output",
          );

        continue;
      }

      const owner = claim.owners.get(input.ownerId);
      const definition = authority.definitions.get(input.componentId);

      if (!input.mappedInputsId)
        return routeFault("A complete route instance has no captured input mapping");

      const output =
        input.output.kind === "component-output"
          ? claim.outputs.get(input.output.ownerId)
          : outletOutputs.get(input.output.outletId);

      if (
        !owner ||
        !definition ||
        instances.has(input.ownerId) ||
        (input.output.kind === "component-output"
          ? !claim.outputs.has(input.output.ownerId)
          : !outletOutputs.has(input.output.outletId))
      )
        return routeFault("Invalid restored route instance");

      instances.set(
        input.ownerId,
        restoreComponentInstance(
          owner,
          definition,
          output,
          decoded.mappings,
          input.mappedInputsId,
          true,
        ),
      );
    }

    for (const input of decoded.root.mappedInputs) {
      if (decoded.pendingRouteMappings.has(input.id)) continue;
      if (instances.has(input.ownerId)) continue;

      const owner = claim.owners.get(input.ownerId);
      const definition = authority.definitions.get(input.componentId);

      if (!owner || !definition || !claim.outputs.has(input.ownerId))
        return routeFault("A nested restored component has no continuation output");

      instances.set(
        input.ownerId,
        restoreComponentInstance(
          owner,
          definition,
          claim.outputs.get(input.ownerId),
          decoded.mappings,
          input.id,
          true,
        ),
      );
    }

    if (carrier.version === 2 || carrier.version === 3) {
      claim.assertNoUnclaimedAsyncBoundaries();
      claim.assertNoUnclaimedErrorBoundaries();
    }

    let published = false;
    const rawPublish = decoded.publication?.publish;

    return {
      ...(decoded.publication
        ? {
            publication: {
              ...decoded.publication,
              publish() {
                rawPublish!();
                published = true;
              },
            },
          }
        : {}),
      root: decoded.root,
      claim,
      instances,
      outlets,
      outletOutputs,
      pendingRouteMappings: decoded.pendingRouteMappings,
      pendingRouteOwners: decoded.pendingRouteOwners,
      activate: () => claim.activate(),
      rollback(reason) {
        try {
          if (!published) decoded?.discard?.();
        } finally {
          claim.rollback(reason);
        }
      },
    };
  } catch (error) {
    decoded?.discard?.();
    claim.rollback(error);

    throw error;
  }
}

/** @internal Decode one actual progressive shell without requiring a Page continuation yet. */
export async function prepareProgressiveRouteResumeTree(
  target: Element,
  frame: ProgressiveShellFrameV2,
  authority: Omit<RouteResumeDecodeAuthority, "owners"> & {
    readonly descriptors: readonly (ComponentResumeDescriptor | Function)[];
    readonly onOwners: (owners: ReadonlyMap<string, Owner>) => void;
    readonly existingOwners?: readonly Owner[];
    readonly validateBoundary?: (
      boundary: ProgressiveBoundaryIdentityV1,
      root: RouteResumeGraphRootV1,
    ) => void;
    readonly restoreFilesystemBoundary?: RouteResumeDecodeAuthority["restoreFilesystemBoundary"];
    readonly restoreFilesystemErrorBoundary?: RouteResumeDecodeAuthority["restoreFilesystemErrorBoundary"];
  },
): Promise<PreparedRouteResumeTree> {
  authority.root.owner.assertActive();

  if (
    authority.root.owner.parent ||
    authority.root.owner.state !== "building" ||
    authority.root.context.document !== target.ownerDocument ||
    frame.sequence !== 0 ||
    frame.responseIdentity !== authority.responseIdentity ||
    frame.buildIdentity !== authority.buildIdentity ||
    frame.renderIdentity !== authority.renderIdentity ||
    !sameRouteResumeCaptureIdentity(frame.request, authority.request)
  )
    return routeFault(
      "A progressive route shell requires the exact fresh runtime and request identity",
    );

  const graphArena = createProgressiveResumeGraphArenaV1(
    frame.responseIdentity,
    inspectProgressiveRouteRecipe,
  );
  const rawShell = graphArena.prepare(frame.graphDelta);
  let shellRawResolved = false;

  try {
    const wire = progressiveWireMetadataFrom(
      (index) => rawShell.readDefinition(index),
      rawShell.objectEnd,
    );
    const envelope = wire.field(frame.graphDelta.root, "root");

    if (
      wire.keys(envelope).slice().sort().join("\u0000") !==
        [
          "kind",
          "root",
          "output",
          "boundaries",
          "boundaryHosts",
          "asyncBoundaries",
          "errorBoundaries",
        ]
          .sort()
          .join("\u0000") ||
      wire.field(envelope, "kind") !== "progressive-shell"
    )
      return routeFault("The progressive shell candidate has another captured envelope");

    wire.field(envelope, "output");
    const rootToken = wire.field(envelope, "root");
    const candidateRoot = readProgressiveRouteRoot(wire, rootToken);

    if (
      candidateRoot.responseIdentity !== frame.responseIdentity ||
      candidateRoot.buildIdentity !== frame.buildIdentity ||
      candidateRoot.renderIdentity !== frame.renderIdentity ||
      !sameRouteResumeCaptureIdentity(candidateRoot.request, frame.request) ||
      !sameRouteResumeCaptureIdentity(candidateRoot.request, authority.request)
    )
      return routeFault("The progressive shell graph does not match its admitted request identity");

    const boundaries = wire.read(wire.field(envelope, "boundaries"));
    const boundaryHosts = wire.read(wire.field(envelope, "boundaryHosts"));
    const asyncBoundaries = wire.read(wire.field(envelope, "asyncBoundaries"));
    const errorBoundaries = wire.read(wire.field(envelope, "errorBoundaries"));

    if (
      !Array.isArray(boundaries) ||
      !Array.isArray(boundaryHosts) ||
      !Array.isArray(asyncBoundaries) ||
      !Array.isArray(errorBoundaries) ||
      !sameBoundaryList(boundaries, frame.boundaries) ||
      !sameBoundaryHostList(boundaryHosts, frame.boundaryHosts) ||
      !sameAsyncBoundaryHostList(asyncBoundaries, frame.asyncBoundaries) ||
      !sameErrorBoundarySelectionList(errorBoundaries, frame.errorBoundaries)
    )
      return routeFault("The progressive shell candidate and frame sidecars disagree");

    assertProgressiveWireAllocations(
      readProgressiveWireAllocations(wire, rootToken),
      frame.inputAllocations,
      frame.responseIdentity,
    );
    const componentOwners = readProgressiveComponentOwners(wire, rootToken);

    if (new Set(componentOwners.map((record) => record.owner)).size !== componentOwners.length)
      return routeFault("The progressive shell repeats a component Owner record");
  } catch (error) {
    try {
      rawShell.discard();
    } catch (discardFailure) {
      throw new AggregateError(
        [error, discardFailure],
        "Progressive shell validation and discard failed",
        {
          cause: error,
        },
      );
    }

    throw error;
  }

  let root: RouteResumeGraphRootV1 | undefined;
  let mappings: RouteMappedInputsRestoreContext | undefined;
  let graphMaterializer: ProgressiveResumeGraphMaterializerV1 | undefined;
  let owners: Map<string, Owner> | undefined;
  let shellAllocations: readonly ProgressiveRouteMappedInputsAllocationV1[] =
    frame.inputAllocations;
  const hydrated = new Set<string>();
  const attached = new Set<string>();
  const allocated = new Set<string>();
  const wireOnlyBoundaries = new Set<string>();
  const boundaryRanges = new Map<
    string,
    {
      readonly descriptor: ProgressiveBoundaryIdentityV1;
      readonly owner: Owner;
      readonly range: ClaimedRouteRange;
    }
  >();
  const boundaryHosts = new Map<
    string,
    {
      readonly descriptor: ProgressiveBoundaryIdentityV1;
      readonly loadingOwner: Owner;
      readonly contentOwner: Owner;
    }
  >();
  const errorBoundaryRanges = new Map<
    string,
    {
      readonly selection: ProgressiveErrorBoundarySelectionV1;
      readonly owner: Owner;
      readonly range: ClaimedRouteRange;
      readonly control?: ErrorBoundaryControl;
    }
  >();
  const instances = new Map<string, ComponentInstance>();
  const asyncBoundaryClaims = new Map<string, AsyncBoundaryClaimV1>();

  let claim: PreparedResumeTree;

  try {
    claim = await prepareResumeTreeWithSourceGate(
      target,
      { version: 1, identity: frame.responseIdentity, graph: frame.graphDelta },
      authority.descriptors,
      {},
      {
        root: authority.root,
        signal: authority.signal,
        initialSourceInput() {
          return {
            requiredTransfer: rawShell.requiredTransfer,
            decodeSameArena(value: unknown) {
              if (!graphMaterializer)
                return routeFault("A Channel opening has no current graph arena");

              return rawShell.materializeReachable(value as ResumeValue, graphMaterializer);
            },
          };
        },
        awaitPreparedSources(candidate, input) {
          const preparedInput = input ?? {
            requiredTransfer: rawShell.requiredTransfer,
            decodeSameArena(value: unknown) {
              if (!graphMaterializer)
                return routeFault("The progressive shell source gate has no current graph arena");

              return rawShell.materializeReachable(value as ResumeValue, graphMaterializer);
            },
          };

          return awaitRoutePreparedSources(authority, candidate, preparedInput);
        },
        progressive: true,
        errorBoundaries: frame.errorBoundaries,
        errorFailure(selection) {
          if (!root || !mappings)
            return routeFault("A selected progressive error view has no decoded route graph");

          return capturedRouteBoundaryFailure(root, mappings, selection, authority.definitions);
        },
        nativeRange(_ownerId, _key, range) {
          return claimedRangeOutput(range.start, range.end, range.segments);
        },
        structuralSources: () => root?.structuralSources ?? [],
        restoreStructuralInstance(owner, descriptor, inputs, output) {
          if (!root || !mappings || !descriptor.definition || !inputs || typeof inputs !== "object")
            return routeFault("A shell structural item has no actual mapping context");

          const selector = inputs as {
            type?: unknown;
            id?: unknown;
            ownerId?: unknown;
            componentId?: unknown;
          };
          const definition = authority.definitions.get(descriptor.componentId);
          const mapping = root.mappedInputs.find((entry) => entry.id === selector.id);

          if (
            selector.type !== "route-mapped-inputs" ||
            !mapping ||
            definition !== descriptor.definition ||
            selector.ownerId !== owner.identity ||
            selector.componentId !== descriptor.componentId ||
            mapping.ownerId !== owner.identity ||
            mapping.componentId !== descriptor.componentId
          )
            return routeFault("A shell structural item selector has no actual source mapping");

          const instance = restoreComponentInstance(
            owner,
            definition,
            output,
            mappings,
            mapping.id,
            true,
          );

          instances.set(owner.identity, instance);
          return instance;
        },
        decode(
          rendered,
          claimOwners,
          claimRange,
          hasClaimRange,
          registerProgressiveAsyncBoundary,
          stageLayouts,
        ) {
          const wire = progressiveWireMetadataFrom(
            (index) => rawShell.readDefinition(index),
            rawShell.objectEnd,
          );

          owners = claimOwners;
          addExistingRouteOwners(authority.root, claimOwners, authority.existingOwners ?? []);
          const envelope = wire.field(frame.graphDelta.root, "root");
          const rootToken = wire.field(envelope, "root");
          const sourceNative = readProgressiveNativeLayoutMetadata(wire, rootToken);

          createProgressiveOwners(authority.root, claimOwners, sourceNative.owners);
          stageLayouts(sourceNative.ranges);
          const routeAuthority = readProgressiveRouteRoot(wire, rootToken);

          createProgressiveOwners(
            authority.root,
            claimOwners,
            readProgressiveComponentOwners(wire, rootToken),
          );
          createProgressiveRouteOwners(
            authority.root,
            claimOwners,
            routeAuthority,
            frame.boundaryHosts,
          );

          for (const route of routeAuthority.routeNodes) {
            if (!route.errorBoundaryOwnerId) continue;
            const roleOwner = claimOwners.get(route.ownerId);

            if (!roleOwner) {
              if (
                outletWithinProgressiveBoundary(
                  routeAuthority,
                  route.parentOutletId,
                  frame.boundaryHosts,
                )
              )
                continue;

              return routeFault("A progressive error role has no actual route Owner");
            }

            ensureOwner(authority.root, claimOwners, route.errorBoundaryOwnerId, roleOwner);
          }

          mappings = createRouteMappedInputsRestoreContext(frame.responseIdentity, claimOwners);
          const boundaryOwners = new Map<string, Owner>();

          for (const host of frame.asyncBoundaries) {
            const parentOwner = claimOwners.get(host.parentOwnerId);

            if (
              !parentOwner ||
              host.boundary.ownerId !== `${parentOwner.identity}/${host.boundary.slot}`
            )
              return routeFault("A progressive async host has no exact parent Owner identity");

            const owner = ensureOwner(
              authority.root,
              claimOwners,
              host.boundary.ownerId,
              parentOwner,
            );

            if (host.boundary.key !== resumeNodeKey(owner, host.boundary.slot))
              return routeFault("A progressive shell async host has another generated keyed range");

            const range = claimRange(owner, host.boundary.key);
            const loadingOwner = ensureOwner(
              authority.root,
              claimOwners,
              host.loadingOwnerId,
              owner,
            );
            const contentOwner = ensureOwner(
              authority.root,
              claimOwners,
              host.contentOwnerId,
              owner,
            );

            if (loadingOwner === contentOwner)
              return routeFault(
                "A progressive async range must have distinct loading and content Owners",
              );

            const asyncClaim: AsyncBoundaryClaimV1 = {
              descriptor: host.boundary,
              parentOwner,
              boundaryOwner: owner,
              loadingOwner,
              contentOwner,
              range,
              selected: host.selected,
            };

            registerProgressiveAsyncBoundary(asyncClaim);
            asyncBoundaryClaims.set(boundaryIdentity(host.boundary), asyncClaim);
            boundaryOwners.set(owner.identity, owner);
          }

          for (const descriptor of frame.boundaries) {
            const asyncClaim = asyncBoundaryClaims.get(boundaryIdentity(descriptor));

            if (!asyncClaim || asyncClaim.selected !== "loading")
              return routeFault(
                "A pending progressive boundary is absent from its selected loading host",
              );

            boundaryRanges.set(boundaryIdentity(descriptor), {
              descriptor,
              owner: asyncClaim.boundaryOwner,
              range: asyncClaim.range,
            });
          }

          for (const host of frame.boundaryHosts) {
            const asyncClaim = asyncBoundaryClaims.get(boundaryIdentity(host.boundary));

            if (
              !asyncClaim ||
              asyncClaim.selected !== "loading" ||
              asyncClaim.loadingOwner.identity !== host.loadingOwnerId ||
              asyncClaim.contentOwner.identity !== host.contentOwnerId
            )
              return routeFault(
                "A pending progressive host differs from its selected loading claim",
              );

            boundaryHosts.set(boundaryIdentity(host.boundary), {
              descriptor: host.boundary,
              loadingOwner: asyncClaim.loadingOwner,
              contentOwner: asyncClaim.contentOwner,
            });
          }

          const asyncClaimsByOwner = new Map(
            [...asyncBoundaryClaims.values()].map(
              (entry) => [entry.boundaryOwner.identity, entry] as const,
            ),
          );

          createProgressiveRouteOwners(
            authority.root,
            claimOwners,
            routeAuthority,
            frame.boundaryHosts,
          );
          createProgressiveRouteInstanceOwners(
            authority.root,
            claimOwners,
            routeAuthority,
            frame.boundaryHosts,
          );

          for (const allocation of shellAllocations) {
            const owner = claimOwners.get(allocation.ownerId);

            if (!owner)
              return routeFault("A progressive mapping Owner is absent from the route tree");

            const waiting =
              allocation.waitingBoundaryOwnerId === undefined
                ? undefined
                : boundaryOwners.get(allocation.waitingBoundaryOwnerId);

            if (allocation.waitingBoundaryOwnerId !== undefined && !waiting)
              return routeFault("A pending route mapping has no admitted boundary descriptor");

            if (waiting) {
              const host = asyncClaimsByOwner.get(waiting.identity);

              if (
                !host ||
                !isOwnerWithin(owner, host.contentOwner) ||
                (host.selected === "loading" &&
                  !boundaryHosts.has(boundaryIdentity(host.descriptor)))
              )
                return routeFault(
                  "A pending route mapping is outside its actual async content Owner",
                );
            }

            mappings.allocate(allocation, waiting);
            allocated.add(allocation.id);
            const definition = authority.definitions.get(allocation.componentId);

            if (!definition)
              return routeFault("A progressive route mapping has no selected compiled declaration");

            mappings.validate(owner, definition, allocation.id);
          }

          setRouteMappedInputsContext(authority.root.owner, mappings);

          graphMaterializer = createProgressiveRouteGraphMaterializer({
            responseIdentity: frame.responseIdentity,
            authority: { ...authority, owners: claimOwners },
            mappings,
            owners: claimOwners,
            claimRoot: authority.root,
            rendered,
            requiredTransfer: rawShell.requiredTransfer,
            assertCurrent() {
              authority.root.owner.assertActive();

              if (authority.root.owner.state !== "building")
                throw new RenderFault(
                  "resume-dependency-unavailable",
                  "The progressive shell claim is no longer building",
                );
            },
          });
          const decodedEnvelope = rawShell.readOperands(
            frame.graphDelta.root,
            graphMaterializer,
          ) as {
            readonly kind?: unknown;
            readonly root?: unknown;
            readonly output?: unknown;
            readonly boundaries?: unknown;
            readonly boundaryHosts?: unknown;
            readonly asyncBoundaries?: unknown;
            readonly errorBoundaries?: unknown;
          };

          if (
            decodedEnvelope.kind !== "progressive-shell" ||
            !decodedEnvelope.root ||
            !Array.isArray(decodedEnvelope.boundaries) ||
            !Array.isArray(decodedEnvelope.boundaryHosts) ||
            !Array.isArray(decodedEnvelope.asyncBoundaries) ||
            !Array.isArray(decodedEnvelope.errorBoundaries)
          )
            return routeFault("The progressive shell graph has another captured envelope");

          const decodedRoot = decodedEnvelope.root as RouteResumeGraphRootV1;

          root = decodedRoot;

          if (
            !sameBoundaryList(decodedEnvelope.boundaries, frame.boundaries) ||
            !sameBoundaryHostList(decodedEnvelope.boundaryHosts, frame.boundaryHosts) ||
            !sameAsyncBoundaryHostList(decodedEnvelope.asyncBoundaries, frame.asyncBoundaries) ||
            !sameErrorBoundarySelectionList(decodedEnvelope.errorBoundaries, frame.errorBoundaries)
          )
            return routeFault("The shell graph and progressive Owner inventories disagree");

          assertProgressiveAllocations(
            decodedRoot.mappedInputs,
            shellAllocations,
            frame.responseIdentity,
          );
          const visibleOutletIds = new Set(
            decodedRoot.outlets.flatMap((outlet) => {
              const owner = claimOwners.get(outlet.ownerId);

              return owner && hasClaimRange(owner, outlet.key) ? [outlet.id] : [];
            }),
          );

          validateRouteRoot(
            decodedRoot,
            { ...authority, owners: claimOwners },
            new Set(
              shellAllocations
                .filter((allocation) => {
                  const host =
                    allocation.waitingBoundaryOwnerId === undefined
                      ? undefined
                      : asyncClaimsByOwner.get(allocation.waitingBoundaryOwnerId);

                  return host?.selected === "loading";
                })
                .map((allocation) => allocation.id),
            ),
            frame.errorBoundaries,
            { visibleOutletIds, boundaryHosts: frame.boundaryHosts },
          );
          authority.validateComposition(decodedRoot, {
            visibleOutletIds,
            boundaryHosts: frame.boundaryHosts,
          });

          const componentOwners = new Set(decodedRoot.components.map((record) => record.owner));

          for (const input of decodedRoot.mappedInputs) {
            const owner = claimOwners.get(input.ownerId);
            const definition = authority.definitions.get(input.componentId);

            if (!owner || !definition)
              return routeFault("A shell mapping has no actual route Owner or definition");

            if (!componentOwners.has(input.ownerId)) {
              const pending = shellAllocations.find((allocation) => allocation.id === input.id);
              const pendingHost =
                pending?.waitingBoundaryOwnerId === undefined
                  ? undefined
                  : asyncClaimsByOwner.get(pending.waitingBoundaryOwnerId);

              if (
                !pending ||
                pendingHost?.selected !== "loading" ||
                !boundaryHosts.has(boundaryIdentity(pendingHost.descriptor))
              )
                return routeFault(
                  "A shell mapping is neither visible nor gated by an actual boundary",
                );

              mappings.hydrate(input);
              hydrated.add(input.id);
              mappings.validate(owner, definition, input.id);
              continue;
            }

            mappings.hydrate(input);
            hydrated.add(input.id);
            attached.add(input.id);
            mappings.validate(owner, definition, input.id);
          }

          for (const input of shellAllocations) {
            if (componentOwners.has(input.ownerId)) continue;

            if (input.waitingBoundaryOwnerId === undefined)
              return routeFault(
                "A shell mapping has neither a delivered continuation nor a waiting boundary",
              );

            const owner = claimOwners.get(input.ownerId);
            const host = [...boundaryHosts.values()].find(
              (entry) => entry.descriptor.ownerId === input.waitingBoundaryOwnerId,
            );

            if (!owner || !host || !isOwnerWithin(owner, host.contentOwner))
              return routeFault("A shell mapping is outside its actual waiting content Owner");
          }

          for (const descriptor of frame.boundaries)
            authority.validateBoundary?.(descriptor, decodedRoot);

          authority.onOwners(claimOwners);
          return decodedRoot.components;
        },
        afterPrepare() {
          if (!graphMaterializer || !root)
            return routeFault("The shell constructor pass lost its actual raw graph");

          const finalized = rawShell.materializeReachable(
            frame.graphDelta.root,
            graphMaterializer,
          ) as { readonly root?: unknown };

          if (finalized.root !== root)
            return routeFault("The shell operand and final graph identities differ");
        },
        prepareComponentSources(owner, record, descriptor, observationCohort) {
          const mapping = root?.mappedInputs.find((entry) => entry.ownerId === record.owner);
          const definition = authority.definitions.get(record.componentId);

          if (!mapping || !definition || !mappings)
            return routeFault("A shell constructor has no actual input mapping");

          mappings.prepareResumeSources(
            owner,
            definition,
            mapping.id,
            record,
            descriptor,
            observationCohort,
          );
        },
        beforeCommit() {
          if (!mappings) return routeFault("Progressive route mappings were not decoded");
          for (const id of attached) mappings.attach(id);
        },
        beforeResume(prepared) {
          if (!root || !mappings)
            return routeFault("Progressive boundary hosts have no decoded route graph");

          for (const host of frame.asyncBoundaries) {
            if (host.boundary.slot !== "async:filesystem-loading") continue;
            const routeNode = root.routeNodes.find(
              (route) => route.contentOwnerId === host.contentOwnerId,
            );

            if (!routeNode) continue;
            const allocation = shellAllocations.find(
              (entry) => entry.ownerId === host.contentOwnerId,
            );
            const registered = asyncBoundaryClaims.get(boundaryIdentity(host.boundary));

            if (!allocation || !registered)
              return routeFault(
                "A visible filesystem async host has no exact mapping or keyed range",
              );

            const parent = prepared.owners.get(host.parentOwnerId);

            if (!parent) return routeFault("A filesystem async host has no actual parent Owner");
            const asyncClaim = prepared.takeAsyncBoundary(parent, host.boundary.slot);

            if (
              asyncClaim.descriptor.ownerId !== host.boundary.ownerId ||
              asyncClaim.descriptor.key !== host.boundary.key ||
              asyncClaim.contentOwner.identity !== host.contentOwnerId ||
              asyncClaim.loadingOwner.identity !== host.loadingOwnerId ||
              asyncClaim.selected !== host.selected ||
              asyncClaim.range.start !== registered.range.start ||
              asyncClaim.range.end !== registered.range.end ||
              !authority.restoreFilesystemBoundary?.(
                asyncClaim,
                routeNode,
                instances,
                mappings,
                allocation.id,
              )
            )
              return routeFault(
                "A visible filesystem async host has no exact RouteHost restoration authority",
              );
          }

          for (const selection of frame.errorBoundaries) {
            if (selection.boundary.slot !== "filesystem-error") continue;
            const routeNode = root.routeNodes.find(
              (route) => route.errorBoundaryOwnerId === selection.boundary.ownerId,
            );

            if (!routeNode) continue;
            const boundaryOwner = prepared.owners.get(selection.boundary.ownerId);
            const parent = boundaryOwner?.parent;

            if (!parent) return routeFault("A filesystem error host has no actual parent Owner");
            const errorClaim = prepared.takeErrorBoundary(parent, selection.boundary.slot);

            if (
              boundaryIdentity(errorClaim.descriptor) !== boundaryIdentity(selection.boundary) ||
              (selection.kind === "content"
                ? errorClaim.selected !== "content" ||
                  errorClaim.contentOwner.identity !== selection.contentOwnerId
                : errorClaim.selected !== "error" ||
                  errorClaim.errorOwner.identity !== selection.viewOwnerId)
            )
              return routeFault("A filesystem error host differs from its claimed Owner record");

            if (!authority.restoreFilesystemErrorBoundary?.(errorClaim, routeNode))
              return routeFault(
                "A filesystem error host has no exact RouteHost restoration authority",
              );

            errorBoundaryRanges.set(boundaryIdentity(selection.boundary), {
              selection,
              owner: errorClaim.boundaryOwner,
              range: errorClaim.range,
              control: errorBoundaryControlFor(errorClaim.boundaryOwner),
            });
          }
        },
      },
    );
  } catch (error) {
    if (!shellRawResolved) {
      try {
        rawShell.discard();
        shellRawResolved = true;
      } catch (cleanupFailure) {
        throw new AggregateError(
          [error, cleanupFailure],
          "Progressive shell source preparation and discard failed",
          { cause: error },
        );
      }
    }

    throw error;
  }

  try {
    if (!root || !mappings || !owners || !graphMaterializer)
      return routeFault("The progressive route shell did not create its persistent claim");

    const retainedBoundaryHosts = new Map<
      string,
      {
        readonly descriptor: ProgressiveBoundaryIdentityV1;
        readonly loadingOwner: Owner;
        readonly contentOwner: Owner;
        readonly control: AsyncBoundaryControl;
      }
    >();

    for (const [identity, host] of boundaryHosts) {
      const boundary = boundaryRanges.get(identity);
      const control = boundary && asyncBoundaryControlFor(boundary.owner);

      if (!control)
        return routeFault("A delivered progressive async range has no actual restored control");

      retainedBoundaryHosts.set(identity, { ...host, control });
    }

    const retainedAsyncBoundaries = new Map<
      string,
      {
        readonly record: AsyncBoundaryHostRecordV1;
        readonly boundaryOwner: Owner;
        readonly loadingOwner: Owner;
        readonly contentOwner: Owner;
        readonly range: ClaimedRouteRange;
        readonly control: AsyncBoundaryControl;
      }
    >();

    for (const [identity, asyncClaim] of asyncBoundaryClaims) {
      const control = asyncBoundaryControlFor(asyncClaim.boundaryOwner);

      if (!control) return routeFault("A delivered async host has no actual restored control");
      const record = frame.asyncBoundaries.find(
        (entry) => boundaryIdentity(entry.boundary) === identity,
      );

      if (!record) return routeFault("A delivered async host lost its selected state record");
      retainedAsyncBoundaries.set(identity, {
        record,
        boundaryOwner: asyncClaim.boundaryOwner,
        loadingOwner: asyncClaim.loadingOwner,
        contentOwner: asyncClaim.contentOwner,
        range: asyncClaim.range,
        control,
      });
    }

    const retainedErrorBoundaries = new Map<
      string,
      {
        readonly selection: ProgressiveErrorBoundarySelectionV1;
        readonly owner: Owner;
        readonly range: ClaimedRouteRange;
        readonly control: ErrorBoundaryControl;
      }
    >();

    for (const [identity, entry] of errorBoundaryRanges) {
      const control = entry.control ?? errorBoundaryControlFor(entry.owner);

      if (!control)
        return routeFault("A delivered progressive error range has no actual restored control");

      retainedErrorBoundaries.set(identity, { ...entry, control });
    }

    const outlets = new Map<string, ClaimedRouteRange>();
    const outletOutputs = new Map<string, Rendered>();

    for (const outlet of root.outlets) {
      const owner = claim.owners.get(outlet.ownerId);

      if (outlets.has(outlet.id)) return routeFault("Invalid progressive route outlet authority");

      if (!owner) {
        if (outletWithinProgressiveBoundary(root, outlet.id, frame.boundaryHosts)) continue;
        return routeFault("A visible progressive route outlet has no actual Owner");
      }

      if (outlet.key !== resumeNodeKey(owner, outlet.occurrence))
        return routeFault("A progressive route outlet key differs from its actual Owner");

      if (!claim.hasRange(owner, outlet.key)) {
        if (outletWithinProgressiveBoundary(root, outlet.id, frame.boundaryHosts)) continue;
        return routeFault("A visible progressive route outlet has no exact native range");
      }

      if (outlet.parentOutletId) {
        const parentRecord = root.outlets.find((entry) => entry.id === outlet.parentOutletId);
        const parentOwner = parentRecord ? claim.owners.get(parentRecord.ownerId) : undefined;

        if (parentOwner && !isOwnerWithin(owner, parentOwner))
          return routeFault("A progressive child outlet has another actual Owner ancestry");

        if (!parentOwner && !outletWithinProgressiveBoundary(root, outlet.id, frame.boundaryHosts))
          return routeFault("A visible progressive child outlet has no actual parent Owner");
      }

      const range = claim.range(owner, outlet.key);

      outlets.set(outlet.id, range);
      outletOutputs.set(outlet.id, claimedRangeOutput(range.start, range.end, range.segments));
    }

    if (!outlets.has(root.routeHost.rootOutletId))
      return routeFault("The progressive shell omitted its actual root outlet range");

    for (const input of [root.application, ...root.instances]) {
      const owner = claim.owners.get(input.ownerId);
      const definition = authority.definitions.get(input.componentId);
      const output =
        input.output.kind === "component-output"
          ? claim.outputs.get(input.output.ownerId)
          : outletOutputs.get(input.output.outletId);
      const hasOutput =
        input.output.kind === "component-output"
          ? claim.outputs.has(input.output.ownerId)
          : outletOutputs.has(input.output.outletId);

      if (!definition || instances.has(input.ownerId))
        return routeFault("Invalid progressive route role instance");

      if (input.mappedInputsId === undefined) {
        if (
          input.role !== "application-shell" &&
          !hasOutput &&
          outletWithinProgressiveBoundary(root, input.parentOutletId, frame.boundaryHosts)
        )
          continue;

        return routeFault(
          "A progressive route instance omitted an input mapping outside a hidden admitted outlet",
        );
      }

      if (!owner)
        return routeFault("A delivered progressive route instance has no actual input Owner");

      if (!hasOutput && input.role !== "application-shell") {
        const pending = shellAllocations.find(
          (allocation) => allocation.id === input.mappedInputsId,
        );
        const pendingBoundary = pending?.waitingBoundaryOwnerId
          ? frame.boundaries.find((boundary) => boundary.ownerId === pending.waitingBoundaryOwnerId)
          : undefined;

        if (!pendingBoundary || !boundaryRanges.has(boundaryIdentity(pendingBoundary)))
          return routeFault(
            "A missing route continuation has no actual waiting boundary authority",
          );

        continue;
      }

      if (!hasOutput || !hydrated.has(input.mappedInputsId))
        return routeFault("A visible progressive route role lacks its output or hydrated mapping");

      instances.set(
        input.ownerId,
        restoreComponentInstance(owner, definition, output, mappings, input.mappedInputsId, true),
      );
    }

    for (const input of root.mappedInputs) {
      if (instances.has(input.ownerId) || !claim.outputs.has(input.ownerId)) continue;
      const owner = claim.owners.get(input.ownerId);
      const definition = authority.definitions.get(input.componentId);

      if (!owner || !definition || !hydrated.has(input.id))
        return routeFault("A visible nested progressive continuation lacks its input mapping");

      instances.set(
        input.ownerId,
        restoreComponentInstance(
          owner,
          definition,
          claim.outputs.get(input.ownerId),
          mappings,
          input.id,
          true,
        ),
      );
    }

    claim.assertNoUnclaimedAsyncBoundaries();
    claim.assertNoUnclaimedErrorBoundaries();

    const progressive = createPreparedProgressiveRouteResume({
      target,
      frame,
      authority,
      root,
      claim,
      mappings,
      graphArena,
      graphMaterializer,
      wireOnlyBoundaries,
      owners,
      instances,
      outlets,
      outletOutputs,
      attached,
      boundaryRanges,
      boundaryHosts: retainedBoundaryHosts,
      asyncBoundaries: retainedAsyncBoundaries,
      errorBoundaryRanges: retainedErrorBoundaries,
      initialAllocations: shellAllocations,
      allocated,
      hydrated,
      validateBoundary: authority.validateBoundary,
    });

    return {
      publication: {
        mappings,
        requiredTransfer: rawShell.requiredTransfer,
        mappedStateWrites: [],
        recheck: rawShell.recheck,
        publish() {
          rawShell.publish();
          shellRawResolved = true;
        },
        decode(value) {
          return rawShell.materializeReachable(value as ResumeValue, graphMaterializer!);
        },
      },
      root,
      claim,
      instances,
      outlets,
      outletOutputs,
      pendingRouteMappings: new Set(),
      pendingRouteOwners: new Set(),
      progressive,
      activate() {
        claim.activate();
        progressive.captureInitialSelections();
      },
      rollback(reason) {
        try {
          if (!shellRawResolved) {
            rawShell.discard();
            shellRawResolved = true;
          }
        } finally {
          claim.rollback(reason);
        }
      },
    };
  } catch (error) {
    if (!shellRawResolved) {
      rawShell.discard();
      shellRawResolved = true;
    }

    claim.rollback(error);
    throw error;
  }
}

/** @internal Select the actual Page, selected-error Page role or error-prefix query Owner from the shell graph. */
export function progressiveRouteQueryOwner(frame: ProgressiveShellFrameV2): string {
  if (frame.graphDelta.objectStart !== 0)
    return routeFault("A progressive query authority has no initial route graph");

  const wire = progressiveWireMetadata(frame.graphDelta.objects, frame.graphDelta.root);
  const envelope = wire.field(frame.graphDelta.root, "root");
  const rootToken = wire.field(envelope, "root");
  const root = readProgressiveRouteRoot(wire, rootToken);

  if (
    root.responseIdentity !== frame.responseIdentity ||
    !sameRouteResumeCaptureIdentity(root.request, frame.request)
  )
    return routeFault("The progressive query authority does not match its shell request");

  const selectedError = (ownerId: string): boolean =>
    frame.errorBoundaries.some(
      (selection) => selection.boundary.ownerId === ownerId && selection.kind === "error",
    );
  const page = root.routeNodes.find(
    (node) => node.role === "page" && node.routeNodeId === frame.request.routeId,
  );

  if (page) return page.ownerId;

  if (!page && root.routeHost.activeRole === "error") {
    const last = root.routeNodes[root.routeNodes.length - 1];

    if (
      last?.role === "error" &&
      !last.contentOwnerId &&
      last.errorBoundaryOwnerId &&
      selectedError(last.errorBoundaryOwnerId) &&
      routeNodeIsAncestorOrSelf(last.routeNodeId, frame.request.routeId)
    )
      return root.routeHost.ownerId;

    if (
      last?.role === "layout" &&
      !last.contentOwnerId &&
      last.errorBoundaryOwnerId &&
      selectedError(last.errorBoundaryOwnerId)
    )
      return root.routeHost.ownerId;
  }

  return routeFault("The progressive shell has no actual query Owner for its delivered route role");
}

function routeNodeIsAncestorOrSelf(
  ancestorRouteNodeId: string,
  descendantRouteNodeId: string,
): boolean {
  const segments = (value: string): readonly string[] | undefined => {
    if (
      !value.startsWith("/") ||
      value.includes("//") ||
      value.includes(String.fromCharCode(92)) ||
      value.includes("?") ||
      value.includes("#") ||
      (value.length > 1 && value.endsWith("/"))
    )
      return undefined;

    return value === "/" ? [] : value.slice(1).split("/");
  };
  const ancestor = segments(ancestorRouteNodeId);
  const descendant = segments(descendantRouteNodeId);

  return Boolean(
    ancestor &&
    descendant &&
    ancestor.length <= descendant.length &&
    ancestor.every((segment, index) => segment === descendant[index]),
  );
}

function sameRequest(left: RouteResumeRequestV1, right: RouteResumeRequestV1): boolean {
  return (
    left.href === right.href &&
    left.mountPath === right.mountPath &&
    left.routeId === right.routeId &&
    left.querySearch === right.querySearch &&
    sameParams(left.params, right.params)
  );
}

function sameStaticRouteResumeIdentity(
  left: StaticRouteResumeIdentityV1,
  right: StaticRouteResumeIdentityV1,
): boolean {
  return (
    left.kind === right.kind &&
    left.version === right.version &&
    left.variantId === right.variantId &&
    left.routeId === right.routeId &&
    left.pathname === right.pathname &&
    left.mountPath === right.mountPath &&
    sameParams(left.params, right.params) &&
    left.data === right.data &&
    (left.scope === null) === (right.scope === null) &&
    (left.scope === null ||
      (right.scope !== null &&
        left.scope.applicationId === right.scope.applicationId &&
        left.scope.publicationId === right.scope.publicationId &&
        left.scope.partitionId === right.scope.partitionId)) &&
    left.buildIdentity === right.buildIdentity &&
    left.renderIdentity === right.renderIdentity &&
    sameClosedClosureBindings(left.closureBindings, right.closureBindings)
  );
}

function sameRouteResumeCaptureIdentity(
  left: RouteResumeCaptureIdentityV1,
  right: RouteResumeCaptureIdentityV1,
): boolean {
  if ("kind" in left || "kind" in right)
    return "kind" in left && "kind" in right && sameStaticRouteResumeIdentity(left, right);

  return sameRequest(left, right);
}

function boundaryIdentity(boundary: ProgressiveBoundaryIdentityV1): string {
  return JSON.stringify([boundary.ownerId, boundary.slot, boundary.key]);
}

function sameBoundaryList(
  left: readonly unknown[],
  right: readonly ProgressiveBoundaryIdentityV1[],
): boolean {
  if (left.length !== right.length) return false;
  const parse = (value: unknown): string => {
    const record = object(value);

    exact(record, ["ownerId", "slot", "key"]);
    return boundaryIdentity({
      ownerId: string(record.ownerId),
      slot: string(record.slot),
      key: string(record.key),
    });
  };

  return left.every((value, index) => parse(value) === boundaryIdentity(right[index]!));
}

function sameBoundaryHostList(
  left: readonly unknown[],
  right: readonly ProgressiveBoundaryHostV1[],
): boolean {
  if (left.length !== right.length) return false;
  return left.every((value, index) => {
    const record = object(value);

    exact(record, ["boundary", "loadingOwnerId", "contentOwnerId"]);
    return (
      boundaryIdentity(parseBoundaryIdentity(record.boundary)) ===
        boundaryIdentity(right[index]!.boundary) &&
      string(record.loadingOwnerId) === right[index]!.loadingOwnerId &&
      string(record.contentOwnerId) === right[index]!.contentOwnerId
    );
  });
}

function sameAsyncBoundaryHostList(
  left: readonly unknown[],
  right: readonly AsyncBoundaryHostRecordV1[],
): boolean {
  if (left.length !== right.length) return false;
  return left.every((value, index) => {
    const record = object(value);

    exact(record, ["boundary", "parentOwnerId", "loadingOwnerId", "contentOwnerId", "selected"]);
    const expected = right[index]!;

    return (
      boundaryIdentity(parseBoundaryIdentity(record.boundary)) ===
        boundaryIdentity(expected.boundary) &&
      string(record.parentOwnerId) === expected.parentOwnerId &&
      string(record.loadingOwnerId) === expected.loadingOwnerId &&
      string(record.contentOwnerId) === expected.contentOwnerId &&
      record.selected === expected.selected
    );
  });
}

function sameErrorBoundarySelectionList(
  left: readonly unknown[],
  right: readonly ProgressiveErrorBoundarySelectionV1[],
): boolean {
  if (left.length !== right.length) return false;
  return left.every((value, index) => {
    const record = object(value);
    const expected = right[index]!;

    if (record.kind === "content") {
      exact(record, ["boundary", "kind", "contentOwnerId"]);
      return (
        expected.kind === "content" &&
        boundaryIdentity(parseBoundaryIdentity(record.boundary)) ===
          boundaryIdentity(expected.boundary) &&
        string(record.contentOwnerId) === expected.contentOwnerId
      );
    }

    if (record.kind === "error") {
      exact(record, ["boundary", "kind", "viewOwnerId"]);
      return (
        expected.kind === "error" &&
        boundaryIdentity(parseBoundaryIdentity(record.boundary)) ===
          boundaryIdentity(expected.boundary) &&
        string(record.viewOwnerId) === expected.viewOwnerId
      );
    }

    return false;
  });
}

function parseBoundaryIdentity(value: unknown): ProgressiveBoundaryIdentityV1 {
  const record = object(value);

  exact(record, ["ownerId", "slot", "key"]);
  return { ownerId: string(record.ownerId), slot: string(record.slot), key: string(record.key) };
}

function addExistingRouteOwners(
  root: RuntimeRoot,
  owners: Map<string, Owner>,
  existing: readonly Owner[],
): void {
  for (const owner of existing) {
    owner.assertActive();

    if (
      owner.context !== root.context ||
      owners.has(owner.identity) ||
      !owner.parent ||
      owners.get(owner.parent.identity) !== owner.parent
    )
      return routeFault("An existing RouteHost Owner does not belong to the progressive root");

    owners.set(owner.identity, owner);
  }
}

function createProgressiveRouteOwners(
  root: RuntimeRoot,
  owners: Map<string, Owner>,
  routeRoot: RouteResumeGraphRootV1,
  boundaryHosts: readonly ProgressiveBoundaryHostV1[],
): void {
  for (const route of routeRoot.routeNodes) {
    const parent = owners.get(route.parentOwnerId);

    if (!parent) {
      if (outletWithinProgressiveBoundary(routeRoot, route.parentOutletId, boundaryHosts)) continue;
      return routeFault("A progressive route role has no actual parent Owner");
    }

    ensureOwner(root, owners, route.ownerId, parent);
  }

  for (const role of [routeRoot.application.ownerId, routeRoot.routeHost.ownerId]) {
    if (role === root.owner.identity) continue;

    if (!owners.has(role)) {
      const parentId = role === "route-host" ? root.owner.identity : undefined;
      const parent = parentId ? owners.get(parentId) : undefined;

      if (!parent) return routeFault("A progressive route root has an unknown Owner identity");
      ensureOwner(root, owners, role, parent);
    }
  }
}

function createProgressiveRouteInstanceOwners(
  root: RuntimeRoot,
  owners: Map<string, Owner>,
  routeRoot: RouteResumeGraphRootV1,
  boundaryHosts: readonly ProgressiveBoundaryHostV1[],
): void {
  for (const instance of routeRoot.instances) {
    const route = routeRoot.routeNodes.find((entry) => entry.routeNodeId === instance.routeNodeId);

    if (!route || route.contentOwnerId !== instance.ownerId)
      return routeFault("A progressive route instance has no structural role authority");

    const parent = owners.get(instance.parentOwnerId);

    if (!parent) {
      if (outletWithinProgressiveBoundary(routeRoot, instance.parentOutletId, boundaryHosts))
        continue;

      return routeFault("A progressive route instance has no admitted actual parent Owner");
    }

    ensureOwner(root, owners, instance.ownerId, parent);
  }
}

export function outletWithinProgressiveBoundary(
  routeRoot: RouteResumeGraphRootV1,
  outletId: string,
  boundaryHosts: readonly ProgressiveBoundaryHostV1[],
): boolean {
  const outlets = new Map(routeRoot.outlets.map((outlet) => [outlet.id, outlet]));
  const visited = new Set<string>();
  let current = outlets.get(outletId);

  while (current && !visited.has(current.id)) {
    visited.add(current.id);
    if (boundaryHosts.some((host) => host.contentOwnerId === current!.ownerId)) return true;
    current = current.parentOutletId ? outlets.get(current.parentOutletId) : undefined;
  }

  return false;
}

function createProgressiveOwners(
  root: RuntimeRoot,
  owners: Map<string, Owner>,
  records: readonly NativeResumeOwnerRecord[],
): void {
  const constructStagedOwner = createOwnerStagingFactory(root.owner);

  for (const record of records) {
    let parent: Owner | null = null;

    for (const identity of [...record.ancestry, record.owner]) {
      let owner = owners.get(identity);

      if (!owner) {
        if (!parent) return routeFault("A progressive component has no actual root ancestor");
        owner = constructStagedOwner(parent, identity);
        owners.set(identity, owner);
      } else if (owner.parent !== parent)
        return routeFault("A progressive component has conflicting Owner ancestry");

      parent = owner;
    }

    if (parent?.parent?.identity !== (record.parent ?? undefined))
      return routeFault("A progressive component has conflicting direct parent authority");
  }
}

function ensureOwner(
  root: RuntimeRoot,
  owners: Map<string, Owner>,
  identity: string,
  parent: Owner,
): Owner {
  const existing = owners.get(identity);

  if (existing) {
    if (existing.parent !== parent)
      return routeFault("A progressive Owner has another actual parent");

    return existing;
  }

  const owner = createOwnerStagingFactory(root.owner)(parent, identity);

  owners.set(identity, owner);
  return owner;
}

function ensureProgressiveBoundaryOwner(
  root: RuntimeRoot,
  owners: Map<string, Owner>,
  descriptor: ProgressiveBoundaryIdentityV1,
): Owner {
  const parentIdentity = descriptor.ownerId.slice(0, -(descriptor.slot.length + 1));

  if (!parentIdentity || !descriptor.ownerId.endsWith(`/${descriptor.slot}`))
    return routeFault("A progressive boundary identity is not a generated child Owner");

  const parent = owners.get(parentIdentity);

  if (!parent) return routeFault("A progressive boundary has no restored parent Owner ancestry");
  const existing = owners.get(descriptor.ownerId);

  if (existing) {
    if (existing.parent !== parent)
      return routeFault("A progressive boundary has another actual parent Owner");

    return existing;
  }

  return ensureOwner(root, owners, descriptor.ownerId, parent);
}

function isOwnerWithin(owner: Owner, ancestor: Owner): boolean {
  for (let current: Owner | null = owner; current; current = current.parent)
    if (current === ancestor) return true;

  return false;
}

interface ProgressiveWireMetadata {
  field(value: unknown, name: string): unknown;
  items(value: unknown): readonly unknown[];
  string(value: unknown): string;
  read(value: unknown): unknown;
  keys(value: unknown): readonly string[];
}

function progressiveWireMetadata(
  objects: readonly (ResumeObject | RouteResumeObjectV1)[],
  _root: unknown,
): ProgressiveWireMetadata {
  return progressiveWireMetadataFrom((index) => objects[index], objects.length);
}

function progressiveWireMetadataFrom(
  readDefinition: (index: number) => unknown,
  objectCount: number,
): ProgressiveWireMetadata {
  const entry = (value: unknown): Record<string, unknown> => {
    const reference = object(value);

    if (
      reference.type !== "reference" ||
      typeof reference.value !== "number" ||
      !Number.isSafeInteger(reference.value) ||
      reference.value < 0 ||
      reference.value >= objectCount
    )
      return routeFault("Progressive route metadata must reference its persistent object table");

    return object(readDefinition(reference.value));
  };
  const field = (value: unknown, name: string): unknown => {
    const target = entry(value);

    if (target.type !== "object" && target.type !== "array")
      return routeFault("Progressive route metadata must use ordinary data records");

    const properties = Array.isArray(target.properties) ? target.properties : [];
    const property = properties.map(object).find((candidate) => candidate.key === name);

    if (!property) return routeFault(`Missing progressive route metadata field ${name}`);
    return property.value;
  };
  const keys = (value: unknown): readonly string[] => {
    const target = entry(value);

    if (target.type !== "object" || !Array.isArray(target.properties))
      return routeFault("Progressive route envelopes must use ordinary data records");

    const names = target.properties.map((propertyValue) => {
      const name = object(propertyValue).key;

      if (typeof name !== "string") return routeFault("Progressive route fields need string names");
      return name;
    });

    if (new Set(names).size !== names.length)
      return routeFault("Progressive route envelopes cannot repeat fields");

    return names;
  };
  const items = (value: unknown): readonly unknown[] => {
    const target = entry(value);

    if (
      target.type !== "array" ||
      typeof target.length !== "number" ||
      !Number.isSafeInteger(target.length) ||
      target.length < 0
    )
      return routeFault("Invalid progressive route metadata array");

    const entries: unknown[] = [];

    for (let index = 0; index < target.length; index++) entries.push(field(value, String(index)));
    return entries;
  };
  const read = (value: unknown, active = new Set<object>()): unknown => {
    if (
      value === null ||
      typeof value === "string" ||
      typeof value === "boolean" ||
      typeof value === "number"
    )
      return value;

    const token = object(value);

    if (token.type === "undefined") return undefined;

    if (token.type === "number") {
      switch (token.value) {
        case "NaN":
          return NaN;
        case "Infinity":
          return Infinity;
        case "-Infinity":
          return -Infinity;
        case "-0":
          return -0;
        default:
          return routeFault("Invalid progressive route metadata number");
      }
    }

    const reference = entry(value);

    if (active.has(reference))
      return routeFault("Progressive route authority cannot contain a cycle");

    if (reference.type !== "object" && reference.type !== "array")
      return routeFault("Progressive route authority requires plain data records");

    active.add(reference);
    let result: unknown;

    if (reference.type === "array") {
      const length = reference.length;
      const values: unknown[] = typeof length === "number" ? [] : [length];

      if (typeof length === "number") values.length = length;

      for (const propertyValue of Array.isArray(reference.properties) ? reference.properties : []) {
        const property = object(propertyValue);

        if (typeof property.key !== "string") return routeFault("Invalid progressive array key");
        const index = Number(property.key);

        if (
          String(index) !== property.key ||
          !Number.isSafeInteger(index) ||
          index < 0 ||
          index >= values.length
        )
          return routeFault("Invalid progressive route array index");

        values[index] = read(property.value, active);
      }

      result = values;
    } else {
      const fields: Record<string, unknown> = Object.create(null) as Record<string, unknown>;

      for (const propertyValue of Array.isArray(reference.properties) ? reference.properties : []) {
        const property = object(propertyValue);

        if (typeof property.key !== "string")
          return routeFault("Invalid progressive route record key");

        fields[property.key] = read(property.value, active);
      }

      result = fields;
    }

    active.delete(reference);
    return result;
  };

  return { field, items, string: (value) => string(value), read, keys };
}

function progressiveArenaWireMetadata(
  arena: ProgressiveResumeGraphArenaV1,
): ProgressiveWireMetadata {
  return progressiveWireMetadataFrom((index) => arena.readDefinition(index), arena.objectCount);
}

function readProgressiveRouteRoot(
  wire: ProgressiveWireMetadata,
  rootToken: unknown,
): RouteResumeGraphRootV1 {
  if (wire.field(rootToken, "kind") !== "filesystem-route-adoption")
    return routeFault("A progressive shell has no filesystem route root");

  const responseIdentity = wire.string(wire.field(rootToken, "responseIdentity"));
  const buildIdentity = wire.string(wire.field(rootToken, "buildIdentity"));
  const renderIdentity = wire.string(wire.field(rootToken, "renderIdentity"));
  const readRecord = (value: unknown): Record<string, unknown> => {
    const decoded = wire.read(value);

    if (typeof decoded !== "object" || decoded === null || Array.isArray(decoded))
      return routeFault("Invalid progressive route record");

    return decoded as Record<string, unknown>;
  };
  const decodeParams = (value: unknown): RouteParams => {
    const fields = readRecord(value);
    const params: Record<string, string | readonly string[]> = Object.create(null) as Record<
      string,
      string | readonly string[]
    >;

    for (const [key, raw] of Object.entries(fields)) {
      if (typeof raw === "string") params[key] = raw;
      else if (Array.isArray(raw) && raw.every((item) => typeof item === "string"))
        params[key] = raw as string[];
      else return routeFault("Invalid progressive route params");
    }

    return params;
  };
  const requestRaw = readRecord(wire.field(rootToken, "request"));
  const request: RouteResumeRequestV1 = {
    href: wire.string(requestRaw.href),
    mountPath: wire.string(requestRaw.mountPath),
    routeId: wire.string(requestRaw.routeId),
    params: decodeParams(requestRaw.params),
    querySearch:
      typeof requestRaw.querySearch === "string"
        ? requestRaw.querySearch
        : routeFault("Invalid progressive route query search"),
  };

  return {
    kind: "filesystem-route-adoption",
    responseIdentity,
    buildIdentity,
    renderIdentity,
    request,
    application: readRecord(wire.field(rootToken, "application")) as unknown as RouteRootInstanceV1,
    routeHost: readRecord(
      wire.field(rootToken, "routeHost"),
    ) as unknown as RouteResumeGraphRootV1["routeHost"],
    mappedInputs: [] as unknown as RouteMappedInputsRecordV1[],
    routeNodes: wire.read(
      wire.field(rootToken, "routeNodes"),
    ) as RouteResumeGraphRootV1["routeNodes"],
    outlets: wire.read(wire.field(rootToken, "outlets")) as readonly RouteOutletRecordV1[],
    instances: wire.read(wire.field(rootToken, "instances")) as readonly RouteInstanceRecordV1[],
    components: [] as readonly ComponentResumeRecord[],
  };
}

function readProgressiveNativeLayoutMetadata(
  wire: ProgressiveWireMetadata,
  rootToken: unknown,
): {
  readonly owners: readonly NativeResumeOwnerRecord[];
  readonly ranges: readonly NativeLayoutRangeResumeRecord[];
} {
  const ownerRows: NativeResumeOwnerRecord[] = [];
  const ranges: NativeLayoutRangeResumeRecord[] = [];
  const optionalItems = (value: unknown, name: string): readonly unknown[] =>
    wire.keys(value).includes(name) ? wire.items(wire.field(value, name)) : [];
  const addRegion = (value: unknown): void => {
    const owner = wire.string(wire.field(value, "ownerId"));
    const parent = wire.string(wire.field(value, "parentOwnerId"));
    const ancestry = wire
      .items(wire.field(value, "ancestry"))
      .map((identity) => wire.string(identity));

    ownerRows.push({ owner, parent, ancestry });

    for (const item of wire.items(wire.field(value, "items")))
      ownerRows.push({
        owner: wire.string(wire.field(item, "ownerId")),
        parent: owner,
        ancestry: [...ancestry, owner],
      });
  };
  const addSource = (value: unknown): void => {
    for (const region of optionalItems(value, "structuralRegions")) addRegion(region);

    for (const token of optionalItems(value, "nativeRanges")) {
      const value = wire.read(token);

      if (!value || typeof value !== "object" || Array.isArray(value))
        return routeFault("Invalid source-native layout metadata");

      const row = value as NativeLayoutRangeResumeRecord;

      if (
        typeof row.ownerId !== "string" ||
        !(row.parentOwnerId === null || typeof row.parentOwnerId === "string") ||
        !Array.isArray(row.ancestry) ||
        !row.ancestry.every((identity) => typeof identity === "string") ||
        !Array.isArray(row.segments)
      )
        return routeFault("Invalid source-native Owner ancestry");

      ranges.push(row);
      ownerRows.push({ owner: row.ownerId, parent: row.parentOwnerId, ancestry: row.ancestry });
    }
  };

  for (const component of optionalItems(rootToken, "components")) addSource(component);
  for (const source of optionalItems(rootToken, "structuralSources")) addSource(source);
  return { owners: ownerRows, ranges };
}

function readProgressiveComponentOwners(
  wire: ProgressiveWireMetadata,
  rootToken: unknown,
): readonly ProgressiveResumeOwnerRecordV1[] {
  return wire.items(wire.field(rootToken, "components")).map((value) => ({
    owner: wire.string(wire.field(value, "owner")),
    parent: wire.field(value, "parent") === null ? null : wire.string(wire.field(value, "parent")),
    ancestry: wire.items(wire.field(value, "ancestry")).map((identity) => wire.string(identity)),
    componentId: wire.string(wire.field(value, "componentId")),
  }));
}

function assertProgressiveAllocations(
  records: readonly RouteMappedInputsRecordV1[],
  allocations: readonly ProgressiveRouteMappedInputsAllocationV1[],
  responseIdentity: string,
): void {
  if (records.length !== allocations.length)
    return routeFault("A shell input allocation inventory is incomplete");

  const expected = new Map(records.map((record) => [record.id, record]));

  if (expected.size !== records.length)
    return routeFault("A shell repeats one input mapping record");

  for (const allocation of allocations) {
    const record = expected.get(allocation.id);

    if (
      !record ||
      allocation.responseIdentity !== responseIdentity ||
      record.responseIdentity !== responseIdentity ||
      allocation.ownerId !== record.ownerId ||
      allocation.componentId !== record.componentId ||
      allocation.slots.length !== record.transfer.slots.length
    )
      return routeFault("A shell input allocation disagrees with its captured mapping");

    for (const slot of allocation.slots) {
      const value = record.transfer.slots.find((entry) => entry.name === slot.name);

      if (
        !value ||
        slot.schema.kind !== value.schema.kind ||
        slot.schema.optional !== value.schema.optional ||
        slot.present !== value.present ||
        slot.defined !== (value.value !== undefined)
      )
        return routeFault("A shell input allocation changed its captured slot schema");
    }

    expected.delete(allocation.id);
  }

  if (expected.size) return routeFault("A shell omitted an actual input allocation");
}

interface ProgressiveWireInputSlotV1 {
  readonly name: string;
  readonly kind: string;
  readonly optional: boolean;
  readonly present: boolean;
  readonly defined: boolean;
}

interface ProgressiveWireInputRecordV1 {
  readonly id: string;
  readonly responseIdentity: string;
  readonly componentId: string;
  readonly ownerId: string;
  readonly slots: readonly ProgressiveWireInputSlotV1[];
}

function assertProgressiveWireAllocations(
  records: readonly ProgressiveWireInputRecordV1[],
  allocations: readonly ProgressiveRouteMappedInputsAllocationV1[],
  responseIdentity: string,
): void {
  if (records.length !== allocations.length)
    return routeFault("A progressive wire allocation inventory is incomplete");

  const expected = new Map(records.map((record) => [record.id, record]));

  if (expected.size !== records.length)
    return routeFault("A progressive wire graph repeats one input mapping record");

  for (const allocation of allocations) {
    const record = expected.get(allocation.id);

    if (
      !record ||
      allocation.responseIdentity !== responseIdentity ||
      record.responseIdentity !== responseIdentity ||
      allocation.ownerId !== record.ownerId ||
      allocation.componentId !== record.componentId ||
      allocation.slots.length !== record.slots.length
    )
      return routeFault(
        "A progressive wire allocation disagrees with its captured mapping metadata",
      );

    const slots = new Map(record.slots.map((slot) => [slot.name, slot]));

    if (slots.size !== record.slots.length)
      return routeFault("A progressive wire graph repeats one input slot");

    for (const allocationSlot of allocation.slots) {
      const slot = slots.get(allocationSlot.name);

      if (
        !slot ||
        slot.kind !== allocationSlot.schema.kind ||
        slot.optional !== allocationSlot.schema.optional ||
        slot.present !== allocationSlot.present ||
        slot.defined !== allocationSlot.defined
      )
        return routeFault("A progressive wire allocation changed its captured slot schema");

      slots.delete(allocationSlot.name);
    }

    if (slots.size) return routeFault("A progressive wire allocation omitted a captured slot");
    expected.delete(allocation.id);
  }

  if (expected.size)
    return routeFault("A progressive wire graph omitted an actual input allocation");
}

function readProgressiveWireAllocations(
  wire: ProgressiveWireMetadata,
  envelope: unknown,
): readonly ProgressiveWireInputRecordV1[] {
  const booleanValue = (value: unknown): boolean => {
    const decoded = wire.read(value);

    if (typeof decoded !== "boolean")
      return routeFault("A progressive mapping field is not boolean");

    return decoded;
  };

  return wire
    .items(wire.field(envelope, "mappedInputs"))
    .map((input): ProgressiveWireInputRecordV1 => {
      if (
        wire.keys(input).slice().sort().join("\u0000") !==
        ["id", "responseIdentity", "componentId", "ownerId", "transfer"].sort().join("\u0000")
      )
        return routeFault("A progressive mapped-input record has another field set");

      const transfer = wire.field(input, "transfer");

      if (
        wire.keys(transfer).slice().sort().join("\u0000") !==
          ["type", "slots"].sort().join("\u0000") ||
        wire.field(transfer, "type") !== "container"
      )
        return routeFault("A progressive mapped-input record requires a container transfer");

      const slots = wire.items(wire.field(transfer, "slots")).map((slot) => {
        if (
          wire.keys(slot).slice().sort().join("\u0000") !==
          ["name", "schema", "value", "present"].sort().join("\u0000")
        )
          return routeFault("A progressive mapped-input slot has another field set");

        const schema = wire.field(slot, "schema");

        if (
          wire.keys(schema).slice().sort().join("\u0000") !==
          ["kind", "optional"].sort().join("\u0000")
        )
          return routeFault("A progressive mapped-input schema has another field set");

        const value = wire.field(slot, "value");
        const absentValue =
          typeof value === "object" && value !== null && object(value).type === "undefined";

        return {
          name: wire.string(wire.field(slot, "name")),
          kind: wire.string(wire.field(schema, "kind")),
          optional: booleanValue(wire.field(schema, "optional")),
          present: booleanValue(wire.field(slot, "present")),
          defined: !absentValue,
        };
      });

      return {
        id: wire.string(wire.field(input, "id")),
        responseIdentity: wire.string(wire.field(input, "responseIdentity")),
        componentId: wire.string(wire.field(input, "componentId")),
        ownerId: wire.string(wire.field(input, "ownerId")),
        slots,
      };
    });
}

function assertProgressiveTerminalWireEnvelope(
  frame: ProgressiveBoundaryTerminalFrameV1,
  wire: ProgressiveWireMetadata | undefined,
  objectCount: number,
  region?: DocumentFragment,
): void {
  if (frame.outcome === "cancelled") {
    if (frame.graphDelta || frame.errorView || region)
      return routeFault("A cancelled progressive terminal cannot carry raw graph or native output");

    return;
  }

  const delta = frame.errorView?.graphDelta ?? frame.graphDelta;

  if (!delta || !wire || delta.objectStart + delta.objects.length !== objectCount)
    return routeFault("A progressive terminal raw graph candidate is not contiguous");

  const envelope = wire.field(delta.root, "root");
  const expectedBoundary = frame.errorView?.boundary ?? frame.boundary;

  if (frame.outcome === "failed" && !frame.errorView) {
    if (
      region ||
      frame.declaredBoundaries.length ||
      frame.inputAllocations ||
      frame.asyncBoundaries ||
      frame.boundaryHosts ||
      frame.errorBoundaries ||
      wire.keys(envelope).slice().sort().join("\u0000") !==
        ["boundary", "failure", "kind"].sort().join("\u0000") ||
      wire.field(envelope, "kind") !== "progressive-boundary-failure" ||
      boundaryIdentity(
        wire.read(wire.field(envelope, "boundary")) as ProgressiveBoundaryIdentityV1,
      ) !== boundaryIdentity(expectedBoundary)
    )
      return routeFault(
        "A failed progressive terminal without an error view has another raw graph envelope",
      );

    wire.field(envelope, "failure");
    return;
  }

  if (!region || (frame.outcome === "failed" && !frame.errorView))
    return routeFault("A progressive rendered terminal requires its actual native region");

  const expectedFields = frame.errorView
    ? [
        "kind",
        "boundary",
        "viewOwnerId",
        "failure",
        "output",
        "components",
        "mappedInputs",
        "boundaryHosts",
        "asyncBoundaries",
        "errorBoundaries",
      ]
    : [
        "kind",
        "boundary",
        "output",
        "components",
        "mappedInputs",
        "boundaryHosts",
        "asyncBoundaries",
        "errorBoundaries",
      ];

  if (
    wire.keys(envelope).slice().sort().join("\u0000") !== expectedFields.sort().join("\u0000") ||
    wire.field(envelope, "kind") !==
      (frame.errorView ? "progressive-error-view" : "progressive-boundary-output") ||
    boundaryIdentity(
      wire.read(wire.field(envelope, "boundary")) as ProgressiveBoundaryIdentityV1,
    ) !== boundaryIdentity(expectedBoundary)
  )
    return routeFault("A progressive rendered terminal has another raw graph envelope");

  if (
    frame.errorView &&
    wire.string(wire.field(envelope, "viewOwnerId")) !== frame.errorView.viewOwnerId
  )
    return routeFault("A progressive error-view graph has another fallback Owner");

  const allocations = frame.errorView?.inputAllocations ?? frame.inputAllocations;
  const declared = frame.errorView?.declaredBoundaries ?? frame.declaredBoundaries;
  const hosts = frame.errorView?.boundaryHosts ?? frame.boundaryHosts ?? [];
  const asyncHosts = frame.errorView?.asyncBoundaries ?? frame.asyncBoundaries ?? [];
  const errors = frame.errorView?.errorBoundaries ?? frame.errorBoundaries ?? [];

  if (
    !allocations ||
    !sameBoundaryHostList(
      wire.read(wire.field(envelope, "boundaryHosts")) as readonly unknown[],
      hosts,
    ) ||
    !sameAsyncBoundaryHostList(
      wire.read(wire.field(envelope, "asyncBoundaries")) as readonly unknown[],
      asyncHosts,
    ) ||
    !sameErrorBoundarySelectionList(
      wire.read(wire.field(envelope, "errorBoundaries")) as readonly unknown[],
      errors,
    )
  )
    return routeFault("A progressive terminal graph and its raw Owner sidecars disagree");

  assertProgressiveWireAllocations(
    readProgressiveWireAllocations(wire, envelope),
    allocations,
    frame.responseIdentity,
  );
  const actualRanges = progressiveRegionChildRangeKeys(region!);

  for (const key of [
    ...declared.map((entry) => entry.key),
    ...asyncHosts.map((entry) => entry.boundary.key),
    ...errors.map((entry) => entry.boundary.key),
  ])
    if (!actualRanges.has(key))
      return routeFault("A progressive wire sidecar has no matching native child range");
}

function progressiveRegionChildRangeKeys(region: DocumentFragment): ReadonlySet<string> {
  const starts = new Map<string, Comment>();
  const ranges = new Set<string>();
  const pending: Node[] = [];

  for (let index = region.childNodes.length - 1; index >= 0; index--)
    pending.push(region.childNodes.item(index)!);

  while (pending.length) {
    const node = pending.pop()!;

    if (node.nodeType === 8) {
      const comment = node as Comment;
      const opening = /^hesperia:child:(.+)$/s.exec(comment.data);
      const closing = /^\/hesperia:child:(.+)$/s.exec(comment.data);

      if (opening) {
        if (starts.has(opening[1]!))
          return routeFault("A progressive wire region repeats a child range marker");

        starts.set(opening[1]!, comment);
      } else if (closing) {
        const start = starts.get(closing[1]!);

        if (!start || start.parentNode !== comment.parentNode || ranges.has(closing[1]!))
          return routeFault("A progressive wire region has an invalid child range pair");

        ranges.add(closing[1]!);
      }
    }

    for (let index = node.childNodes.length - 1; index >= 0; index--)
      pending.push(node.childNodes.item(index)!);
  }

  if (starts.size !== ranges.size)
    return routeFault("A progressive wire region has an incomplete child range pair");

  return ranges;
}

interface ProgressiveWireAuthorityChanges {
  readonly ownerParents: ReadonlyMap<string, string | null>;
  readonly asyncBoundaries: ReadonlyMap<string, AsyncBoundaryHostRecordV1>;
  readonly errorBoundaries: ReadonlyMap<string, ProgressiveErrorBoundarySelectionV1>;
}

function progressiveWireNodeKey(
  responseIdentity: string,
  ownerId: string,
  occurrence: string,
): string {
  return encodeURIComponent(JSON.stringify([responseIdentity, ownerId, occurrence])).replace(
    /[!'()*-]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function prepareProgressiveWireAuthorityChanges(input: {
  readonly wire: ProgressiveWireMetadata;
  readonly envelope: unknown;
  readonly frame: ProgressiveBoundaryTerminalFrameV1;
  readonly rootOwnerId: string;
  readonly ownerParents: ReadonlyMap<string, string | null>;
  readonly asyncBoundaries: ReadonlyMap<string, AsyncBoundaryHostRecordV1>;
  readonly errorBoundaries: ReadonlyMap<string, ProgressiveErrorBoundarySelectionV1>;
}): ProgressiveWireAuthorityChanges {
  const ownerParents = new Map(input.ownerParents);
  const asyncBoundaries = new Map(input.asyncBoundaries);
  const errorBoundaries = new Map(input.errorBoundaries);
  const rememberOwner = (identity: string, parent: string | null): void => {
    if (
      !identity ||
      identity === parent ||
      (ownerParents.has(identity) && ownerParents.get(identity) !== parent)
    )
      return routeFault("A progressive wire Owner identity conflicts with its captured parent");

    ownerParents.set(identity, parent);
    const visited = new Set<string>();
    let current: string | null = identity;

    while (current !== null) {
      if (visited.has(current))
        return routeFault("A progressive wire Owner ancestry contains a cycle");

      visited.add(current);

      if (!ownerParents.has(current))
        return routeFault("A progressive wire Owner ancestry has an unknown parent");

      current = ownerParents.get(current)!;
    }
  };
  const isWithin = (identity: string, ancestor: string): boolean => {
    const visited = new Set<string>();
    let current: string | null = identity;

    while (current !== null) {
      if (current === ancestor) return true;

      if (visited.has(current) || !ownerParents.has(current))
        return routeFault("A progressive wire Owner ancestry is incomplete or cyclic");

      visited.add(current);
      current = ownerParents.get(current)!;
    }

    return false;
  };

  for (const record of readProgressiveComponentOwners(input.wire, input.envelope)) {
    const ancestry = [...record.ancestry, record.owner];

    if (
      ancestry[0] !== input.rootOwnerId ||
      new Set(ancestry).size !== ancestry.length ||
      record.parent !== (ancestry.length > 1 ? ancestry[ancestry.length - 2] : null)
    )
      return routeFault("A progressive component record has another response Owner ancestry");

    for (let index = 0; index < ancestry.length; index++)
      rememberOwner(ancestry[index]!, index === 0 ? null : ancestry[index - 1]!);
  }

  const errorView = input.frame.outcome === "failed" ? input.frame.errorView : undefined;
  const target = asyncBoundaries.get(boundaryIdentity(input.frame.boundary));

  if (
    !target ||
    target.selected !== "loading" ||
    boundaryIdentity(target.boundary) !== boundaryIdentity(input.frame.boundary)
  )
    return routeFault("A progressive terminal has no exact captured wire-only pending descriptor");

  const outputOwnerId = errorView ? errorView.viewOwnerId : target.contentOwnerId;

  if (errorView) {
    const selected = errorBoundaries.get(boundaryIdentity(errorView.boundary));

    if (
      !selected ||
      selected.kind !== "content" ||
      boundaryIdentity(selected.boundary) !== boundaryIdentity(errorView.boundary) ||
      errorView.viewOwnerId !== `${errorView.boundary.ownerId}/error`
    )
      return routeFault("A progressive error output has no exact previously selected wire range");

    const parentOwnerId = errorView.boundary.ownerId.slice(
      0,
      -(errorView.boundary.slot.length + 1),
    );

    if (
      !parentOwnerId ||
      errorView.boundary.ownerId !== `${parentOwnerId}/${errorView.boundary.slot}` ||
      errorView.boundary.key !==
        progressiveWireNodeKey(
          input.frame.responseIdentity,
          errorView.boundary.ownerId,
          errorView.boundary.slot,
        ) ||
      !ownerParents.has(parentOwnerId)
    )
      return routeFault(
        "A progressive error-view descriptor has another actual parent or generated key",
      );

    rememberOwner(errorView.boundary.ownerId, parentOwnerId);
    rememberOwner(errorView.viewOwnerId, errorView.boundary.ownerId);
  }

  if (!ownerParents.has(outputOwnerId))
    return routeFault("A progressive output has no retained wire Owner authority");

  for (const record of errorView?.asyncBoundaries ?? input.frame.asyncBoundaries ?? []) {
    const identity = boundaryIdentity(record.boundary);

    if (asyncBoundaries.has(identity))
      return routeFault("A progressive wire frame repeats an async Owner identity");

    if (
      record.boundary.ownerId !== `${record.parentOwnerId}/${record.boundary.slot}` ||
      record.boundary.key !==
        progressiveWireNodeKey(
          input.frame.responseIdentity,
          record.boundary.ownerId,
          record.boundary.slot,
        ) ||
      record.loadingOwnerId !== `${record.boundary.ownerId}/loading` ||
      record.contentOwnerId !== `${record.boundary.ownerId}/content` ||
      !ownerParents.has(record.parentOwnerId) ||
      !isWithin(record.parentOwnerId, outputOwnerId)
    )
      return routeFault(
        "A progressive async host has another captured parent, role, or generated key",
      );

    rememberOwner(record.boundary.ownerId, record.parentOwnerId);
    rememberOwner(record.loadingOwnerId, record.boundary.ownerId);
    rememberOwner(record.contentOwnerId, record.boundary.ownerId);
    asyncBoundaries.set(identity, record);
  }

  for (const selection of errorView?.errorBoundaries ?? input.frame.errorBoundaries ?? []) {
    const identity = boundaryIdentity(selection.boundary);

    if (errorBoundaries.has(identity))
      return routeFault("A progressive wire frame repeats an error-range identity");

    const parentOwnerId = selection.boundary.ownerId.slice(
      0,
      -(selection.boundary.slot.length + 1),
    );
    const selectedOwnerId =
      selection.kind === "content" ? selection.contentOwnerId : selection.viewOwnerId;
    const suffix = selection.kind === "content" ? "/content" : "/error";

    if (
      !parentOwnerId ||
      selection.boundary.ownerId !== `${parentOwnerId}/${selection.boundary.slot}` ||
      selection.boundary.key !==
        progressiveWireNodeKey(
          input.frame.responseIdentity,
          selection.boundary.ownerId,
          selection.boundary.slot,
        ) ||
      selectedOwnerId !== `${selection.boundary.ownerId}${suffix}` ||
      !ownerParents.has(parentOwnerId) ||
      !isWithin(parentOwnerId, outputOwnerId)
    )
      return routeFault(
        "A progressive error range has another captured parent, selection, or generated key",
      );

    rememberOwner(selection.boundary.ownerId, parentOwnerId);
    rememberOwner(selectedOwnerId, selection.boundary.ownerId);
    errorBoundaries.set(identity, selection);
  }

  if (errorView)
    errorBoundaries.set(boundaryIdentity(errorView.boundary), {
      boundary: errorView.boundary,
      kind: "error",
      viewOwnerId: errorView.viewOwnerId,
    });

  for (const descriptor of errorView?.declaredBoundaries ?? input.frame.declaredBoundaries) {
    const record = [...asyncBoundaries.values()].find(
      (entry) => boundaryIdentity(entry.boundary) === boundaryIdentity(descriptor),
    );

    if (!record || record.selected !== "loading")
      return routeFault("A progressive wire child descriptor has no exact selected-loading host");
  }

  return { ownerParents, asyncBoundaries, errorBoundaries };
}

function createPreparedProgressiveRouteResume(input: {
  readonly target: Element;
  readonly frame: ProgressiveShellFrameV2;
  readonly authority: Omit<RouteResumeDecodeAuthority, "owners"> & {
    readonly descriptors: readonly (ComponentResumeDescriptor | Function)[];
    readonly onOwners: (owners: ReadonlyMap<string, Owner>) => void;
    readonly existingOwners?: readonly Owner[];
    readonly validateBoundary?: (
      boundary: ProgressiveBoundaryIdentityV1,
      root: RouteResumeGraphRootV1,
    ) => void;
  };
  readonly root: RouteResumeGraphRootV1;
  readonly claim: PreparedResumeTree;
  readonly mappings: RouteMappedInputsRestoreContext;
  readonly graphArena: ProgressiveResumeGraphArenaV1;
  readonly graphMaterializer: ProgressiveResumeGraphMaterializerV1;
  readonly wireOnlyBoundaries: Set<string>;
  readonly owners: Map<string, Owner>;
  readonly instances: Map<string, ComponentInstance>;
  readonly outlets: Map<string, ClaimedRouteRange>;
  readonly outletOutputs: Map<string, Rendered>;
  readonly attached: Set<string>;
  readonly boundaryRanges: Map<
    string,
    {
      readonly descriptor: ProgressiveBoundaryIdentityV1;
      readonly owner: Owner;
      readonly range: ClaimedRouteRange;
    }
  >;
  readonly boundaryHosts: Map<
    string,
    {
      readonly descriptor: ProgressiveBoundaryIdentityV1;
      readonly loadingOwner: Owner;
      readonly contentOwner: Owner;
      readonly control: AsyncBoundaryControl;
    }
  >;
  readonly asyncBoundaries: Map<
    string,
    {
      readonly record: AsyncBoundaryHostRecordV1;
      readonly boundaryOwner: Owner;
      readonly loadingOwner: Owner;
      readonly contentOwner: Owner;
      readonly range: ClaimedRouteRange;
      readonly control: AsyncBoundaryControl;
    }
  >;
  readonly errorBoundaryRanges: Map<
    string,
    {
      readonly selection: ProgressiveErrorBoundarySelectionV1;
      readonly owner: Owner;
      readonly range: ClaimedRouteRange;
      readonly control: ErrorBoundaryControl;
    }
  >;
  readonly initialAllocations: readonly ProgressiveRouteMappedInputsAllocationV1[];
  readonly allocated: Set<string>;
  readonly hydrated: Set<string>;
  readonly validateBoundary?: (
    boundary: ProgressiveBoundaryIdentityV1,
    root: RouteResumeGraphRootV1,
  ) => void;
}): PreparedProgressiveRouteResume {
  const stagedBoundaries = new Map<
    string,
    {
      readonly descriptor: ProgressiveBoundaryIdentityV1;
      readonly owner: Owner;
      readonly range: ClaimedRouteRange;
    }
  >();
  const stagedBoundaryHosts = new Map<
    string,
    {
      readonly descriptor: ProgressiveBoundaryIdentityV1;
      readonly loadingOwner: Owner;
      readonly contentOwner: Owner;
      readonly control?: AsyncBoundaryControl;
    }
  >();
  const stagedAsyncBoundaries = new Map<
    string,
    {
      readonly record: AsyncBoundaryHostRecordV1;
      readonly boundaryOwner: Owner;
      readonly loadingOwner: Owner;
      readonly contentOwner: Owner;
      readonly range: ClaimedRouteRange;
      readonly control?: AsyncBoundaryControl;
    }
  >();
  const stagedErrorBoundaries = new Map<
    string,
    {
      readonly selection: ProgressiveErrorBoundarySelectionV1;
      readonly owner: Owner;
      readonly range: ClaimedRouteRange;
      readonly control?: ErrorBoundaryControl;
    }
  >();
  const stagedOutlets = new Map<
    string,
    { readonly range: ClaimedRouteRange; readonly output: Rendered }
  >();
  let resolving = new Set<string>();
  let attached = input.attached;
  let initialLoadingSelections = new Map<string, SelectedAsyncView>();
  let wireOwnerParents: ReadonlyMap<string, string | null> = new Map<string, string | null>(
    [...input.owners].map(([identity, owner]) => [identity, owner.parent?.identity ?? null]),
  );
  let wireBoundaryRecords: ReadonlyMap<string, AsyncBoundaryHostRecordV1> = new Map<
    string,
    AsyncBoundaryHostRecordV1
  >([...input.asyncBoundaries].map(([identity, entry]) => [identity, entry.record]));
  let wireErrorSelections: ReadonlyMap<string, ProgressiveErrorBoundarySelectionV1> = new Map<
    string,
    ProgressiveErrorBoundarySelectionV1
  >([...input.errorBoundaryRanges].map(([identity, entry]) => [identity, entry.selection]));
  const boundaryOwnerById = (ownerId: string): Owner | undefined => {
    for (const boundary of input.boundaryRanges.values())
      if (boundary.owner.identity === ownerId) return boundary.owner;

    for (const boundary of stagedBoundaries.values())
      if (boundary.owner.identity === ownerId) return boundary.owner;

    return undefined;
  };
  const _recipeAuthority: RouteResumeDecodeAuthority = {
    responseIdentity: input.root.responseIdentity,
    buildIdentity: input.root.buildIdentity,
    renderIdentity: input.root.renderIdentity,
    request: input.root.request,
    root: input.claim.root,
    owners: input.owners,
    definitions: input.authority.definitions,
    query: input.authority.query,
    validateComposition: input.authority.validateComposition,
  };
  const boundaryFor = (identity: string) =>
    input.boundaryRanges.get(identity) ?? stagedBoundaries.get(identity);
  const captureInitialLoadingSelection = (
    identity: string,
    host: {
      readonly descriptor: ProgressiveBoundaryIdentityV1;
      readonly loadingOwner: Owner;
      readonly contentOwner: Owner;
      readonly control?: AsyncBoundaryControl;
    },
    range: ClaimedRouteRange,
  ): void => {
    if (initialLoadingSelections.has(identity))
      return routeFault("A progressive loading generation was captured more than once");

    const selected = host.control?.captureView();

    if (
      !selected ||
      selected.kind !== "loading" ||
      !selected.isCurrent() ||
      selected.boundaryOwner.identity !== host.descriptor.ownerId ||
      selected.viewOwner !== host.loadingOwner ||
      selected.contentOwner !== host.contentOwner ||
      selected.range.start !== range.start ||
      selected.range.end !== range.end
    )
      return routeFault("A progressive loading host has no exact committed selected generation");

    initialLoadingSelections.set(identity, selected);
  };
  const hostForOwner = (ownerId: string) => {
    for (const host of input.boundaryHosts.values())
      if (host.descriptor.ownerId === ownerId) return host;

    for (const host of stagedBoundaryHosts.values())
      if (host.descriptor.ownerId === ownerId) return host;

    return undefined;
  };
  const errorRangeFor = (identity: string) =>
    input.errorBoundaryRanges.get(identity) ?? stagedErrorBoundaries.get(identity);
  const stageVisibleOutlets = (
    hosts: readonly ProgressiveBoundaryHostV1[],
    state = input,
  ): void => {
    createProgressiveRouteOwners(state.claim.root, state.owners, state.root, hosts);
    createProgressiveRouteInstanceOwners(state.claim.root, state.owners, state.root, hosts);
    const outletById = new Map(state.root.outlets.map((outlet) => [outlet.id, outlet]));

    for (const outlet of state.root.outlets) {
      if (state.outlets.has(outlet.id) || stagedOutlets.has(outlet.id)) continue;
      const owner = state.owners.get(outlet.ownerId);

      if (!owner) {
        if (outletWithinProgressiveBoundary(state.root, outlet.id, hosts)) continue;
        return routeFault("A newly visible route outlet has no actual Owner");
      }

      if (outlet.key !== resumeNodeKey(owner, outlet.occurrence))
        return routeFault("A newly visible route outlet key differs from its actual Owner");

      if (outlet.parentOutletId) {
        const parentRecord = outletById.get(outlet.parentOutletId);

        if (!parentRecord)
          return routeFault("A newly visible route outlet has no recorded parent outlet");

        const parentOwner = state.owners.get(parentRecord.ownerId);

        if (parentOwner && !isOwnerWithin(owner, parentOwner))
          return routeFault("A newly visible route outlet has another actual parent Owner");

        if (!parentOwner && !outletWithinProgressiveBoundary(state.root, outlet.id, hosts))
          return routeFault("A newly visible route outlet has no actual parent Owner");
      }

      if (!state.claim.hasRange(owner, outlet.key)) {
        if (outletWithinProgressiveBoundary(state.root, outlet.id, hosts)) continue;
        return routeFault("A delivered route continuation omitted its exact child outlet range");
      }

      const range = state.claim.range(owner, outlet.key);

      stagedOutlets.set(outlet.id, {
        range,
        output: claimedRangeOutput(range.start, range.end, range.segments),
      });
    }
  };
  const isDescendant = (
    parent: ProgressiveBoundaryIdentityV1,
    child: ProgressiveBoundaryIdentityV1,
  ): boolean => {
    const parentEntry = boundaryFor(boundaryIdentity(parent));
    const childEntry = boundaryFor(boundaryIdentity(child));

    if (
      !parentEntry ||
      !childEntry ||
      parentEntry.descriptor.ownerId !== parent.ownerId ||
      childEntry.descriptor.ownerId !== child.ownerId
    )
      return false;

    for (let current: Owner | null = childEntry.owner; current; current = current.parent)
      if (current === parentEntry.owner) return current !== childEntry.owner;

    return false;
  };

  return {
    get boundaries() {
      return input.boundaryRanges;
    },
    get boundaryHosts() {
      return input.boundaryHosts;
    },
    get asyncBoundaries() {
      return input.asyncBoundaries;
    },
    get errorBoundaries() {
      return input.errorBoundaryRanges;
    },
    initialAllocationFor(mappingId) {
      return input.initialAllocations.find((allocation) => allocation.id === mappingId);
    },
    captureInitialSelections() {
      for (const [identity, host] of input.boundaryHosts) {
        if (initialLoadingSelections.has(identity)) continue;
        const range = input.boundaryRanges.get(identity)?.range;

        if (!range)
          return routeFault(
            "A progressive shell loading host has no exact committed selected generation",
          );

        captureInitialLoadingSelection(identity, host, range);
      }
    },
    isDescendant,
    isErrorViewDescendant(viewOwnerId, child) {
      const childEntry = boundaryFor(boundaryIdentity(child));
      const viewOwner = input.owners.get(viewOwnerId);

      if (!childEntry || !viewOwner) return false;
      return childEntry.owner !== viewOwner && isOwnerWithin(childEntry.owner, viewOwner);
    },
    allowsClientDeferred() {
      return false;
    },
    graphObjectCount() {
      return input.graphArena.objectCount;
    },
    async prepareBoundaryWithSourceGate(frame, region) {
      const publishedInput = input;
      let candidateInput = input;
      const key = boundaryIdentity(frame.boundary);
      const target = candidateInput.boundaryRanges.get(key);
      const targetHost = candidateInput.boundaryHosts.get(key);

      if (resolving.has(key)) return routeFault("A progressive terminal is already being prepared");
      const rawDelta = frame.errorView?.graphDelta ?? frame.graphDelta;
      let wireChanges: ProgressiveWireAuthorityChanges | undefined;
      let wireTarget: AsyncBoundaryHostRecordV1 | undefined;
      const preparedRaw = rawDelta ? candidateInput.graphArena.prepare(rawDelta) : undefined;
      let rawCommitted = false;
      let rawDiscarded = false;
      const discardRaw = (): void => {
        if (preparedRaw && !rawCommitted && !rawDiscarded) {
          preparedRaw.discard();
          rawDiscarded = true;
        }
      };
      let discardPending: (reason: unknown) => void | Promise<void> = () => discardRaw();

      try {
        try {
          const candidateWire = preparedRaw
            ? progressiveWireMetadataFrom(
                (index) => preparedRaw.readDefinition(index),
                preparedRaw.objectEnd,
              )
            : undefined;

          assertProgressiveTerminalWireEnvelope(
            frame,
            candidateWire,
            preparedRaw?.objectEnd ?? candidateInput.graphArena.objectCount,
            region,
          );
          wireTarget = wireBoundaryRecords.get(key);

          if (
            !wireTarget ||
            boundaryIdentity(wireTarget.boundary) !== key ||
            wireTarget.selected !== "loading"
          )
            return routeFault("A progressive terminal has no exact captured pending wire host");

          if (frame.outcome !== "cancelled" && !(frame.outcome === "failed" && !frame.errorView)) {
            const wire =
              candidateWire ??
              routeFault("A progressive rendered terminal has no raw graph candidate");

            wireChanges = prepareProgressiveWireAuthorityChanges({
              wire,
              envelope: wire.field((frame.errorView?.graphDelta ?? frame.graphDelta)!.root, "root"),
              frame,
              rootOwnerId: candidateInput.root.application.ownerId,
              ownerParents: wireOwnerParents,
              asyncBoundaries: wireBoundaryRecords,
              errorBoundaries: wireErrorSelections,
            });
          }
        } catch (error) {
          if (preparedRaw && !rawCommitted) {
            try {
              discardRaw();
            } catch (discardFailure) {
              throw new AggregateError(
                [error, discardFailure],
                "Progressive raw graph validation and discard failed",
                {
                  cause: error,
                },
              );
            }
          }

          throw error;
        }

        if (!wireTarget)
          return routeFault("A progressive terminal has no exact captured pending wire host");

        const previouslyRevoked = candidateInput.wireOnlyBoundaries.has(key);
        const initialSelection = initialLoadingSelections.get(key);
        const revoked =
          previouslyRevoked || Boolean(initialSelection && !initialSelection.isCurrent());

        if (target && !initialSelection)
          return routeFault(
            "A retained progressive host has no exact original selected generation",
          );

        const selected = revoked ? undefined : targetHost?.control.captureView();
        const exactTarget = Boolean(
          target &&
          targetHost &&
          target.owner.identity === frame.boundary.ownerId &&
          targetHost.descriptor.ownerId === target.owner.identity &&
          wireTarget.loadingOwnerId === targetHost.loadingOwner.identity &&
          wireTarget.contentOwnerId === targetHost.contentOwner.identity &&
          (!initialSelection ||
            (initialSelection.boundaryOwner === target.owner &&
              initialSelection.viewOwner === targetHost.loadingOwner &&
              initialSelection.contentOwner === targetHost.contentOwner &&
              initialSelection.range.start === target.range.start &&
              initialSelection.range.end === target.range.end)),
        );

        if (target && !exactTarget)
          return routeFault(
            "A progressive pending wire host differs from its retained actual range or Owners",
          );

        if (target && !previouslyRevoked && !initialSelection)
          return routeFault(
            "A progressive pending wire host has no captured original selected generation",
          );

        const live =
          !revoked &&
          Boolean(
            exactTarget &&
            initialSelection &&
            selected === initialSelection &&
            selected.kind === "loading" &&
            selected.isCurrent() &&
            selected.boundaryOwner === target!.owner &&
            selected.viewOwner === targetHost!.loadingOwner &&
            selected.contentOwner === targetHost!.contentOwner &&
            selected.range.start === target!.range.start &&
            selected.range.end === target!.range.end,
          );

        if (!live) {
          if (!previouslyRevoked && !revoked)
            return routeFault(
              "A progressive terminal has no captured revoked generation for wire-only settlement",
            );

          if (!target && !previouslyRevoked)
            return routeFault(
              "A progressive terminal has no unique live or previously revoked wire boundary",
            );

          const declarations =
            frame.outcome === "fulfilled"
              ? frame.declaredBoundaries
              : (frame.errorView?.declaredBoundaries ?? []);
          const mappingCandidate = publishedInput.mappings.prepareCandidate(publishedInput.owners);
          const nextWireOnly = new Set(publishedInput.wireOnlyBoundaries);
          const nextOwners = wireChanges?.ownerParents ?? wireOwnerParents;
          const nextBoundaries = wireChanges?.asyncBoundaries ?? wireBoundaryRecords;
          const nextErrors = wireChanges?.errorBoundaries ?? wireErrorSelections;

          nextWireOnly.add(key);

          for (const descriptor of declarations) nextWireOnly.add(boundaryIdentity(descriptor));

          let settled = false;
          const rawPublish = preparedRaw ? preparedRaw.publish : () => {};
          const preparePublication = (): void => {
            if (settled) return routeFault("A revoked-wire terminal was already resolved");

            if (target && initialSelection && revoked) {
              const contentOwner = initialSelection.contentOwner;

              if (!contentOwner)
                return routeFault("A revoked async selection has no exact original content Owner");

              mappingCandidate.view.obsoleteRevokedPendingTransfers(
                initialSelection.boundaryOwner,
                contentOwner,
              );
            }
          };
          const recheck = (): void => {
            if (settled || input !== publishedInput)
              return routeFault("A revoked-wire candidate lost its published prefix");

            preparedRaw?.recheck();
            mappingCandidate.recheck();
          };
          const publish = (): void => {
            rawPublish();
            mappingCandidate.publish();
            input = candidateInput;
            wireOwnerParents = nextOwners;
            wireBoundaryRecords = nextBoundaries;
            wireErrorSelections = nextErrors;
            settled = true;
            rawCommitted = true;
          };

          candidateInput = { ...publishedInput, wireOnlyBoundaries: nextWireOnly };
          discardPending = () => {
            mappingCandidate.discard();
            discardRaw();
          };

          return {
            admission: "wire-only",
            boundaries: [],
            asyncBoundaries: [],
            boundaryHosts: [],
            errorBoundaries: [],
            frame,
            owners: candidateInput.owners,
            newOwners: [],
            newInstances: new Map(),
            mappings: mappingCandidate.view,
            decodeRequiredTransfer() {
              return routeFault("Wire-only settlement has no live native decode authority");
            },
            mappedStateWrites: mappingCandidate.mappedStateWrites,
            preparePublication,
            recheck,
            publish,
            activate() {},
            commit() {},
            rollback() {
              if (settled) return;
              settled = true;
              mappingCandidate.discard();
              if (preparedRaw) discardRaw();
            },
          };
        }

        if (!target || !targetHost || !selected)
          return routeFault("A progressive terminal lost its exact live route authority");

        resolving.add(key);
        const expectedSelected = selected;
        const assertSelectedCurrent = (): void => {
          const current = targetHost.control.captureView();

          if (
            current !== expectedSelected ||
            !current ||
            current.kind !== "loading" ||
            !current.isCurrent() ||
            current.boundaryOwner !== target.owner ||
            current.viewOwner !== targetHost.loadingOwner ||
            current.contentOwner !== targetHost.contentOwner ||
            current.range.start !== target.range.start ||
            current.range.end !== target.range.end
          )
            throw new RenderFault(
              "route-update-stale",
              "A progressive graph dependency lost its original selected generation",
            );
        };
        const claimCandidate = publishedInput.claim.prepareProgressiveCandidate();
        const observationCohort = claimCandidate.tree.observationCohort;
        const mappingCandidate = publishedInput.mappings.prepareCandidate(
          claimCandidate.tree.owners,
        );

        candidateInput = {
          ...publishedInput,
          claim: claimCandidate.tree,
          mappings: mappingCandidate.view,
          owners: claimCandidate.tree.owners as Map<string, Owner>,
          instances: new Map(publishedInput.instances),
          outlets: new Map(publishedInput.outlets),
          outletOutputs: new Map(publishedInput.outletOutputs),
          attached: new Set(publishedInput.attached),
          boundaryRanges: new Map(publishedInput.boundaryRanges),
          boundaryHosts: new Map(publishedInput.boundaryHosts),
          asyncBoundaries: new Map(publishedInput.asyncBoundaries),
          errorBoundaryRanges: new Map(publishedInput.errorBoundaryRanges),
          allocated: new Set(publishedInput.allocated),
          hydrated: new Set(publishedInput.hydrated),
          wireOnlyBoundaries: new Set(publishedInput.wireOnlyBoundaries),
        };
        const currentMaterializer = createProgressiveRouteGraphMaterializer({
          responseIdentity: candidateInput.root.responseIdentity,
          authority: { ...candidateInput.authority, owners: candidateInput.owners },
          mappings: mappingCandidate.view,
          owners: candidateInput.owners,
          claimRoot: candidateInput.claim.root,
          rendered: candidateInput.claim.references,
          requiredTransfer: preparedRaw?.requiredTransfer,
          assertCurrent: assertSelectedCurrent,
          basis: publishedInput.graphMaterializer,
        });

        candidateInput = { ...candidateInput, graphMaterializer: currentMaterializer };
        const rawPublish = preparedRaw ? preparedRaw.publish : () => {};
        const rawRecheck = preparedRaw?.recheck;
        const nextResolving = new Set(resolving);

        nextResolving.delete(key);
        const nextWireParents = wireChanges?.ownerParents ?? wireOwnerParents;
        const nextWireBoundaries = wireChanges?.asyncBoundaries ?? wireBoundaryRecords;
        const nextWireErrors = wireChanges?.errorBoundaries ?? wireErrorSelections;
        let publicationInput = candidateInput;
        const publishLogical = (): void => {
          rawPublish();
          mappingCandidate.publish();
          claimCandidate.publish();
          input = publicationInput;
          attached = publicationInput.attached;
          wireOwnerParents = nextWireParents;
          wireBoundaryRecords = nextWireBoundaries;
          wireErrorSelections = nextWireErrors;
          resolving = nextResolving;
          rawCommitted = true;
        };
        const recheckLogical = (): void => {
          if (input !== publishedInput)
            return routeFault("A progressive route candidate lost its published prefix");

          assertSelectedCurrent();
          rawRecheck?.();
          mappingCandidate.recheck();
          claimCandidate.recheck();
          publicationInput = {
            ...candidateInput,
            claim: publishedInput.claim,
            mappings: publishedInput.mappings,
          };
        };
        const discardLogical = (reason: unknown): Promise<void> => {
          const failures: unknown[] = [];

          try {
            mappingCandidate.discard();
          } catch (error) {
            failures.push(error);
          }

          let sourceRetirement: void | Promise<void> = undefined;

          try {
            sourceRetirement = claimCandidate.discard(reason);
          } catch (error) {
            failures.push(error);
          }

          try {
            discardRaw();
          } catch (error) {
            failures.push(error);
          }

          const joined = sourceRetirement ?? Promise.resolve();

          return joined.then(
            () => {
              if (failures.length === 1) throw failures[0];

              if (failures.length > 1)
                throw new AggregateError(failures, "Progressive candidate rollback failed", {
                  cause: reason,
                });
            },
            (sourceFailure: unknown) => {
              const allFailures = [...failures, sourceFailure];

              if (allFailures.length === 1) throw allFailures[0];
              throw new AggregateError(allFailures, "Progressive candidate source cleanup failed", {
                cause: reason,
              });
            },
          );
        };

        discardPending = discardLogical;
        const errorView = frame.outcome === "failed" ? frame.errorView : undefined;

        if (frame.outcome === "client-deferred")
          return routeFault(
            "A progressive boundary cannot defer without an admitted client policy",
          );

        if (frame.outcome === "cancelled") {
          if (
            region ||
            frame.graphDelta ||
            frame.inputAllocations ||
            frame.asyncBoundaries ||
            frame.boundaryHosts ||
            frame.errorBoundaries
          )
            return routeFault("A cancelled boundary cannot carry output or input metadata");

          let settled = false;

          return {
            admission: "live",
            observationCohort,
            boundaries: [],
            asyncBoundaries: [],
            owner: target.owner,
            range: target.range,
            boundaryHost: targetHost,
            newBoundaryHosts: [],
            frame,
            cancelledBoundary: {
              control: targetHost.control,
              selectedOwner: targetHost.loadingOwner,
            },
            owners: candidateInput.owners,
            newOwners: [],
            newInstances: new Map(),
            markPublished() {},
            mappings: mappingCandidate.view,
            mappedStateWrites: mappingCandidate.mappedStateWrites,
            requiredTransfer: preparedRaw?.requiredTransfer,
            decodeRequiredTransfer(value) {
              return (preparedRaw ?? candidateInput.graphArena).materializeReachable(
                value as ResumeValue,
                currentMaterializer,
              );
            },
            preparePublication() {
              if (settled) return routeFault("A progressive boundary stage was already resolved");

              if (target.owner.state === "destroyed" || target.owner.state === "cleaning")
                mappingCandidate.view.retireRevokedBoundaryMappings(target.owner);
              else mappingCandidate.view.retireBoundaryMappings(target.owner);
            },
            recheck: recheckLogical,
            publish() {
              publishLogical();
              settled = true;
            },
            activate() {},
            commit() {},
            async rollback(reason) {
              if (settled) return;
              settled = true;
              resolving.delete(key);
              await discardLogical(reason);
            },
          };
        }

        if (frame.outcome === "failed" && !errorView) {
          const delta = frame.graphDelta;

          if (
            !delta ||
            region ||
            frame.inputAllocations ||
            frame.asyncBoundaries ||
            frame.boundaryHosts ||
            frame.errorBoundaries ||
            frame.declaredBoundaries.length
          )
            return routeFault(
              "A failed progressive boundary without an error view cannot carry rendered output",
            );

          if (
            delta.objectStart + delta.objects.length !==
            (preparedRaw?.objectEnd ?? candidateInput.graphArena.objectCount)
          )
            return routeFault(
              "A failed boundary graph delta has a noncontiguous object identity range",
            );

          const wire = preparedRaw
            ? progressiveWireMetadataFrom(
                (index) => preparedRaw.readDefinition(index),
                preparedRaw.objectEnd,
              )
            : progressiveArenaWireMetadata(candidateInput.graphArena);
          const envelope = wire.field(delta.root, "root");

          if (
            wire.keys(envelope).slice().sort().join("\u0000") !==
              ["boundary", "failure", "kind"].join("\u0000") ||
            wire.field(envelope, "kind") !== "progressive-boundary-failure"
          )
            return routeFault("A failed boundary graph has another captured envelope");

          const wireBoundary = wire.read(
            wire.field(envelope, "boundary"),
          ) as ProgressiveBoundaryIdentityV1;

          if (boundaryIdentity(wireBoundary) !== key)
            return routeFault("A failed boundary graph names another actual range");

          wire.field(envelope, "failure");
          const decoded = (preparedRaw ?? candidateInput.graphArena).materializeReachable(
            delta.root,
            currentMaterializer,
          ) as {
            readonly kind?: unknown;
            readonly boundary?: ProgressiveBoundaryIdentityV1;
            readonly failure?: unknown;
          };

          if (
            !Object.prototype.hasOwnProperty.call(decoded, "failure") ||
            decoded.kind !== "progressive-boundary-failure" ||
            !decoded.boundary ||
            boundaryIdentity(decoded.boundary) !== key
          )
            return routeFault("A failed boundary graph did not preserve its raw failure value");

          let settled = false;
          const liveBoundary: PreparedProgressiveRouteBoundaryLive = {
            admission: "live",
            observationCohort,
            boundaries: [],
            asyncBoundaries: [],
            owner: target.owner,
            range: target.range,
            boundaryHost: targetHost,
            newBoundaryHosts: [],
            frame,
            failedBoundary: {
              control: targetHost.control,
              selectedOwner: targetHost.loadingOwner,
              failure: decoded.failure,
            },
            owners: candidateInput.owners,
            newOwners: [],
            newInstances: new Map(),
            markPublished() {},
            mappings: mappingCandidate.view,
            mappedStateWrites: mappingCandidate.mappedStateWrites,
            requiredTransfer: preparedRaw?.requiredTransfer,
            decodeRequiredTransfer(value) {
              return (preparedRaw ?? candidateInput.graphArena).materializeReachable(
                value as ResumeValue,
                currentMaterializer,
              );
            },
            preparePublication() {
              if (settled) return routeFault("A progressive boundary stage was already resolved");

              if (target.owner.state === "destroyed" || target.owner.state === "cleaning")
                mappingCandidate.view.retireRevokedBoundaryMappings(target.owner);
              else mappingCandidate.view.retireBoundaryMappings(target.owner);
            },
            recheck: recheckLogical,
            publish() {
              publishLogical();
              settled = true;
            },
            activate() {
              candidateInput.claim.attachProgressive();
            },
            commit() {
              this.activate();
            },
            async rollback(reason) {
              if (settled) return;
              settled = true;
              resolving.delete(key);
              await discardLogical(reason);
            },
          };

          return liveBoundary;
        }

        const delta = errorView?.graphDelta ?? frame.graphDelta;
        const allocations = errorView?.inputAllocations ?? frame.inputAllocations;
        const declarations = errorView?.declaredBoundaries ?? frame.declaredBoundaries;
        const hosts = errorView?.boundaryHosts ?? frame.boundaryHosts ?? [];
        const selectedHosts = errorView?.asyncBoundaries ?? frame.asyncBoundaries ?? [];
        const errorSelections = errorView?.errorBoundaries ?? frame.errorBoundaries ?? [];
        const targetRange = errorView
          ? errorRangeFor(boundaryIdentity(errorView.boundary))
          : undefined;

        if (
          errorView &&
          (!targetRange ||
            targetRange.selection.kind !== "content" ||
            targetRange.owner.identity !== errorView.boundary.ownerId)
        )
          return routeFault("A selected error replacement has no claimed content range");

        if (!region || !delta || !allocations)
          return routeFault(
            "A rendered progressive terminal requires its graph, allocations and native region",
          );

        assertSelectedCurrent();
        candidateInput.claim.indexProgressiveRegion(region);

        if (delta.objectStart + delta.objects.length !== candidateInput.graphArena.objectCount)
          return routeFault("A terminal graph delta has a noncontiguous object identity range");

        const beforeOwners = new Set(candidateInput.claim.owners.keys());
        const allocationIds = new Set<string>();
        const candidateAllocations: RouteMappedInputsCandidateAllocationV1[] = [];
        const candidateAttachments: {
          readonly id: string;
          readonly handle: RouteMappedInputsAttachmentV1;
        }[] = [];
        const newInstances = new Map<string, ComponentInstance>();
        let settled = false;
        let published = false;
        let candidateCleanup: readonly unknown[] | undefined;
        const clearStaged = (): void => {
          for (const descriptor of declarations)
            stagedBoundaries.delete(boundaryIdentity(descriptor));

          for (const host of hosts) stagedBoundaryHosts.delete(boundaryIdentity(host.boundary));

          for (const selection of errorSelections)
            stagedErrorBoundaries.delete(boundaryIdentity(selection.boundary));

          stagedAsyncBoundaries.clear();
          stagedOutlets.clear();
        };
        const cleanupCandidate = (reason: unknown): readonly unknown[] => {
          if (candidateCleanup !== undefined) return candidateCleanup;

          if (published) {
            newInstances.clear();
            return (candidateCleanup = []);
          }

          const cleanupFaults: unknown[] = [];

          for (const attachment of candidateAttachments) {
            try {
              candidateInput.mappings.rollbackAttachment(attachment.handle);
            } catch (error) {
              cleanupFaults.push(error);
            } finally {
              attached.delete(attachment.id);
            }
          }

          for (const allocation of candidateAllocations) {
            try {
              candidateInput.mappings.retireCandidate(allocation);
            } catch (error) {
              cleanupFaults.push(error);
            }
          }

          const candidateOwners = [...candidateInput.claim.owners.values()].filter(
            (owner) => !beforeOwners.has(owner.identity),
          );
          const candidateOwnerSet = new Set(candidateOwners);
          const roots = candidateOwners.filter(
            (owner) => !owner.parent || !candidateOwnerSet.has(owner.parent),
          );

          for (const owner of roots) {
            if (owner.state === "building") {
              try {
                cleanupFaults.push(...owner.disposeWithErrors(reason));
              } catch (error) {
                cleanupFaults.push(error);
              }
            } else if (owner.state === "mounted")
              cleanupFaults.push(
                new RenderFault(
                  "resume-route",
                  "An unpublished progressive candidate contains an already committed Owner",
                ),
              );
          }

          for (const owner of candidateOwners) {
            if (owner.state !== "destroyed" && owner.state !== "cleaning") continue;

            try {
              candidateInput.mappings.retireRevokedBoundaryMappings(owner);
            } catch (error) {
              cleanupFaults.push(error);
            }
          }

          for (const id of allocationIds) {
            candidateInput.hydrated.delete(id);
            attached.delete(id);
          }

          newInstances.clear();
          return (candidateCleanup = cleanupFaults);
        };

        try {
          const wire = preparedRaw
            ? progressiveWireMetadataFrom(
                (index) => preparedRaw.readDefinition(index),
                preparedRaw.objectEnd,
              )
            : progressiveArenaWireMetadata(candidateInput.graphArena);
          const envelope = wire.field(delta.root, "root");
          const kind = wire.field(envelope, "kind");

          if (kind !== (errorView ? "progressive-error-view" : "progressive-boundary-output"))
            return routeFault("A progressive terminal graph has another captured envelope");

          const wireBoundary = wire.read(
            wire.field(envelope, "boundary"),
          ) as ProgressiveBoundaryIdentityV1;

          if (
            boundaryIdentity(wireBoundary) !==
            boundaryIdentity(errorView?.boundary ?? frame.boundary)
          )
            return routeFault("A progressive terminal graph names another native range");

          if (
            errorView &&
            wire.string(wire.field(envelope, "viewOwnerId")) !== errorView.viewOwnerId
          )
            return routeFault("A progressive error graph names another selected fallback Owner");

          const rawComponents = readProgressiveComponentOwners(wire, envelope);
          const newOwners = candidateInput.claim.createProgressiveOwners(rawComponents);
          const sourceNative = readProgressiveNativeLayoutMetadata(wire, envelope);

          candidateInput.claim.stageNativeOwners(sourceNative.owners);
          candidateInput.claim.stageNativeLayouts(sourceNative.ranges);

          if (errorView)
            ensureOwner(
              candidateInput.claim.root,
              candidateInput.owners,
              errorView.viewOwnerId,
              targetRange!.owner,
            );

          for (const record of selectedHosts) {
            const identity = boundaryIdentity(record.boundary);

            if (candidateInput.asyncBoundaries.has(identity) || stagedAsyncBoundaries.has(identity))
              return routeFault("A progressive output repeated an admitted async host");

            const parentOwner = candidateInput.owners.get(record.parentOwnerId);

            if (
              !parentOwner ||
              record.boundary.ownerId !== `${parentOwner.identity}/${record.boundary.slot}`
            )
              return routeFault("A delivered async host has another actual parent Owner");

            const boundaryOwner = ensureOwner(
              candidateInput.claim.root,
              candidateInput.owners,
              record.boundary.ownerId,
              parentOwner,
            );

            if (record.boundary.key !== resumeNodeKey(boundaryOwner, record.boundary.slot))
              return routeFault("A delivered async host has another generated native range");

            const range = candidateInput.claim.range(boundaryOwner, record.boundary.key);
            const loadingOwner = ensureOwner(
              candidateInput.claim.root,
              candidateInput.owners,
              record.loadingOwnerId,
              boundaryOwner,
            );
            const contentOwner = ensureOwner(
              candidateInput.claim.root,
              candidateInput.owners,
              record.contentOwnerId,
              boundaryOwner,
            );

            if (loadingOwner === contentOwner)
              return routeFault(
                "A progressive async range must have distinct loading and content Owners",
              );

            const asyncClaim: AsyncBoundaryClaimV1 = {
              descriptor: record.boundary,
              parentOwner,
              boundaryOwner,
              loadingOwner,
              contentOwner,
              range,
              selected: record.selected,
            };

            candidateInput.claim.registerProgressiveAsyncBoundary(asyncClaim);
            stagedAsyncBoundaries.set(identity, {
              record,
              boundaryOwner,
              loadingOwner,
              contentOwner,
              range,
            });

            if (declarations.some((entry) => boundaryIdentity(entry) === identity))
              stagedBoundaries.set(identity, {
                descriptor: record.boundary,
                owner: boundaryOwner,
                range,
              });

            if (record.boundary.slot === "async:filesystem-loading") {
              const routeNode = candidateInput.root.routeNodes.find(
                (route) => route.contentOwnerId === record.contentOwnerId,
              );

              if (routeNode) {
                const allocation = allocations.find(
                  (candidate) => candidate.ownerId === record.contentOwnerId,
                );

                if (!allocation)
                  return routeFault(
                    "A newly visible filesystem async host has no exact input mapping allocation",
                  );

                const restoredClaim = candidateInput.claim.takeAsyncBoundary(
                  parentOwner,
                  record.boundary.slot,
                );

                if (
                  restoredClaim.descriptor.ownerId !== record.boundary.ownerId ||
                  restoredClaim.descriptor.key !== record.boundary.key ||
                  restoredClaim.contentOwner.identity !== record.contentOwnerId ||
                  restoredClaim.loadingOwner.identity !== record.loadingOwnerId ||
                  restoredClaim.selected !== record.selected ||
                  restoredClaim.range.start !== range.start ||
                  restoredClaim.range.end !== range.end ||
                  !candidateInput.authority.restoreFilesystemBoundary?.(
                    restoredClaim,
                    routeNode,
                    candidateInput.instances,
                    candidateInput.mappings,
                    allocation.id,
                  )
                )
                  return routeFault(
                    "A newly visible filesystem async host has no exact RouteHost restoration authority",
                  );
              }
            }
          }

          for (const descriptor of declarations) {
            const entry = stagedBoundaries.get(boundaryIdentity(descriptor));

            if (
              !entry ||
              stagedAsyncBoundaries.get(boundaryIdentity(descriptor))?.record.selected !== "loading"
            )
              return routeFault(
                "A new pending boundary has no selected loading host in its delivered output",
              );
          }

          for (const host of hosts) {
            const identity = boundaryIdentity(host.boundary);
            const entry = stagedAsyncBoundaries.get(identity);

            if (
              !entry ||
              entry.record.selected !== "loading" ||
              entry.loadingOwner.identity !== host.loadingOwnerId ||
              entry.contentOwner.identity !== host.contentOwnerId
            )
              return routeFault(
                "A new pending host differs from its selected loading Owner record",
              );

            stagedBoundaryHosts.set(identity, {
              descriptor: host.boundary,
              loadingOwner: entry.loadingOwner,
              contentOwner: entry.contentOwner,
            });
          }

          for (const selection of errorSelections) {
            const identity = boundaryIdentity(selection.boundary);

            if (errorRangeFor(identity))
              return routeFault("A terminal repeats an admitted error-boundary range");

            const owner = ensureProgressiveBoundaryOwner(
              candidateInput.claim.root,
              candidateInput.owners,
              selection.boundary,
            );

            if (selection.boundary.key !== resumeNodeKey(owner, selection.boundary.slot))
              return routeFault("A newly reachable error range has another generated key");

            const range = candidateInput.claim.range(owner, selection.boundary.key);
            const selectedOwnerId =
              selection.kind === "content" ? selection.contentOwnerId : selection.viewOwnerId;

            ensureOwner(candidateInput.claim.root, candidateInput.owners, selectedOwnerId, owner);
            stagedErrorBoundaries.set(identity, { selection, owner, range });
          }

          stageVisibleOutlets(
            [...candidateInput.boundaryHosts.values(), ...stagedBoundaryHosts.values()].map(
              (host) => ({
                boundary: host.descriptor,
                loadingOwnerId: host.loadingOwner.identity,
                contentOwnerId: host.contentOwner.identity,
              }),
            ),
            candidateInput,
          );

          for (const allocation of allocations) {
            if (candidateInput.allocated.has(allocation.id) || allocationIds.has(allocation.id))
              return routeFault("A progressive terminal repeated an input mapping allocation");

            const owner = candidateInput.owners.get(allocation.ownerId);

            if (!owner)
              return routeFault("A terminal input allocation has no actual Owner ancestry");

            const waiting =
              allocation.waitingBoundaryOwnerId === undefined
                ? undefined
                : boundaryOwnerById(allocation.waitingBoundaryOwnerId);

            if (allocation.waitingBoundaryOwnerId !== undefined && !waiting)
              return routeFault(
                "A terminal input allocation has no admitted waiting boundary Owner",
              );

            if (waiting) {
              const host = hostForOwner(waiting.identity);

              if (!host || !isOwnerWithin(owner, host.contentOwner))
                return routeFault(
                  "A terminal input allocation is outside its actual async content Owner",
                );
            }

            candidateAllocations.push(candidateInput.mappings.allocate(allocation, waiting));
            const definition = candidateInput.authority.definitions.get(allocation.componentId);

            if (!definition)
              return routeFault("A terminal input allocation has no compiled component definition");

            candidateInput.mappings.validate(owner, definition, allocation.id);
            allocationIds.add(allocation.id);
          }

          const decoded = preparedRaw!.readOperands(delta.root, currentMaterializer) as {
            readonly kind?: unknown;
            readonly boundary?: ProgressiveBoundaryIdentityV1;
            readonly output?: Rendered;
            readonly failure?: unknown;
            readonly components?: readonly ComponentResumeRecord[];
            readonly structuralSources?: readonly StructuralSourceAddendum[];
            readonly mappedInputs?: readonly RouteMappedInputsRecordV1[];
            readonly boundaryHosts?: readonly ProgressiveBoundaryHostV1[];
            readonly asyncBoundaries?: readonly AsyncBoundaryHostRecordV1[];
            readonly errorBoundaries?: readonly ProgressiveErrorBoundarySelectionV1[];
          };
          const expectedBoundary = errorView?.boundary ?? frame.boundary;

          if (
            decoded.kind !==
              (errorView ? "progressive-error-view" : "progressive-boundary-output") ||
            !decoded.boundary ||
            boundaryIdentity(decoded.boundary) !== boundaryIdentity(expectedBoundary) ||
            !Array.isArray(decoded.components) ||
            !Array.isArray(decoded.mappedInputs)
          )
            return routeFault("A terminal graph does not match its actual boundary event");

          if (
            errorView &&
            (decoded as { readonly viewOwnerId?: unknown }).viewOwnerId !== errorView.viewOwnerId
          )
            return routeFault("A terminal graph does not match its selected fallback Owner");

          if (errorView) {
            wire.field(envelope, "failure");

            if (!Object.prototype.hasOwnProperty.call(decoded, "failure"))
              return routeFault("A selected error graph omitted its raw failure value");
          }

          if (
            !sameBoundaryHostList(decoded.boundaryHosts ?? [], hosts) ||
            !sameAsyncBoundaryHostList(decoded.asyncBoundaries ?? [], selectedHosts) ||
            !sameErrorBoundarySelectionList(decoded.errorBoundaries ?? [], errorSelections)
          )
            return routeFault("A terminal graph and its Owner sidecars disagree");

          assertProgressiveAllocations(
            decoded.mappedInputs.filter((record) => allocationIds.has(record.id)),
            allocations,
            frame.responseIdentity,
          );

          for (const record of decoded.mappedInputs) {
            if (!candidateInput.allocated.has(record.id) && !allocationIds.has(record.id))
              return routeFault("A terminal graph contains an unallocated input mapping");

            if (!candidateInput.hydrated.has(record.id)) {
              candidateInput.mappings.hydrate(record);
              candidateInput.hydrated.add(record.id);
            }

            const owner = candidateInput.owners.get(record.ownerId);
            const definition = candidateInput.authority.definitions.get(record.componentId);

            if (!owner || !definition)
              return routeFault("A terminal mapping has no actual component authority");

            candidateInput.mappings.validate(owner, definition, record.id);
          }

          const deliveredMappingIds = new Set<string>();

          for (const component of decoded.components) {
            const record = decoded.mappedInputs.find(
              (mapping) => mapping.ownerId === component.owner,
            );

            if (
              !record ||
              record.componentId !== component.componentId ||
              !candidateInput.hydrated.has(record.id)
            )
              return routeFault("A terminal continuation has no attached route mapping record");

            deliveredMappingIds.add(record.id);
          }

          for (const id of deliveredMappingIds) {
            const attachment = candidateInput.mappings.attach(id);

            if (attachment) candidateAttachments.push({ id, handle: attachment });
          }

          for (const selection of errorSelections) {
            const identity = boundaryIdentity(selection.boundary);
            const entry = stagedErrorBoundaries.get(identity);
            const parentOwner = entry?.owner.parent;

            if (!entry || !parentOwner)
              return routeFault("A newly selected error boundary has no actual parent Owner");

            let errorClaim: ErrorBoundaryClaimV1;

            if (selection.kind === "content") {
              const contentOwner = candidateInput.owners.get(selection.contentOwnerId);

              if (!contentOwner)
                return routeFault("A selected error boundary lost its content Owner");

              errorClaim = {
                descriptor: selection.boundary,
                parentOwner,
                boundaryOwner: entry.owner,
                contentOwner,
                range: entry.range,
                selected: "content",
              };
            } else {
              const errorOwner = candidateInput.owners.get(selection.viewOwnerId);

              if (!errorOwner || errorOwner.parent !== entry.owner)
                return routeFault("A selected error boundary lost its actual fallback Owner");

              const failure = capturedRouteBoundaryFailure(
                { mappedInputs: decoded.mappedInputs, components: decoded.components },
                candidateInput.mappings,
                selection,
                candidateInput.authority.definitions,
              );

              errorClaim = {
                descriptor: selection.boundary,
                parentOwner,
                boundaryOwner: entry.owner,
                errorOwner,
                failure,
                range: entry.range,
                selected: "error",
              };
            }

            candidateInput.claim.registerProgressiveErrorBoundary(errorClaim);
            const routeNode = candidateInput.root.routeNodes.find(
              (route) => route.errorBoundaryOwnerId === selection.boundary.ownerId,
            );

            if (
              !routeNode ||
              !candidateInput.authority.restoreFilesystemErrorBoundary?.(errorClaim, routeNode)
            )
              return routeFault(
                "A newly selected filesystem error boundary has no exact RouteHost restoration authority",
              );

            const control = errorBoundaryControlFor(entry.owner);

            if (!control)
              return routeFault("A newly selected error range has no actual restored control");

            stagedErrorBoundaries.set(identity, { ...entry, control });
          }

          candidateInput.claim.setStructuralRestoreContext((owner, descriptor, inputs, output) => {
            if (!descriptor.definition || !inputs || typeof inputs !== "object")
              return routeFault("A progressive structural component has no actual input selector");

            const selector = inputs as {
              type?: unknown;
              id?: unknown;
              ownerId?: unknown;
              componentId?: unknown;
            };
            const record =
              decoded.mappedInputs!.find((record) => record.id === selector.id) ??
              candidateInput.root.mappedInputs.find((record) => record.id === selector.id);
            const definition = candidateInput.authority.definitions.get(descriptor.componentId);

            if (
              selector.type !== "route-mapped-inputs" ||
              !record ||
              definition !== descriptor.definition ||
              selector.ownerId !== owner.identity ||
              selector.componentId !== descriptor.componentId ||
              record.ownerId !== owner.identity ||
              record.componentId !== descriptor.componentId
            )
              return routeFault(
                "A progressive structural selector differs from its actual candidate mapping",
              );

            const context = allocationIds.has(record.id)
              ? mappingCandidate.view
              : candidateInput.mappings;
            const instance = restoreComponentInstance(
              owner,
              definition,
              output,
              context,
              record.id,
              true,
            );

            newInstances.set(owner.identity, instance);
            return instance;
          });

          const preparedOwners = await candidateInput.claim.prepareProgressiveComponents(
            decoded.components,
            (owner, record, descriptor, observationCohort) => {
              const mapping = decoded.mappedInputs!.find((entry) => entry.ownerId === record.owner);
              const definition = candidateInput.authority.definitions.get(record.componentId);

              if (!mapping || !definition)
                return routeFault("A required constructor has no actual candidate input record");

              mappingCandidate.view.prepareResumeSources(
                owner,
                definition,
                mapping.id,
                record,
                descriptor,
                observationCohort,
              );
            },
            preparedRaw?.requiredTransfer === undefined
              ? undefined
              : {
                  requiredTransfer: preparedRaw.requiredTransfer,
                  decodeSameArena(value) {
                    return preparedRaw!.materializeReachable(
                      value as ResumeValue,
                      currentMaterializer,
                    );
                  },
                },
          );

          const finalized = preparedRaw!.materializeReachable(delta.root, currentMaterializer);

          if (finalized !== decoded)
            return routeFault("The terminal operand and final graph identities differ");

          candidateInput.claim.registerStructuralSources(decoded.structuralSources ?? []);
          candidateInput.claim.prepareProgressiveStructure();
          candidateInput.claim.assertNoUnclaimedAsyncBoundaries();
          candidateInput.claim.assertNoUnclaimedErrorBoundaries();

          for (const [identity, host] of stagedBoundaryHosts) {
            const entry = stagedBoundaries.get(identity);
            const control = entry && asyncBoundaryControlFor(entry.owner);

            if (!control)
              return routeFault("A newly delivered async range has no actual restored control");

            stagedBoundaryHosts.set(identity, { ...host, control });
          }

          for (const [identity, entry] of stagedErrorBoundaries) {
            const control = entry.control ?? errorBoundaryControlFor(entry.owner);

            if (!control)
              return routeFault("A newly delivered error range has no actual restored control");

            stagedErrorBoundaries.set(identity, { ...entry, control });
          }

          for (const [identity, entry] of stagedAsyncBoundaries) {
            const control = asyncBoundaryControlFor(entry.boundaryOwner);

            if (!control)
              return routeFault("A newly delivered async host has no actual restored control");

            stagedAsyncBoundaries.set(identity, { ...entry, control });
          }

          for (const record of decoded.mappedInputs) {
            if (!candidateInput.claim.outputs.has(record.ownerId)) continue;
            const owner = candidateInput.owners.get(record.ownerId);
            const definition = candidateInput.authority.definitions.get(record.componentId);

            if (!owner || !definition)
              return routeFault("A delivered component has no actual definition");

            newInstances.set(
              record.ownerId,
              restoreComponentInstance(
                owner,
                definition,
                candidateInput.claim.outputs.get(record.ownerId),
                candidateInput.mappings,
                record.id,
                true,
              ),
            );
          }

          const newlyCreated = [...candidateInput.claim.owners.values()].filter(
            (owner) => !beforeOwners.has(owner.identity),
          );
          const selectedError = errorView
            ? (() => {
                if (!targetRange)
                  return routeFault("A selected error replacement has no exact prior range");

                const control = targetRange.control ?? errorBoundaryControlFor(targetRange.owner);

                if (!control)
                  return routeFault("A selected error range has no actual boundary control");

                if (targetRange.selection.kind !== "content")
                  return routeFault("A selected error replacement has no selected content Owner");

                const contentOwner = candidateInput.owners.get(
                  targetRange.selection.contentOwnerId,
                );

                if (!contentOwner)
                  return routeFault("A selected error range lost its exact content Owner");

                const errorOwner = candidateInput.owners.get(errorView.viewOwnerId);

                if (!errorOwner)
                  return routeFault("A selected error replacement has no actual fallback Owner");

                return {
                  selection: {
                    boundary: errorView.boundary,
                    kind: "error" as const,
                    viewOwnerId: errorView.viewOwnerId,
                  },
                  previousSelection: targetRange.selection,
                  owner: targetRange.owner,
                  contentOwner,
                  range: targetRange.range,
                  control,
                  errorOwner,
                  failure: decoded.failure,
                };
              })()
            : undefined;
          const liveBoundary: PreparedProgressiveRouteBoundaryLive = {
            admission: "live",
            observationCohort,
            boundaries: declarations,
            asyncBoundaries: [...stagedAsyncBoundaries.values()].map((entry) => entry.record),
            boundaryHosts: hosts.map((host) => ({
              boundary: host.boundary,
              loadingOwnerId: host.loadingOwnerId,
              contentOwnerId: host.contentOwnerId,
            })),
            errorBoundaries: errorSelections,
            owner: target.owner,
            range: targetRange?.range ?? target.range,
            boundaryHost: targetHost,
            newBoundaryHosts: Object.freeze(
              [...stagedBoundaryHosts.values()].map((host) => {
                const entry = stagedBoundaries.get(boundaryIdentity(host.descriptor));

                if (!entry) return routeFault("A staged async host has no actual claimed range");
                const control = host.control ?? asyncBoundaryControlFor(entry.owner);

                if (!control) return routeFault("A staged async range has no actual control");
                return { ...entry, ...host, control };
              }),
            ),
            ...(selectedError ? { selectedError } : {}),
            frame,
            region,
            output: decoded.output,
            owners: candidateInput.owners,
            newOwners: Object.freeze([
              ...new Set([...newOwners, ...newlyCreated, ...preparedOwners]),
            ]),
            newInstances,
            markPublished() {
              published = true;
            },
            mappings: mappingCandidate.view,
            mappedStateWrites: mappingCandidate.mappedStateWrites,
            requiredTransfer: preparedRaw?.requiredTransfer,
            decodeRequiredTransfer(value) {
              return (preparedRaw ?? candidateInput.graphArena).materializeReachable(
                value as ResumeValue,
                currentMaterializer,
              );
            },
            preparePublication() {
              if (settled) return routeFault("A progressive terminal stage was already resolved");

              if (errorView) {
                if (target.owner.state === "destroyed" || target.owner.state === "cleaning")
                  candidateInput.mappings.retireRevokedBoundaryMappings(target.owner);
                else candidateInput.mappings.retireBoundaryMappings(target.owner);
              }

              for (const id of deliveredMappingIds) candidateInput.attached.add(id);

              for (const [identity, boundary] of stagedBoundaries)
                candidateInput.boundaryRanges.set(identity, boundary);

              stagedBoundaries.clear();

              for (const [identity, host] of stagedBoundaryHosts) {
                const entry = stagedAsyncBoundaries.get(identity);
                const control =
                  host.control ??
                  (entry ? asyncBoundaryControlFor(entry.boundaryOwner) : undefined);
                const boundary = candidateInput.boundaryRanges.get(identity);

                if (!control || !entry || !boundary)
                  return routeFault(
                    "A committed async range has no actual control or claimed range",
                  );

                const committedHost = { ...host, control };

                candidateInput.boundaryHosts.set(identity, committedHost);
              }

              stagedBoundaryHosts.clear();

              for (const [identity, entry] of stagedAsyncBoundaries) {
                const control = entry.control ?? asyncBoundaryControlFor(entry.boundaryOwner);

                if (!control) return routeFault("A committed async host has no actual control");
                candidateInput.asyncBoundaries.set(identity, { ...entry, control });
              }

              stagedAsyncBoundaries.clear();

              for (const [identity, outlet] of stagedOutlets) {
                candidateInput.outlets.set(identity, outlet.range);
                candidateInput.outletOutputs.set(identity, outlet.output);
              }

              stagedOutlets.clear();

              for (const [identity, instance] of newInstances)
                candidateInput.instances.set(identity, instance);

              for (const [identity, entry] of stagedErrorBoundaries) {
                const control = entry.control ?? errorBoundaryControlFor(entry.owner);

                if (!control) return routeFault("A committed error range has no actual control");
                candidateInput.errorBoundaryRanges.set(identity, { ...entry, control });
              }

              stagedErrorBoundaries.clear();

              if (selectedError) {
                candidateInput.errorBoundaryRanges.set(
                  boundaryIdentity(selectedError.selection.boundary),
                  {
                    selection: selectedError.selection,
                    owner: selectedError.owner,
                    range: selectedError.range,
                    control: selectedError.control,
                  },
                );
              }

              for (const id of allocationIds) candidateInput.allocated.add(id);
            },
            recheck: recheckLogical,
            publish() {
              publishLogical();
              settled = true;
              published = true;
            },
            activate() {
              mappingCandidate.activate();
              candidateInput.claim.resumeProgressiveComponents(decoded.components!);
              candidateInput.claim.attachProgressive();

              for (const host of candidateInput.boundaryHosts.values()) {
                const identity = boundaryIdentity(host.descriptor);

                if (initialLoadingSelections.has(identity)) continue;
                const boundary = candidateInput.boundaryRanges.get(identity);

                if (!boundary) return routeFault("An activated async host lost its prepared range");

                host.loadingOwner.onCommit(() =>
                  captureInitialLoadingSelection(identity, host, boundary.range),
                );
              }
            },
            commit() {
              this.activate();
            },
            async rollback(reason) {
              if (settled) return;
              settled = true;
              resolving.delete(key);
              clearStaged();
              const cleanupFaults = [...cleanupCandidate(reason)];

              try {
                await discardLogical(reason);
              } catch (error) {
                cleanupFaults.push(error);
              }

              if (cleanupFaults.length === 1) throw cleanupFaults[0];

              if (cleanupFaults.length > 1)
                throw new AggregateError(
                  cleanupFaults,
                  "Progressive route candidate cleanup failed",
                  { cause: reason },
                );
            },
          };

          return liveBoundary;
        } catch (error) {
          if (!settled) {
            settled = true;
            resolving.delete(key);
            clearStaged();
            const cleanupFaults = [...cleanupCandidate(error)];

            try {
              await discardLogical(error);
            } catch (cleanupFailure) {
              cleanupFaults.push(cleanupFailure);
            }

            if (cleanupFaults.length)
              throw new AggregateError(
                [error, ...cleanupFaults],
                "Progressive route preparation and cleanup failed",
                {
                  cause: error,
                },
              );
          }

          throw error;
        }
      } catch (error) {
        try {
          await discardPending(error);
        } catch (cleanupFailure) {
          throw new AggregateError(
            [error, cleanupFailure],
            "Progressive pending publication cleanup failed",
            { cause: error },
          );
        }

        throw error;
      }
    },
    finish() {
      input.mappings.assertComplete();
      input.mappings.finalize();
    },
    abort(reason) {
      input.claim.rollback(reason);
    },
  };
}

function awaitRoutePreparedSources(
  authority: Pick<RouteResumeDecodeAuthority, "prepareRequiredResumeSources">,
  candidate: ResumePreparationCandidate,
  input: ResumePreparedSourceInput | undefined,
): Promise<void> | undefined {
  if (!input || input.requiredTransfer === undefined) return undefined;
  const prepare = authority.prepareRequiredResumeSources;

  if (!prepare) return routeFault("A required route transfer has no Host source-preparation gate");

  return prepare({
    candidate,
    rootOwner: candidate.rootOwner,
    owners: candidate.owners,
    requiredTransfer: input.requiredTransfer,
    decodeSameArena: input.decodeSameArena,
    signal: candidate.signal,
    assertCurrent() {
      candidate.assertCurrent();
    },
    enrollRetirement(original, cleanup) {
      candidate.enrollRetirement(original, cleanup);
    },
  });
}

function routeFault(message: string): never {
  throw new RenderFault("resume-route", message);
}

function isRouteSourceImageId(value: unknown, responseIdentity: string): value is string {
  if (typeof value !== "string" || !value) return false;

  try {
    const decoded: unknown = JSON.parse(value);

    if (!Array.isArray(decoded) || decoded.length !== 3) return false;
    const [namespace, owner, sequence] = decoded;

    return (
      namespace === "hesperia:route-source-image" &&
      owner === responseIdentity &&
      typeof sequence === "number" &&
      Number.isSafeInteger(sequence) &&
      sequence >= 0 &&
      JSON.stringify(decoded) === value
    );
  } catch {
    return false;
  }
}

function closureEvidenceFault(message: string): never {
  throw new RenderFault("resume-closure-evidence", message);
}

const progressiveMaterializerStates = new WeakMap<
  ProgressiveResumeGraphMaterializerV1,
  {
    readonly nativeValues: Map<string, { readonly owner: Owner; readonly value: Node }>;
    readonly componentValues: Map<string, { readonly owner: Owner; readonly output: unknown }>;
    readonly sourceTransfers: readonly unknown[];
    readonly sourceImages: ReadonlyMap<string, unknown>;
  }
>();

function createProgressiveRouteGraphMaterializer(input: {
  readonly responseIdentity: string;
  readonly authority: RouteResumeDecodeAuthority;
  readonly mappings: RouteMappedInputsRestoreContext;
  readonly owners: ReadonlyMap<string, Owner>;
  readonly claimRoot: RuntimeRoot;
  readonly rendered: RenderReferenceResolver;
  readonly assertCurrent: () => void;
  readonly requiredTransfer?: unknown;
  readonly basis?: ProgressiveResumeGraphMaterializerV1;
}): ProgressiveResumeGraphMaterializerV1 {
  const previous = input.basis ? progressiveMaterializerStates.get(input.basis) : undefined;
  const nativeValues = new Map(previous?.nativeValues);
  const componentValues = new Map(previous?.componentValues);
  const sourceTransfers = [...(previous?.sourceTransfers ?? [])];

  if (input.requiredTransfer !== undefined && !sourceTransfers.includes(input.requiredTransfer))
    sourceTransfers.push(input.requiredTransfer);

  const sourceImages = new Map(previous?.sourceImages);

  for (const sidecar of sourceTransfers) {
    if (typeof sidecar !== "object" || sidecar === null || Array.isArray(sidecar)) continue;
    const field = Object.getOwnPropertyDescriptor(sidecar, "sourceImageId");

    if (!field) continue;

    if (!("value" in field) || !isRouteSourceImageId(field.value, input.responseIdentity))
      return routeFault("A retained route source image has no response-scoped identity");

    const sourceImageId = field.value;
    const prior = sourceImages.get(sourceImageId);

    if (prior !== undefined && prior !== sidecar)
      return routeFault("A response-scoped source image identity was reused");

    sourceImages.set(sourceImageId, sidecar);
  }

  const nativeKey = (entry: Readonly<Record<string, unknown>>): string =>
    JSON.stringify([entry.response, entry.owner, entry.kind, entry.key, entry.segments ?? null]);
  const componentKey = (entry: Readonly<Record<string, unknown>>): string =>
    JSON.stringify([entry.response, entry.owner, entry.slot]);
  const requireSameOwner = (ownerId: string, candidate: Owner): Owner => {
    const owner = input.owners.get(ownerId);

    if (
      owner !== candidate ||
      owner.context !== input.claimRoot.context ||
      owner.state === "cleaning" ||
      owner.state === "destroyed"
    )
      throw new RenderFault(
        "resume-dependency-unavailable",
        "A progressive graph dependency no longer has its original live Owner",
      );

    try {
      owner.assertActive();
    } catch {
      throw new RenderFault(
        "resume-dependency-unavailable",
        "A progressive graph dependency is no longer active",
      );
    }

    return owner;
  };
  const validateRecipe = (entry: Readonly<Record<string, unknown>>, value: unknown): void => {
    try {
      if (entry.type !== "route-recipe" || entry.responseIdentity !== input.responseIdentity)
        throw new RenderFault(
          "resume-dependency-unavailable",
          "A cached progressive recipe has another response identity",
        );

      switch (entry.recipe) {
        case "required-feed-source": {
          const owner = input.owners.get(string(entry.ownerId));

          if (!owner || entry.kind !== "feed")
            throw new RenderFault(
              "resume-dependency-unavailable",
              "A required Feed recipe has no actual target Owner",
            );

          const preparation = resolveRequiredRouteFeed(
            input.authority,
            owner,
            string(entry.ownerId),
            string(entry.useId),
            string(entry.componentId),
          );

          if (routeFeedRecipeValue(preparation, entry.projection, entry.field) !== value)
            throw new RenderFault(
              "resume-dependency-unavailable",
              "A Feed projection lost its exact Data or Native identity",
            );

          return;
        }
        case "required-query-source": {
          const actual = resolveRouteRecipe(entry, input.authority, input.mappings, sourceImages);

          if (actual !== value)
            throw new RenderFault(
              "resume-dependency-unavailable",
              "A query projection lost its exact source and consumer alias",
            );

          return;
        }
        case "required-reactive-source": {
          const actual = resolveRouteRecipe(entry, input.authority, input.mappings, sourceImages);

          if (actual !== value)
            throw new RenderFault(
              "resume-dependency-unavailable",
              "A required source lost its actual constructor projection",
            );

          return;
        }
        case "mapped-props-projection": {
          let projected: unknown;

          if (entry.projection === "route-data-reader") {
            if (entry.slotName !== "routeData")
              return routeFault("A routeData reader recipe has another slot");

            projected = input.mappings.routeDataReader(
              string(entry.mappingId),
              string(entry.componentId),
              string(entry.ownerId),
              string(entry.routeNodeId),
            );
          } else {
            if (entry.projection !== "container" && entry.projection !== "slot")
              return routeFault("Invalid mapped projection kind");

            projected = input.mappings.project(
              string(entry.mappingId),
              string(entry.componentId),
              string(entry.ownerId),
              entry.projection === "slot" ? string(entry.slotName) : undefined,
            );
          }

          if (!Object.is(projected, value))
            throw new RenderFault(
              "resume-dependency-unavailable",
              "A mapped projection no longer resolves to its original value",
            );

          return;
        }
        case "active-route-query-reader":
          if (
            entry.routeNodeId !== input.authority.query.routeNodeId ||
            entry.ownerId !== input.authority.query.ownerId ||
            entry.slot !== "queryParams" ||
            value !== input.authority.query.read
          )
            throw new RenderFault(
              "resume-dependency-unavailable",
              "A cached query reader no longer matches its route authority",
            );

          return;
        case "readonly-query-snapshot":
          if (
            entry.routeNodeId !== input.authority.query.routeNodeId ||
            recordedQuerySnapshot(value) !== entry.search
          )
            throw new RenderFault(
              "resume-dependency-unavailable",
              "A cached query snapshot no longer matches its detached recipe",
            );

          return;
        case "owner-binding": {
          const origin = bindingResumeOrigin(value);
          const owner = input.owners.get(string(entry.ownerId));

          if (!owner || origin?.owner !== owner || origin.optional !== entry.optional)
            throw new RenderFault(
              "resume-dependency-unavailable",
              "A cached binding no longer has its original Owner authority",
            );

          requireSameOwner(string(entry.ownerId), owner);
          return;
        }
        default:
          throw new RenderFault(
            "resume-dependency-unavailable",
            "A progressive recipe has no live materialization authority",
          );
      }
    } catch (error) {
      if (error instanceof RenderFault && error.kind === "resume-dependency-unavailable")
        throw error;

      throw new RenderFault(
        "resume-dependency-unavailable",
        "A progressive route recipe lost its original dependency",
      );
    }
  };

  const materializer: ProgressiveResumeGraphMaterializerV1 = {
    assertCurrent: input.assertCurrent,
    ownerFor(ownerId) {
      const owner = input.owners.get(ownerId);

      if (!owner)
        throw new RenderFault(
          "resume-dependency-unavailable",
          "A progressive graph Owner was not admitted",
        );

      return requireSameOwner(ownerId, owner);
    },
    native(entry, owner) {
      if (
        entry.response !== input.responseIdentity ||
        entry.owner !== owner.identity ||
        (entry.kind !== "element" && entry.kind !== "text" && entry.kind !== "child") ||
        typeof entry.key !== "string"
      )
        throw new RenderFault(
          "resume-dependency-unavailable",
          "A progressive native reference has another claim address",
        );

      requireSameOwner(owner.identity, owner);
      let value: Node;

      try {
        value = input.rendered.native(
          input.responseIdentity,
          owner.identity,
          entry.kind,
          entry.key,
          entry.segments as readonly NativeRangeSegmentReference[] | undefined,
        );
      } catch {
        throw new RenderFault(
          "resume-dependency-unavailable",
          "A progressive native range lost its original claim",
        );
      }

      const key = nativeKey(entry);
      const existing = nativeValues.get(key);

      if (existing && (existing.owner !== owner || existing.value !== value))
        throw new RenderFault(
          "resume-dependency-unavailable",
          "A progressive native address changed its claimed Node identity",
        );

      nativeValues.set(key, { owner, value });
      return value;
    },
    component(entry, owner, output) {
      if (
        entry.response !== input.responseIdentity ||
        entry.owner !== owner.identity ||
        typeof entry.slot !== "string"
      )
        throw new RenderFault(
          "resume-dependency-unavailable",
          "A progressive component reference has another slot authority",
        );

      requireSameOwner(owner.identity, owner);

      try {
        input.rendered.component(input.responseIdentity, owner.identity, entry.slot, output);
      } catch {
        throw new RenderFault(
          "resume-dependency-unavailable",
          "A progressive component slot lost its original claim",
        );
      }

      const key = componentKey(entry);
      const existing = componentValues.get(key);

      if (existing && (existing.owner !== owner || existing.output !== output))
        throw new RenderFault(
          "resume-dependency-unavailable",
          "A progressive component slot changed its original output identity",
        );

      componentValues.set(key, { owner, output });
    },
    recipe(entry) {
      try {
        return resolveRouteRecipe(entry, input.authority, input.mappings, sourceImages);
      } catch (error) {
        if (error instanceof RenderFault && error.kind === "resume-dependency-unavailable")
          throw error;

        if (
          entry.recipe === "required-feed-source" ||
          entry.recipe === "mapped-props-projection" ||
          entry.recipe === "active-route-query-reader" ||
          entry.recipe === "owner-binding"
        )
          throw new RenderFault(
            "resume-dependency-unavailable",
            "A progressive route recipe lost its original dependency",
          );

        throw error;
      }
    },
    validateNative(entry, value, owner) {
      requireSameOwner(string(entry.owner), owner);
      const existing = nativeValues.get(nativeKey(entry));

      if (!existing || existing.owner !== owner || existing.value !== value)
        throw new RenderFault(
          "resume-dependency-unavailable",
          "A cached native reference lost its original claimed Node",
        );
    },
    validateComponent(entry, value, owner) {
      requireSameOwner(string(entry.owner), owner);
      const existing = componentValues.get(componentKey(entry));

      if (!existing || existing.owner !== owner || existing.output !== value)
        throw new RenderFault(
          "resume-dependency-unavailable",
          "A cached component reference lost its original claim output",
        );
    },
    validateRecipe,
  };

  progressiveMaterializerStates.set(materializer, {
    nativeValues,
    componentValues,
    sourceTransfers,
    sourceImages,
  });

  return materializer;
}

function inspectProgressiveRouteRecipe(
  entry: Readonly<Record<string, unknown>>,
  responseIdentity: string,
): ResumeGraphRecipeInspectionV1 {
  if (entry.type !== "route-recipe" || entry.responseIdentity !== responseIdentity)
    return routeFault("A progressive route recipe belongs to another response");

  const exactFields = (fields: readonly string[]): void => {
    const keys = Object.keys(entry);

    if (
      keys.length !== fields.length ||
      fields.some((field) => !Object.prototype.hasOwnProperty.call(entry, field))
    )
      routeFault("A progressive route recipe has an unexpected field set");
  };
  const common = ["type", "recipe", "responseIdentity"];

  switch (entry.recipe) {
    case "required-query-source": {
      const accessor = entry.projection === "accessor";

      exactFields([
        ...common,
        "ownerId",
        "useId",
        "projection",
        ...(entry.componentId === undefined ? [] : ["componentId"]),
        ...(accessor ? ["consumerOwnerId", "aliasId"] : []),
      ]);

      if (
        typeof entry.ownerId !== "string" ||
        !entry.ownerId ||
        typeof entry.useId !== "string" ||
        !entry.useId ||
        (entry.componentId !== undefined &&
          (typeof entry.componentId !== "string" || !entry.componentId)) ||
        (entry.projection !== "view" && !accessor) ||
        (accessor &&
          (typeof entry.consumerOwnerId !== "string" ||
            !entry.consumerOwnerId ||
            typeof entry.aliasId !== "number" ||
            !Number.isSafeInteger(entry.aliasId) ||
            entry.aliasId < 0))
      )
        return routeFault(
          "A required query recipe has no checked source and actual consumer alias",
        );

      return {
        identity: {
          kind: "alias",
          key: JSON.stringify([
            "required-query",
            entry.ownerId,
            entry.useId,
            entry.componentId ?? null,
            entry.projection,
            accessor ? entry.consumerOwnerId : null,
            accessor ? entry.aliasId : null,
          ]),
        },
        ownerIds:
          accessor && entry.consumerOwnerId !== entry.ownerId
            ? [entry.ownerId, entry.consumerOwnerId as string]
            : [entry.ownerId],
      };
    }
    case "required-feed-source": {
      const accessor = entry.projection === "accessor";
      const mirror = entry.projection === "mirror";

      exactFields([
        ...common,
        "ownerId",
        "useId",
        "componentId",
        "kind",
        "projection",
        ...(accessor || mirror ? ["field"] : []),
      ]);
      const accessorField = ["value", "pending", "error", "status", "project"].includes(
        String(entry.field),
      );
      const mirrorField = ["sourceCell", "projectedValue", "failure", "projectionFailure"].includes(
        String(entry.field),
      );

      if (
        typeof entry.ownerId !== "string" ||
        !entry.ownerId ||
        typeof entry.useId !== "string" ||
        !entry.useId ||
        typeof entry.componentId !== "string" ||
        !entry.componentId ||
        entry.kind !== "feed" ||
        !["view", "accessor", "store", "mirror"].includes(String(entry.projection)) ||
        (accessor && !accessorField) ||
        (mirror && !mirrorField) ||
        (!accessor && !mirror && Object.prototype.hasOwnProperty.call(entry, "field"))
      )
        return routeFault("A required Feed recipe has no exact checked use and bounded role");

      return {
        identity: {
          kind: "alias",
          key: JSON.stringify([
            "required-feed",
            entry.ownerId,
            entry.useId,
            entry.componentId,
            entry.projection,
            entry.field ?? null,
          ]),
        },
        ownerIds: [entry.ownerId],
      };
    }
    case "required-reactive-source":
      exactFields([
        ...common,
        "ownerId",
        "useId",
        "componentId",
        "kind",
        "projection",
        "slot",
        "sourceImageId",
      ]);

      if (
        typeof entry.ownerId !== "string" ||
        !entry.ownerId ||
        typeof entry.useId !== "string" ||
        !entry.useId ||
        typeof entry.componentId !== "string" ||
        !entry.componentId ||
        (entry.kind !== "state" && entry.kind !== "derived") ||
        (entry.projection !== "accessor" && entry.projection !== "native") ||
        typeof entry.slot !== "string" ||
        !entry.slot ||
        !isRouteSourceImageId(entry.sourceImageId, responseIdentity)
      )
        return routeFault("A required reactive recipe has no checked source correspondence");

      return {
        identity: { kind: "unique" },
        ownerIds: [entry.ownerId],
      };
    case "mapped-props-projection": {
      const fields =
        entry.projection === "slot"
          ? [...common, "mappingId", "componentId", "ownerId", "projection", "slotName"]
          : entry.projection === "route-data-reader"
            ? [
                ...common,
                "mappingId",
                "componentId",
                "ownerId",
                "projection",
                "slotName",
                "routeNodeId",
              ]
            : [...common, "mappingId", "componentId", "ownerId", "projection"];

      exactFields(fields);

      if (
        typeof entry.mappingId !== "string" ||
        !entry.mappingId ||
        typeof entry.componentId !== "string" ||
        !entry.componentId ||
        typeof entry.ownerId !== "string" ||
        !entry.ownerId ||
        (entry.projection !== "container" &&
          entry.projection !== "slot" &&
          entry.projection !== "route-data-reader") ||
        (entry.projection === "slot" && (typeof entry.slotName !== "string" || !entry.slotName)) ||
        (entry.projection === "route-data-reader" &&
          (entry.slotName !== "routeData" ||
            typeof entry.routeNodeId !== "string" ||
            !entry.routeNodeId))
      )
        return routeFault("Invalid progressive mapped-projection recipe");

      return {
        identity: {
          kind: "alias",
          key: JSON.stringify([
            entry.mappingId,
            entry.componentId,
            entry.ownerId,
            entry.projection,
            entry.projection === "slot"
              ? entry.slotName
              : entry.projection === "route-data-reader"
                ? [entry.slotName, entry.routeNodeId]
                : null,
          ]),
        },
        ownerIds: [entry.ownerId],
      };
    }
    case "active-route-query-reader":
      exactFields([...common, "routeNodeId", "ownerId", "slot"]);

      if (
        typeof entry.routeNodeId !== "string" ||
        !entry.routeNodeId ||
        typeof entry.ownerId !== "string" ||
        !entry.ownerId ||
        entry.slot !== "queryParams"
      )
        return routeFault("Invalid progressive active-query recipe");

      return {
        identity: {
          kind: "alias",
          key: JSON.stringify([entry.routeNodeId, entry.ownerId, entry.slot]),
        },
        ownerIds: [entry.ownerId],
      };
    case "readonly-query-snapshot":
      exactFields([...common, "routeNodeId", "search"]);

      if (
        typeof entry.routeNodeId !== "string" ||
        !entry.routeNodeId ||
        typeof entry.search !== "string"
      )
        return routeFault("Invalid progressive query-snapshot recipe");

      return { identity: { kind: "unique" }, ownerIds: [] };
    case "owner-binding":
      exactFields([...common, "ownerId", "optional"]);

      if (
        typeof entry.ownerId !== "string" ||
        !entry.ownerId ||
        typeof entry.optional !== "boolean"
      )
        return routeFault("Invalid progressive owner-binding recipe");

      return { identity: { kind: "unique" }, ownerIds: [entry.ownerId] };
    case "qualified-behavior":
      return routeFault("Qualified callback closure restoration has no admitted executable proof");
    default:
      return routeFault("Unsupported progressive route recipe");
  }
}

/** Original source correspondence published before the current capture. */
type PublishedRouteResumeSourceRegistration =
  | {
      /** The actual source has no prior published registration. */
      readonly present: false;
    }
  | {
      /** The actual source was registered by an earlier published capture. */
      readonly present: true;
      /** Exact source object used for the lookup. */
      readonly source: object;
      /** Original registered value, retained by reference without wire projection. */
      readonly slot: unknown;
    };

/** Read prior published correspondence or stage a source for this capture. */
interface RouteResumeSourceRegistrar {
  /** Read only the registration published before this capture began. */
  (readable: object): PublishedRouteResumeSourceRegistration;
  /** Stage the exact supplied slot, including an explicitly supplied undefined. */
  (readable: object, slot: unknown): void;
}

/** @internal One capture traversal shares ordinary, mapped-input and binding identities. */
export interface RouteResumeGraphEncoderSession {
  prepare(
    value: unknown,
    records?: readonly RouteMappedInputsRecordV1[],
    prepareTransfer?: (
      encode: (value: unknown) => ResumeValue,
      registerSource: RouteResumeSourceRegistrar,
    ) => unknown,
  ): {
    readonly delta: ResumeGraphDeltaV1<RouteResumeObjectV1>;
    recheck(): void;
    publish(): void;
    commit(): void;
    discard(): void;
  };
  registerInputs(records: readonly RouteMappedInputsRecordV1[]): void;
  append(value: unknown): ResumeGraphDeltaV1<RouteResumeObjectV1>;
  seal(): number;
}

type RouteFeedAccessorField = "value" | "pending" | "error" | "status" | "project";
type RouteFeedMirrorField = "sourceCell" | "projectedValue" | "failure" | "projectionFailure";
type RouteFeedRecipeRole =
  | { readonly projection: "view" | "store" }
  | { readonly projection: "accessor"; readonly field: RouteFeedAccessorField }
  | { readonly projection: "mirror"; readonly field: RouteFeedMirrorField };

function routeFeedMirrors(
  preparation: NonNullable<ReturnType<typeof readActualFeedPreparation>>,
): object {
  const group = preparation.baseGroup;

  if (group.baseView === preparation.view) return group.mirrors;
  const projection = group.projections.find(
    (entry) => entry.view === preparation.view && entry.checkedUse === preparation.checkedUse,
  );

  if (!projection)
    return routeFault("An actual Feed projection has no matching current controller mirrors");

  return projection.mirrors;
}

function requiredRouteFeedMirror(
  preparation: NonNullable<ReturnType<typeof readActualFeedPreparation>>,
  field: RouteFeedMirrorField,
): object {
  const mirrors = routeFeedMirrors(preparation);
  const descriptor = Object.getOwnPropertyDescriptor(mirrors, field);

  if (
    !descriptor ||
    !Object.prototype.hasOwnProperty.call(descriptor, "value") ||
    (typeof descriptor.value !== "object" && typeof descriptor.value !== "function") ||
    descriptor.value === null
  )
    return routeFault("A required Feed mirror has no exact raw State identity");

  return descriptor.value as object;
}

function routeFeedRecipeRole(
  preparation: NonNullable<ReturnType<typeof readActualFeedPreparation>>,
  value: unknown,
): RouteFeedRecipeRole {
  const matches: RouteFeedRecipeRole[] = [];

  if (preparation.view === value) matches.push({ projection: "view" });

  for (const field of ["value", "pending", "error", "status", "project"] as const) {
    const descriptor = Object.getOwnPropertyDescriptor(preparation.view, field);

    if (
      descriptor &&
      Object.prototype.hasOwnProperty.call(descriptor, "value") &&
      descriptor.value === value
    )
      matches.push({ projection: "accessor", field });
  }

  if (preparation.baseGroup.backingSource === value) matches.push({ projection: "store" });

  const mirrors = routeFeedMirrors(preparation);

  for (const field of ["sourceCell", "projectedValue", "failure", "projectionFailure"] as const) {
    const descriptor = Object.getOwnPropertyDescriptor(mirrors, field);

    if (
      descriptor &&
      Object.prototype.hasOwnProperty.call(descriptor, "value") &&
      descriptor.value === value
    )
      matches.push({ projection: "mirror", field });
  }

  if (matches.length !== 1)
    return routeFault(
      "A required Feed value has no unique actual view, accessor, backing store or mirror role",
    );

  return matches[0]!;
}

function resolveRequiredRouteFeed(
  authority: RouteResumeDecodeAuthority,
  owner: Owner,
  ownerId: string,
  useId: string,
  componentId: string,
): NonNullable<ReturnType<typeof readActualFeedPreparation>> {
  if (authority.owners.get(ownerId) !== owner || owner.identity !== ownerId)
    return routeFault("A required Feed recipe changed its actual Owner");

  const source = resolveActualResumeSource(owner, useId, componentId, "feed");

  if (
    !source.feed ||
    source.owner !== owner ||
    source.use.id !== useId ||
    source.use.component !== componentId ||
    source.use.kind !== "feed"
  )
    return routeFault("A required Feed recipe lost its checked source use");

  const preparation = readActualFeedPreparation(owner, source.actual, source.use);

  if (
    !preparation ||
    preparation.facts.owner !== owner ||
    preparation.checkedUse !== source.use ||
    preparation.view !== source.actual
  )
    return routeFault("A required Feed recipe lost its current actual Data receipt");

  return preparation;
}

function routeFeedRecipeValue(
  preparation: NonNullable<ReturnType<typeof readActualFeedPreparation>>,
  projection: unknown,
  field: unknown,
): unknown {
  if (projection === "view") return preparation.view;

  if (projection === "accessor") {
    if (!["value", "pending", "error", "status", "project"].includes(String(field)))
      return routeFault("A required Feed accessor recipe has an unsupported field");

    const descriptor = Object.getOwnPropertyDescriptor(preparation.view, String(field));

    if (!descriptor || !Object.prototype.hasOwnProperty.call(descriptor, "value"))
      return routeFault("A required Feed accessor is not an own data property");

    return descriptor.value;
  }

  if (projection === "store") {
    if (!preparation.baseGroup.backingSource)
      return routeFault("A required Feed store has no exact backing source");

    return preparation.baseGroup.backingSource;
  }

  if (projection === "mirror") {
    if (!["sourceCell", "projectedValue", "failure", "projectionFailure"].includes(String(field)))
      return routeFault("A required Feed mirror recipe has an unsupported field");

    return requiredRouteFeedMirror(preparation, field as RouteFeedMirrorField);
  }

  return routeFault("A required Feed recipe has an unsupported projection role");
}

/** @internal Keep route recipes and ordinary object identities in one response session. */
export function createRouteResumeGraphEncoderSession(
  root: RouteResumeGraphRootV1,
  context: RuntimeContext,
  query: RouteQueryAuthority,
): RouteResumeGraphEncoderSession {
  type SourceSlotRegistration = { readonly slot: unknown; readonly sourceImageId: string };
  type ReactiveRecipeSource = SourceSlotRegistration & { readonly readable: object };
  let inputs = new Map(root.mappedInputs.map((input) => [input.id, input]));
  let sourceSlots = new Map<object, SourceSlotRegistration>();
  let recipeSourceSlots = new Map<object, ReactiveRecipeSource>();
  let nextSourceImageSequence = 0;
  const issueSourceImageId = (): string => {
    if (!Number.isSafeInteger(nextSourceImageSequence))
      return routeFault("The route source image identity space is exhausted");

    const sequence = nextSourceImageSequence++;

    return JSON.stringify(["hesperia:route-source-image", root.responseIdentity, sequence]);
  };
  const page = root.routeNodes.find(
    (node) => node.role === "page" && node.routeNodeId === query.routeNodeId,
  );
  const pageInputs = root.mappedInputs.find((input) => input.ownerId === query.ownerId);
  const mappedPageReader = Boolean(
    page?.contentOwnerId === query.ownerId &&
    pageInputs &&
    pageInputs.componentId === page.componentId &&
    pageInputs.transfer.slots.find((slot) => slot.name === "queryParams")?.value === query.read,
  );
  const structuralPageReader = Boolean(page && page.ownerId === query.ownerId);
  const lastRole = root.routeNodes[root.routeNodes.length - 1];
  const selectedDeclaredErrorRole = Boolean(
    !page &&
    root.routeHost.activeRole === "error" &&
    query.routeNodeId === root.request.routeId &&
    query.ownerId === root.routeHost.ownerId &&
    lastRole?.role === "error" &&
    !lastRole.contentOwnerId &&
    lastRole.errorBoundaryOwnerId &&
    routeNodeIsAncestorOrSelf(lastRole.routeNodeId, root.request.routeId) &&
    !root.instances.some((instance) => instance.role === "page"),
  );
  const selectedLayoutPrefixError = Boolean(
    !page &&
    root.routeHost.activeRole === "error" &&
    query.ownerId === root.routeHost.ownerId &&
    lastRole?.role === "layout" &&
    !lastRole.contentOwnerId &&
    lastRole.errorBoundaryOwnerId,
  );

  if (
    !mappedPageReader &&
    !structuralPageReader &&
    !selectedDeclaredErrorRole &&
    !selectedLayoutPrefixError
  )
    return routeFault("The live query reader is not bound to the actual progressive route role");

  if (inputs.size !== root.mappedInputs.length)
    return routeFault("Duplicate complete input mapping identity");

  const validateInputs = (
    records: readonly RouteMappedInputsRecordV1[],
    target: Map<string, RouteMappedInputsRecordV1> = inputs,
  ): void => {
    for (const input of records) {
      const existing = target.get(input.id);

      if (existing) {
        if (existing !== input)
          return routeFault(
            "A progressive route input mapping was recaptured after its first frame",
          );

        continue;
      }

      if (
        input.responseIdentity !== root.responseIdentity ||
        typeof input.id !== "string" ||
        !input.id ||
        typeof input.ownerId !== "string" ||
        !input.ownerId ||
        typeof input.componentId !== "string" ||
        !input.componentId ||
        input.transfer.type !== "container"
      )
        return routeFault("A progressive route input has no actual response-scoped mapping");

      target.set(input.id, input);
    }

    for (const input of records)
      for (const slot of input.transfer.slots)
        if (slot.schema.kind === "callback" && slot.value !== undefined)
          throw new RenderFault(
            "resume-callable-prop",
            "A callback prop requires an admitted compiler-qualified closure recipe",
          );
  };

  const graph = createResumeGraphEncoderSessionWithRecipes<RouteResumeObjectV1>(
    context,
    (value): RouteResumeObjectV1 | undefined => {
      const source = readActualResumeSource(context, value);

      if (source?.feed) {
        const preparation = readActualFeedPreparation(source.owner, source.actual, source.use);
        const nativeSlot = sourceSlots.get(source.actual);

        if (
          !preparation ||
          !sourceSlots.has(source.actual) ||
          nativeSlot === undefined ||
          source.owner.context !== context ||
          source.use.kind !== "feed" ||
          !source.use.id ||
          typeof source.use.component !== "string" ||
          !source.use.component ||
          preparation.facts.owner !== source.owner ||
          preparation.checkedUse !== source.use ||
          preparation.view !== source.actual
        )
          return routeFault(
            "A required Feed has no current actual Data receipt, checked use and native source slot",
          );

        const role = routeFeedRecipeRole(preparation, value);

        return {
          type: "route-recipe",
          recipe: "required-feed-source",
          responseIdentity: root.responseIdentity,
          ownerId: source.owner.identity,
          useId: source.use.id,
          componentId: source.use.component,
          kind: "feed",
          ...role,
        };
      }

      if (source?.reactive) {
        const readable = source.reactive.construction.source;
        const registered = sourceSlots.get(readable);
        const retained = recipeSourceSlots.get(value);
        const selected = retained ?? (registered ? { ...registered, readable } : undefined);

        if (
          !selected ||
          selected.readable !== readable ||
          typeof selected.slot !== "string" ||
          !selected.slot ||
          typeof selected.sourceImageId !== "string" ||
          !selected.sourceImageId ||
          !source.use.component ||
          (source.use.kind !== "state" && source.use.kind !== "derived")
        )
          return routeFault(
            "A required source has no actual native image and checked reactive construction",
          );

        if (!retained) recipeSourceSlots.set(value, selected);

        return {
          type: "route-recipe",
          recipe: "required-reactive-source",
          responseIdentity: root.responseIdentity,
          ownerId: source.owner.identity,
          useId: source.use.id,
          componentId: source.use.component,
          kind: source.use.kind,
          projection:
            value === source.actual
              ? "accessor"
              : value === source.reactive.source
                ? "native"
                : routeFault("A required reactive recipe lost its exact source projection"),
          slot: selected.slot,
          sourceImageId: selected.sourceImageId,
        };
      }

      if (source?.query) {
        const query = readActualQueryPreparationInContext(context, value);
        const actual = readActualQueryPreparation(source.owner, source.actual);
        const row = sourceSlots.get(source.actual);

        if (!query || !actual || !row || query.owner !== source.owner || query.view !== actual.view)
          return routeFault("A query recipe has no actual native correspondence and Data source");

        if (value === query.view)
          return {
            type: "route-recipe",
            recipe: "required-query-source",
            responseIdentity: root.responseIdentity,
            ownerId: source.owner.identity,
            useId: source.use.id,
            ...(source.use.component === undefined ? {} : { componentId: source.use.component }),
            projection: "view",
          };

        const alias = query.awaitAlias;

        if (
          !alias ||
          alias.accessor !== value ||
          alias.owner.context !== context ||
          typeof alias.id !== "number" ||
          !Number.isSafeInteger(alias.id) ||
          alias.id < 0
        )
          return routeFault("An awaited query recipe has no genuine consumer wait alias");

        alias.owner.assertActive();

        return {
          type: "route-recipe",
          recipe: "required-query-source",
          responseIdentity: root.responseIdentity,
          ownerId: source.owner.identity,
          useId: source.use.id,
          ...(source.use.component === undefined ? {} : { componentId: source.use.component }),
          projection: "accessor",
          consumerOwnerId: alias.owner.identity,
          aliasId: alias.id,
        };
      }

      const origin = recordedMappedPropsOrigin(value);

      if (origin) {
        const source = inputs.get(origin.mapping.id);

        if (
          !source ||
          origin.mapping.owner.context !== context ||
          origin.mapping.owner.identity !== source.ownerId ||
          origin.mapping.componentId !== source.componentId
        )
          return routeFault("A mapped projection has no recorded source mapping in this response");

        if (
          origin.projection === "route-data-reader" &&
          (origin.slotName !== "routeData" ||
            typeof origin.routeNodeId !== "string" ||
            !origin.routeNodeId)
        )
          return routeFault("A routeData reader has no exact mapped key origin");

        return {
          type: "route-recipe",
          recipe: "mapped-props-projection",
          responseIdentity: root.responseIdentity,
          mappingId: source.id,
          componentId: source.componentId,
          ownerId: source.ownerId,
          projection: origin.projection,
          ...(origin.slotName === undefined ? {} : { slotName: origin.slotName }),
          ...(origin.routeNodeId === undefined ? {} : { routeNodeId: origin.routeNodeId }),
        };
      }

      if (value === query.read)
        return {
          type: "route-recipe",
          recipe: "active-route-query-reader",
          responseIdentity: root.responseIdentity,
          routeNodeId: query.routeNodeId,
          ownerId: query.ownerId,
          slot: "queryParams",
        };

      const search = recordedQuerySnapshot(value);

      if (search !== undefined)
        return {
          type: "route-recipe",
          recipe: "readonly-query-snapshot",
          responseIdentity: root.responseIdentity,
          routeNodeId: query.routeNodeId,
          search,
        };

      const binding = bindingResumeOrigin(value);

      if (binding) {
        if (binding.owner.context !== context)
          return routeFault("A binding belongs to another request lifetime");

        binding.owner.assertActive();
        return {
          type: "route-recipe",
          recipe: "owner-binding",
          responseIdentity: root.responseIdentity,
          ownerId: binding.owner.identity,
          optional: binding.optional,
        };
      }

      return undefined;
    },
  );

  validateInputs(root.mappedInputs);

  return {
    prepare(value, records = [], prepareTransfer) {
      const previous = inputs;
      const previousSourceSlots = sourceSlots;

      sourceSlots = new Map(previousSourceSlots);
      const stagedSourceSlots = sourceSlots;
      const staged = new Map(previous);

      validateInputs(records, staged);
      const sourceImageId = issueSourceImageId();
      const previousRecipeSourceSlots = recipeSourceSlots;

      recipeSourceSlots = new Map(previousRecipeSourceSlots);
      const stagedRecipeSourceSlots = recipeSourceSlots;

      inputs = staged;
      let prepared: ReturnType<ResumeGraphEncoderSession<RouteResumeObjectV1>["prepare"]>;
      let captureOpen = true;

      function registerSource(readable: object): PublishedRouteResumeSourceRegistration;
      function registerSource(readable: object, slot: unknown): void;
      function registerSource(
        ...registration: [readable: object] | [readable: object, slot: unknown]
      ): PublishedRouteResumeSourceRegistration | void {
        if (!captureOpen || inputs !== staged || sourceSlots !== stagedSourceSlots)
          return routeFault("A route source registration escaped its capture");

        const readable = registration[0];

        if (readable === null || (typeof readable !== "object" && typeof readable !== "function"))
          return routeFault("A route source registration has no actual source object");

        if (registration.length === 1) {
          const prior = previousSourceSlots.get(readable);

          return prior
            ? Object.freeze({
                present: true,
                source: readable,
                slot: prior.slot,
              })
            : Object.freeze({ present: false });
        }

        if (registration.length !== 2)
          return routeFault("A route source registration requires one or two arguments");

        const prior = stagedSourceSlots.get(readable);

        if (prior?.sourceImageId === sourceImageId && prior.slot !== registration[1])
          return routeFault("A route source received conflicting slots in one Native image");

        stagedSourceSlots.set(readable, { slot: registration[1], sourceImageId });
      }

      try {
        prepared = graph.prepare(
          value,
          prepareTransfer
            ? (encode) => {
                const transfer = prepareTransfer(encode, registerSource);
                const stagedImage = [...stagedSourceSlots.values()].some(
                  (entry) => entry.sourceImageId === sourceImageId,
                );

                if (transfer === undefined) {
                  if (stagedImage)
                    return routeFault("A route source slot has no same-capture transfer image");

                  return undefined;
                }

                if (typeof transfer !== "object" || transfer === null || Array.isArray(transfer))
                  return routeFault("A route source transfer has no own data record");

                if (Object.getOwnPropertyDescriptor(transfer, "sourceImageId") !== undefined)
                  return routeFault("A route source transfer already has an image identity");

                const identified = Object.create(Object.getPrototypeOf(transfer)) as Record<
                  string,
                  unknown
                >;

                for (const key of Reflect.ownKeys(transfer)) {
                  if (typeof key !== "string")
                    return routeFault("A route source transfer cannot contain symbol fields");

                  const field = Object.getOwnPropertyDescriptor(transfer, key);

                  if (!field || !("value" in field))
                    return routeFault("A route source transfer cannot contain accessor fields");

                  Object.defineProperty(identified, key, {
                    value: field.value,
                    enumerable: field.enumerable ?? false,
                    configurable: true,
                    writable: true,
                  });
                }

                Object.defineProperty(identified, "sourceImageId", {
                  value: sourceImageId,
                  enumerable: true,
                  configurable: true,
                  writable: true,
                });
                return identified;
              }
            : undefined,
        );
      } finally {
        captureOpen = false;
        inputs = previous;
        sourceSlots = previousSourceSlots;
        recipeSourceSlots = previousRecipeSourceSlots;
      }

      let resolved = false;
      const rawRecheck = prepared.recheck;
      const rawPublish = prepared.publish;
      const recheck = (): void => {
        if (resolved || inputs !== previous)
          return routeFault("A progressive route graph candidate was already resolved or replaced");

        inputs = staged;
        sourceSlots = stagedSourceSlots;
        recipeSourceSlots = stagedRecipeSourceSlots;

        try {
          rawRecheck();
        } finally {
          inputs = previous;
          sourceSlots = previousSourceSlots;
          recipeSourceSlots = previousRecipeSourceSlots;
        }
      };
      const publish = (): void => {
        rawPublish();
        inputs = staged;
        sourceSlots = stagedSourceSlots;
        recipeSourceSlots = stagedRecipeSourceSlots;
        resolved = true;
      };

      return {
        delta: prepared.delta,
        recheck,
        publish,
        commit() {
          recheck();
          publish();
        },
        discard() {
          if (resolved) return;
          prepared.discard();
          resolved = true;
        },
      };
    },
    registerInputs(records) {
      validateInputs(records);
    },
    append(value) {
      return graph.append(value);
    },
    seal() {
      return graph.seal();
    },
  };
}

/** @internal One capture traversal shares ordinary, mapped-input and binding identities. */
export function encodeRouteResumeGraph(
  root: RouteResumeGraphRootV1,
  context: RuntimeContext,
  query: RouteQueryAuthority,
): RouteResumeGraphV1 {
  const graph = createRouteResumeGraphEncoderSession(root, context, query);
  const encoded = graph.append(root);

  graph.seal();
  return { version: 1, root: encoded.root, objects: encoded.objects };
}
function object(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return routeFault("Invalid route resume record");

  return value as Record<string, unknown>;
}

function sequence(value: unknown): readonly unknown[] {
  if (!Array.isArray(value)) return routeFault("Invalid route resume sequence");

  return value;
}

function string(value: unknown): string {
  if (typeof value !== "string") return routeFault("Invalid route resume identity");

  return value;
}

function flag(value: unknown): boolean {
  if (typeof value !== "boolean") return routeFault("Invalid route resume flag");

  return value;
}

function exact(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
): void {
  if (
    required.some((key) => !Object.prototype.hasOwnProperty.call(value, key)) ||
    Object.keys(value).some((key) => !required.includes(key) && !optional.includes(key))
  )
    return routeFault("Unexpected or missing route carrier fields");
}

interface RouteResumeCarrierPreflightExpected {
  readonly buildIdentity: string;
  readonly renderIdentity: string;
  readonly maxBoundaryCount: number;
  readonly closureBindings: ClosedClosureBindingsV1;
}

function isStaticRouteResumeCapture(
  carrier: RouteResumeCarrierV3 | StaticRouteResumeCaptureV1,
): carrier is StaticRouteResumeCaptureV1 {
  return "kind" in carrier.request;
}

/** @internal Parse only closure-bound V3 before navigation invokes any authored loader. */
export function preflightRouteResumeCarrier(
  text: string,
  expected: RouteResumeCarrierPreflightExpected,
): RouteResumeCarrierV3 {
  const carrier = preflightRouteResumeCapture(text, expected);

  if (isStaticRouteResumeCapture(carrier))
    return routeFault("The dynamic route carrier cannot carry a static variant identity");

  return carrier;
}

/** @internal Parse a requestless static capture against one checked variant. */
export function preflightStaticRouteResumeCapture(
  text: string,
  expected: RouteResumeCarrierPreflightExpected & { readonly binding: StaticRouteResumeBindingV1 },
): StaticRouteResumeCaptureV1 {
  const carrier = preflightRouteResumeCapture(text, expected, expected.binding);

  if (!isStaticRouteResumeCapture(carrier))
    return routeFault("The requestless static carrier has no static variant identity");

  return carrier;
}

function preflightRouteResumeCapture(
  text: string,
  expected: RouteResumeCarrierPreflightExpected,
  staticBinding?: StaticRouteResumeBindingV1,
): RouteResumeCarrierV3 | StaticRouteResumeCaptureV1 {
  const expectedBindings = readClosedClosureBindingsV1(expected.closureBindings);

  if (!expectedBindings)
    return closureEvidenceFault("The selected deployment has invalid closure bindings");

  if (!Number.isSafeInteger(expected.maxBoundaryCount) || expected.maxBoundaryCount < 1)
    return routeFault("The complete route carrier has no valid captured async-boundary limit");

  let parsed: unknown;

  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return closureEvidenceFault("The route carrier cannot supply its required closure bindings");
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    return closureEvidenceFault(
      "The route carrier has no object containing its required closure bindings",
    );

  const carrier = parsed as Record<string, unknown>;
  const common = [
    "kind",
    "version",
    "responseIdentity",
    "buildIdentity",
    "renderIdentity",
    "request",
    "graph",
  ];

  if (carrier.version !== 3 || !Object.prototype.hasOwnProperty.call(carrier, "closureBindings"))
    return closureEvidenceFault("The route carrier is missing its required closure-bound version");

  const suppliedBindings = readClosedClosureBindingsV1(carrier.closureBindings);

  if (!suppliedBindings || !sameClosedClosureBindings(suppliedBindings, expectedBindings))
    return closureEvidenceFault(
      "The route carrier does not match the selected target closure bindings",
    );

  exact(carrier, [...common, "asyncBoundaries", "errorBoundaries", "closureBindings"]);

  if (carrier.kind !== "hesperia-route-adoption")
    return routeFault("The carrier does not match the admitted build and render identity");

  const responseIdentity = string(carrier.responseIdentity);

  if (
    !responseIdentity ||
    carrier.buildIdentity !== expected.buildIdentity ||
    carrier.renderIdentity !== expected.renderIdentity
  )
    return routeFault("The carrier does not match the admitted build and render identity");

  const request = object(carrier.request);
  let staticIdentity: StaticRouteResumeIdentityV1 | undefined;

  if (staticBinding)
    staticIdentity = readStaticRouteResumeIdentity(request, expected, staticBinding);
  else {
    exact(request, ["href", "mountPath", "routeId", "params", "querySearch"]);

    for (const key of ["href", "mountPath", "routeId", "querySearch"]) string(request[key]);

    for (const value of Object.values(object(request.params))) {
      if (typeof value === "string") continue;

      if (!Array.isArray(value) || !value.every((item) => typeof item === "string"))
        return routeFault("Invalid route parameter wire value");
    }
  }

  const graph = object(carrier.graph);

  exact(graph, ["version", "root", "objects"], ["requiredTransfer"]);

  if (graph.version !== 1) return routeFault("Unsupported route graph version");

  const entries = sequence(graph.objects);
  const wireValue = (value: unknown): void => {
    if (value === null || typeof value === "string" || typeof value === "boolean") return;

    if (typeof value === "number") {
      if (!Number.isFinite(value) || Object.is(value, -0))
        return routeFault("Invalid ordinary wire number");

      return;
    }

    const tagged = object(value);

    if (tagged.type === "undefined") {
      exact(tagged, ["type"]);

      return;
    }

    exact(tagged, ["type", "value"]);

    if (tagged.type === "reference") {
      if (
        typeof tagged.value !== "number" ||
        !Number.isSafeInteger(tagged.value) ||
        tagged.value < 0 ||
        tagged.value >= entries.length
      )
        return routeFault("Invalid route graph reference index");
    } else if (tagged.type === "number") {
      if (!["NaN", "Infinity", "-Infinity", "-0"].includes(string(tagged.value)))
        return routeFault("Invalid tagged wire number");
    } else if (tagged.type === "bigint") {
      if (!/^(?:0|-?[1-9]\d*)$/.test(string(tagged.value)))
        return routeFault("Invalid wire bigint");
    } else return routeFault("Unsupported route graph value tag");
  };
  const integer = (value: unknown): void => {
    if (
      typeof value !== "number" ||
      !Number.isSafeInteger(value) ||
      value < 0 ||
      value > 0xffffffff
    )
      return routeFault("Invalid wire array length");
  };

  wireValue(graph.root);

  for (const input of entries) {
    const entry = object(input);
    const ordinary = ["object", "array", "date", "map", "set"].includes(string(entry.type));

    if (ordinary) {
      const extra =
        entry.type === "object"
          ? ["nullPrototype"]
          : entry.type === "array"
            ? ["length", "lengthWritable"]
            : entry.type === "date"
              ? ["value"]
              : entry.type === "map"
                ? ["entries"]
                : ["values"];

      exact(entry, ["type", "properties", "extensible", ...extra]);
      flag(entry.extensible);

      const keys = new Set<string>();

      for (const value of sequence(entry.properties)) {
        const property = object(value);

        exact(property, ["key", "value", "enumerable", "configurable", "writable"]);

        const key = string(property.key);

        if (keys.has(key)) return routeFault("Duplicate wire property");

        keys.add(key);
        wireValue(property.value);
        flag(property.enumerable);
        flag(property.configurable);
        flag(property.writable);
      }

      if (entry.type === "object") flag(entry.nullPrototype);
      else if (entry.type === "array") {
        integer(entry.length);
        flag(entry.lengthWritable);
      } else if (entry.type === "date") wireValue(entry.value);
      else if (entry.type === "set") {
        for (const value of sequence(entry.values)) wireValue(value);
      } else {
        for (const pair of sequence(entry.entries)) {
          const values = sequence(pair);

          if (values.length !== 2) return routeFault("Invalid wire Map entry");

          wireValue(values[0]);
          wireValue(values[1]);
        }
      }

      continue;
    }

    if (entry.type === "native-reference" || entry.type === "render-reference") {
      exact(
        entry,
        entry.type === "native-reference"
          ? ["type", "response", "owner", "kind", "key"]
          : ["type", "response", "owner", "slot", "output"],
        entry.type === "native-reference" ? ["segments"] : [],
      );

      if (entry.response !== carrier.responseIdentity)
        return routeFault("Conflicting native response identity");

      const owner = string(entry.owner);

      if (entry.type === "native-reference") {
        const kind = string(entry.kind);

        if (!["element", "text", "child"].includes(kind))
          return routeFault("Invalid native wire kind");

        string(entry.key);
        readNativeRangeSegments(entry.segments, responseIdentity, owner, kind);
      } else {
        string(entry.slot);
        wireValue(entry.output);
      }

      continue;
    }

    if (entry.type !== "route-recipe" || entry.responseIdentity !== carrier.responseIdentity)
      return routeFault("Unsupported route graph object tag or response identity");

    const common = ["type", "recipe", "responseIdentity"];

    switch (entry.recipe) {
      case "required-query-source": {
        const accessor = entry.projection === "accessor";

        exact(entry, [
          ...common,
          "ownerId",
          "useId",
          "projection",
          ...(entry.componentId === undefined ? [] : ["componentId"]),
          ...(accessor ? ["consumerOwnerId", "aliasId"] : []),
        ]);
        string(entry.ownerId);
        string(entry.useId);
        if (entry.componentId !== undefined) string(entry.componentId);

        if (entry.projection !== "view" && !accessor)
          return routeFault("Invalid required-query wire projection");

        if (accessor) {
          string(entry.consumerOwnerId);

          if (
            typeof entry.aliasId !== "number" ||
            !Number.isSafeInteger(entry.aliasId) ||
            entry.aliasId < 0
          )
            return routeFault("Invalid required-query consumer alias");
        }

        break;
      }
      case "required-reactive-source":
        exact(entry, [
          ...common,
          "ownerId",
          "useId",
          "componentId",
          "kind",
          "projection",
          "slot",
          "sourceImageId",
        ]);
        string(entry.ownerId);
        string(entry.useId);
        string(entry.componentId);

        if (entry.kind !== "state" && entry.kind !== "derived")
          return routeFault("Invalid required-reactive wire kind");

        if (entry.projection !== "accessor" && entry.projection !== "native")
          return routeFault("Invalid required-reactive wire projection");

        if (!string(entry.slot) || !isRouteSourceImageId(entry.sourceImageId, responseIdentity))
          return routeFault("Invalid required-reactive Native image coordinate");

        break;
      case "required-feed-source": {
        const accessor = entry.projection === "accessor";
        const mirror = entry.projection === "mirror";

        exact(entry, [
          ...common,
          "ownerId",
          "useId",
          "componentId",
          "kind",
          "projection",
          ...(accessor || mirror ? ["field"] : []),
        ]);
        const ownerId = string(entry.ownerId);
        const useId = string(entry.useId);
        const componentId = string(entry.componentId);
        const accessorField = ["value", "pending", "error", "status", "project"].includes(
          String(entry.field),
        );
        const mirrorField = [
          "sourceCell",
          "projectedValue",
          "failure",
          "projectionFailure",
        ].includes(String(entry.field));

        if (
          !ownerId ||
          !useId ||
          !componentId ||
          entry.kind !== "feed" ||
          !["view", "accessor", "store", "mirror"].includes(string(entry.projection)) ||
          (accessor && !accessorField) ||
          (mirror && !mirrorField) ||
          (!accessor && !mirror && Object.prototype.hasOwnProperty.call(entry, "field"))
        )
          return routeFault("Invalid required-feed wire role or field");

        break;
      }
      case "mapped-props-projection":
        string(entry.mappingId);
        string(entry.componentId);
        string(entry.ownerId);

        if (entry.projection === "container")
          exact(entry, [...common, "mappingId", "componentId", "ownerId", "projection"]);
        else if (entry.projection === "slot") {
          exact(entry, [
            ...common,
            "mappingId",
            "componentId",
            "ownerId",
            "projection",
            "slotName",
          ]);
          string(entry.slotName);
        } else if (entry.projection === "route-data-reader") {
          exact(entry, [
            ...common,
            "mappingId",
            "componentId",
            "ownerId",
            "projection",
            "slotName",
            "routeNodeId",
          ]);
          if (entry.slotName !== "routeData") return routeFault("Invalid routeData reader slot");
          string(entry.routeNodeId);
        } else return routeFault("Invalid projection wire kind");

        break;
      case "active-route-query-reader":
        exact(entry, [...common, "routeNodeId", "ownerId", "slot"]);
        string(entry.routeNodeId);
        string(entry.ownerId);

        if (entry.slot !== "queryParams") return routeFault("Invalid live query wire slot");

        break;
      case "readonly-query-snapshot":
        exact(entry, [...common, "routeNodeId", "search"]);
        string(entry.routeNodeId);
        string(entry.search);

        break;
      case "owner-binding":
        exact(entry, [...common, "ownerId", "optional"]);
        string(entry.ownerId);
        flag(entry.optional);

        break;
      case "qualified-behavior":
        exact(entry, [
          ...common,
          "ownerId",
          "componentId",
          "moduleId",
          "exportName",
          "closureIdentity",
        ]);

        for (const key of ["ownerId", "componentId", "moduleId", "exportName", "closureIdentity"])
          string(entry[key]);

        break;
      default:
        return routeFault("Unsupported route recipe wire kind");
    }
  }

  const asyncBoundaries = sequence(carrier.asyncBoundaries).map(
    (value): AsyncBoundaryHostRecordV1 => {
      const entry = object(value);

      exact(entry, ["boundary", "parentOwnerId", "loadingOwnerId", "contentOwnerId", "selected"]);
      const boundary = object(entry.boundary);

      exact(boundary, ["ownerId", "slot", "key"]);
      const ownerId = string(boundary.ownerId);
      const slot = string(boundary.slot);
      const key = string(boundary.key);
      const parentOwnerId = string(entry.parentOwnerId);
      const loadingOwnerId = string(entry.loadingOwnerId);
      const contentOwnerId = string(entry.contentOwnerId);

      if (
        !ownerId ||
        !slot.startsWith("async:") ||
        !key ||
        !parentOwnerId ||
        !loadingOwnerId ||
        !contentOwnerId ||
        (entry.selected !== "loading" && entry.selected !== "content")
      )
        return routeFault("Invalid complete async-boundary host identity or selected state");

      return {
        boundary: { ownerId, slot, key },
        parentOwnerId,
        loadingOwnerId,
        contentOwnerId,
        selected: entry.selected,
      };
    },
  );

  if (
    new Set(
      asyncBoundaries.map((entry) =>
        JSON.stringify([entry.boundary.ownerId, entry.boundary.slot, entry.boundary.key]),
      ),
    ).size !== asyncBoundaries.length
  )
    return routeFault("A complete route carrier repeats an async-boundary identity");

  if (asyncBoundaries.length > expected.maxBoundaryCount)
    return routeFault("The complete route carrier exceeded its captured async-boundary limit");

  const errorBoundaries = sequence(carrier.errorBoundaries).map(
    (value): ProgressiveErrorBoundarySelectionV1 => {
      const entry = object(value);
      const boundary = object(entry.boundary);

      exact(boundary, ["ownerId", "slot", "key"]);
      const ownerId = string(boundary.ownerId);
      const slot = string(boundary.slot);
      const key = string(boundary.key);

      if (!ownerId || !slot || !key)
        return routeFault("Invalid complete error-boundary range identity");

      if (entry.kind === "content") {
        exact(entry, ["boundary", "kind", "contentOwnerId"]);
        const contentOwnerId = string(entry.contentOwnerId);

        if (!contentOwnerId) return routeFault("Invalid complete error-boundary content Owner");
        return { boundary: { ownerId, slot, key }, kind: "content", contentOwnerId };
      }

      if (entry.kind === "error") {
        exact(entry, ["boundary", "kind", "viewOwnerId"]);
        const viewOwnerId = string(entry.viewOwnerId);

        if (!viewOwnerId) return routeFault("Invalid complete error-boundary view Owner");
        return { boundary: { ownerId, slot, key }, kind: "error", viewOwnerId };
      }

      return routeFault("Invalid complete selected error-boundary state");
    },
  );

  if (
    new Set(
      errorBoundaries.map((entry) =>
        JSON.stringify([entry.boundary.ownerId, entry.boundary.slot, entry.boundary.key]),
      ),
    ).size !== errorBoundaries.length
  )
    return routeFault("A complete route carrier repeats an error-boundary identity");

  const closureBindings = readClosedClosureBindingsV1(carrier.closureBindings);

  if (!closureBindings || !sameClosedClosureBindings(closureBindings, expectedBindings))
    return closureEvidenceFault(
      "The route carrier does not match the selected target closure bindings",
    );

  const checked = {
    ...(parsed as RouteResumeCarrierV3),
    asyncBoundaries,
    errorBoundaries,
    closureBindings,
  };

  if (staticIdentity) {
    assertStaticGraphIdentity(
      checked.graph,
      checked.responseIdentity,
      checked.buildIdentity,
      checked.renderIdentity,
      staticIdentity,
    );

    return { ...checked, request: staticIdentity };
  }

  return checked;
}

const staticRouteResumeBindingFields = [
  "version",
  "variantId",
  "routeId",
  "pathname",
  "mountPath",
  "params",
  "data",
  "scope",
] as const;

function staticRouteResumeBindingFromRecord(
  rawBinding: Record<string, unknown>,
): StaticRouteResumeBindingV1 {
  const variantId = string(rawBinding.variantId);
  const routeId = string(rawBinding.routeId);
  const pathname = string(rawBinding.pathname);
  const mountPath = string(rawBinding.mountPath);
  const data = rawBinding.data;
  const rawParams = object(rawBinding.params);

  if (
    rawBinding.version !== 1 ||
    !/^[a-f0-9]{64}$/u.test(variantId) ||
    !routeId ||
    !pathname.startsWith("/") ||
    pathname.startsWith("//") ||
    pathname.includes("?") ||
    pathname.includes("#") ||
    !mountPath.startsWith("/") ||
    mountPath.startsWith("//") ||
    mountPath.includes("?") ||
    mountPath.includes("#") ||
    (data !== "none" && data !== "associated")
  )
    return routeFault("The static route binding is invalid");

  for (const value of Object.values(rawParams)) {
    if (typeof value === "string") continue;

    if (!Array.isArray(value) || !value.every((item) => typeof item === "string"))
      return routeFault("The static route binding has invalid parameters");
  }

  let scope: StaticRouteResumeBindingV1["scope"] = null;

  if (data === "associated") {
    const rawScope = object(rawBinding.scope);

    exact(rawScope, ["applicationId", "publicationId", "partitionId"]);
    scope = {
      applicationId: string(rawScope.applicationId),
      publicationId: string(rawScope.publicationId),
      partitionId: string(rawScope.partitionId),
    };

    if (!scope.applicationId || !scope.publicationId || !scope.partitionId)
      return routeFault("The static route binding has an incomplete Data scope");
  } else if (rawBinding.scope !== null) {
    return routeFault("A no-Data static route cannot carry a Data scope");
  }

  return {
    version: 1,
    variantId,
    routeId,
    pathname,
    mountPath,
    params: rawParams as RouteParams,
    data,
    scope,
  };
}

function sameStaticRouteResumeBinding(
  left: StaticRouteResumeBindingV1,
  right: StaticRouteResumeBindingV1,
): boolean {
  return (
    left.version === right.version &&
    left.variantId === right.variantId &&
    left.routeId === right.routeId &&
    left.pathname === right.pathname &&
    left.mountPath === right.mountPath &&
    sameParams(left.params, right.params) &&
    left.data === right.data &&
    (left.scope === null) === (right.scope === null) &&
    (left.scope === null ||
      (right.scope !== null &&
        left.scope.applicationId === right.scope.applicationId &&
        left.scope.publicationId === right.scope.publicationId &&
        left.scope.partitionId === right.scope.partitionId))
  );
}

function readStaticRouteResumeIdentity(
  rawIdentity: Record<string, unknown>,
  expected: RouteResumeCarrierPreflightExpected,
  selectedBinding: StaticRouteResumeBindingV1,
): StaticRouteResumeIdentityV1 {
  exact(rawIdentity, [
    "kind",
    ...staticRouteResumeBindingFields,
    "buildIdentity",
    "renderIdentity",
    "closureBindings",
  ]);

  if (rawIdentity.kind !== "static-variant")
    return routeFault("The route graph identity is not a static variant");

  const binding = staticRouteResumeBindingFromRecord(rawIdentity);
  const buildIdentity = string(rawIdentity.buildIdentity);
  const renderIdentity = string(rawIdentity.renderIdentity);
  const closureBindings = readClosedClosureBindingsV1(rawIdentity.closureBindings);

  if (
    !sameStaticRouteResumeBinding(binding, selectedBinding) ||
    buildIdentity !== expected.buildIdentity ||
    renderIdentity !== expected.renderIdentity ||
    !closureBindings ||
    !sameClosedClosureBindings(closureBindings, expected.closureBindings)
  )
    return routeFault(
      "The requestless static identity differs from its selected build and variant",
    );

  return { kind: "static-variant", ...binding, buildIdentity, renderIdentity, closureBindings };
}

function readStaticRouteResumeIdentityFromGraph(
  graph: RouteResumeGraphV1,
  value: unknown,
): StaticRouteResumeIdentityV1 {
  const metadata = wireMetadata(graph);
  const entry = metadata.record(value);

  if (entry.type !== "object") return routeFault("The graph root static identity is not an object");
  const fields = sequence(entry.properties).map(object);
  const expectedFields = [
    "kind",
    ...staticRouteResumeBindingFields,
    "buildIdentity",
    "renderIdentity",
    "closureBindings",
  ];
  const identityFieldNames = fields.map((field) => field.key);

  if (
    fields.length !== expectedFields.length ||
    new Set(identityFieldNames).size !== expectedFields.length ||
    fields.some((field) => typeof field.key !== "string" || !expectedFields.includes(field.key))
  )
    return routeFault("The graph root static identity has unknown or missing fields");

  const paramsValue = metadata.field(value, "params");
  const paramsRecord = metadata.record(paramsValue);

  if (paramsRecord.type !== "object")
    return routeFault("The graph root static params are not an object");

  const params: Record<string, string | readonly string[]> = Object.create(null);
  const paramsProperties = sequence(paramsRecord.properties);
  const paramsEntries = paramsProperties.map(object);

  if (
    new Set(paramsEntries.map((property) => property.key)).size !== paramsEntries.length ||
    paramsEntries.some((property) => typeof property.key !== "string")
  )
    return routeFault("The graph root static params contain an invalid key");

  for (const property of paramsEntries) {
    const name = string(property.key);
    const value = property.value;

    if (typeof value === "string") params[name] = value;
    else {
      const values = metadata.items(value).map((item) => string(item));

      params[name] = Object.freeze(values);
    }
  }

  let scope: StaticRouteResumeBindingV1["scope"] = null;
  const scopeValue = metadata.field(value, "scope");

  if (scopeValue !== null) {
    const scopeRecord = metadata.record(scopeValue);

    if (scopeRecord.type !== "object")
      return routeFault("The graph root Data scope is not an object");

    const scopeFields = sequence(scopeRecord.properties).map(object);

    if (
      scopeFields.length !== 3 ||
      new Set(scopeFields.map((field) => field.key)).size !== 3 ||
      scopeFields.some(
        (field) =>
          typeof field.key !== "string" ||
          !["applicationId", "publicationId", "partitionId"].includes(field.key),
      )
    )
      return routeFault("The graph root Data scope has unknown or missing fields");

    scope = {
      applicationId: string(metadata.field(scopeValue, "applicationId")),
      publicationId: string(metadata.field(scopeValue, "publicationId")),
      partitionId: string(metadata.field(scopeValue, "partitionId")),
    };
  }

  const closureValue = metadata.field(value, "closureBindings");
  const closureRecord = metadata.record(closureValue);

  if (closureRecord.type !== "object")
    return routeFault("The graph root closure pair is not an object");

  const closureFields = sequence(closureRecord.properties).map(object);

  if (
    closureFields.length !== 4 ||
    new Set(closureFields.map((field) => field.key)).size !== 4 ||
    closureFields.some(
      (field) =>
        typeof field.key !== "string" ||
        !["version", "buildIdentity", "serverClosure", "resumeClosure"].includes(field.key),
    )
  )
    return routeFault("The graph root closure pair has unknown or missing fields");

  const closureInput = {
    version: metadata.field(closureValue, "version"),
    buildIdentity: metadata.field(closureValue, "buildIdentity"),
    serverClosure: readStaticClosureBindingFromGraph(
      graph,
      metadata.field(closureValue, "serverClosure"),
    ),
    resumeClosure: readStaticClosureBindingFromGraph(
      graph,
      metadata.field(closureValue, "resumeClosure"),
    ),
  };
  const closureBindings = readClosedClosureBindingsV1(closureInput);

  if (!closureBindings) return routeFault("The graph root closure pair is invalid");

  const kind = metadata.field(value, "kind");
  const version = metadata.field(value, "version");
  const data = metadata.field(value, "data");

  if (kind !== "static-variant" || version !== 1 || (data !== "none" && data !== "associated"))
    return routeFault("The graph root static identity has an invalid discriminator");

  return {
    kind,
    version,
    variantId: string(metadata.field(value, "variantId")),
    routeId: string(metadata.field(value, "routeId")),
    pathname: string(metadata.field(value, "pathname")),
    mountPath: string(metadata.field(value, "mountPath")),
    params: params as RouteParams,
    data,
    scope,
    buildIdentity: string(metadata.field(value, "buildIdentity")),
    renderIdentity: string(metadata.field(value, "renderIdentity")),
    closureBindings,
  };
}

function readStaticClosureBindingFromGraph(graph: RouteResumeGraphV1, value: unknown): unknown {
  const metadata = wireMetadata(graph);
  const entry = metadata.record(value);

  if (entry.type !== "object") return routeFault("A graph root closure binding is not an object");
  const fields = sequence(entry.properties).map(object);
  const expected = ["version", "buildIdentity", "target", "evidenceRef", "resolverGraphDigest"];

  if (
    fields.length !== expected.length ||
    new Set(fields.map((field) => field.key)).size !== expected.length ||
    fields.some((field) => typeof field.key !== "string" || !expected.includes(field.key))
  )
    return routeFault("A graph root closure binding has unknown or missing fields");

  return {
    version: metadata.field(value, "version"),
    buildIdentity: metadata.field(value, "buildIdentity"),
    target: metadata.field(value, "target"),
    evidenceRef: metadata.field(value, "evidenceRef"),
    resolverGraphDigest: metadata.field(value, "resolverGraphDigest"),
  };
}

function assertStaticGraphIdentity(
  graph: RouteResumeGraphV1,
  responseIdentity: string,
  buildIdentity: string,
  renderIdentity: string,
  identity: StaticRouteResumeIdentityV1,
): void {
  const metadata = wireMetadata(graph);

  if (
    metadata.field(graph.root, "responseIdentity") !== responseIdentity ||
    metadata.field(graph.root, "buildIdentity") !== buildIdentity ||
    metadata.field(graph.root, "renderIdentity") !== renderIdentity
  )
    return routeFault("The graph root differs from its static carrier identities");

  const rootIdentity = readStaticRouteResumeIdentityFromGraph(
    graph,
    metadata.field(graph.root, "request"),
  );

  if (!sameStaticRouteResumeIdentity(rootIdentity, identity))
    return routeFault("The graph root static identity differs from its captured binding");
}

function assertStaticNoDataTransfer(
  binding: StaticRouteResumeBindingV1,
  route: StaticRouteResumeCaptureV1 | RouteResumeCarrierV3,
): void {
  if (
    binding.data === "none" &&
    route.graph.objects.some(
      (entry) =>
        entry.type === "route-recipe" &&
        (entry.recipe === "required-query-source" || entry.recipe === "required-feed-source"),
    )
  )
    return routeFault("A no-Data static carrier requires Data source transfer");
}

/** Check both legacy requestful and current requestless static document carriers. @internal */
export function preflightStaticRouteResumeCarrier(
  text: string,
  expected: RouteResumeCarrierPreflightExpected & { readonly binding: StaticRouteResumeBindingV1 },
): StaticRouteResumeCarrier {
  let parsed: unknown;

  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return routeFault("The static route carrier is not valid JSON");
  }

  const carrier = object(parsed);

  if (carrier.kind !== "hesperia-static-route-adoption")
    return routeFault("The static route carrier has an unsupported identity");

  if (carrier.version !== 1 && carrier.version !== 2)
    return routeFault("The static route carrier has an unsupported identity");

  exact(carrier, ["kind", "version", "binding", "route"]);

  const binding = readStaticRouteResumeBinding(carrier.binding, expected.binding);
  const routeText = JSON.stringify(carrier.route, (_key, value: unknown) => {
    if (typeof value === "number" && (!Number.isFinite(value) || Object.is(value, -0)))
      return routeFault("The static route carrier contains a noncanonical number");

    return value;
  });

  if (routeText === undefined) return routeFault("The static route carrier has no captured route");

  if (carrier.version === 1) {
    const route = preflightRouteResumeCarrier(routeText, expected);

    assertStaticNoDataTransfer(binding, route);

    let generationURL: URL;

    try {
      generationURL = new URL(route.request.href, "https://hesperia.invalid");
    } catch {
      return routeFault("The static generation path is invalid");
    }

    if (
      generationURL.origin !== "https://hesperia.invalid" ||
      generationURL.pathname !== binding.pathname ||
      generationURL.search !== route.request.querySearch ||
      generationURL.hash !== "" ||
      route.request.mountPath !== binding.mountPath ||
      route.request.routeId !== binding.routeId ||
      !sameParams(route.request.params, binding.params)
    )
      return routeFault("The static route capture differs from its generated variant");

    return { kind: "hesperia-static-route-adoption", version: 1, binding, route };
  }

  if (carrier.version !== 2)
    return routeFault("The static route carrier has an unsupported identity");

  const route = preflightStaticRouteResumeCapture(routeText, { ...expected, binding });

  assertStaticNoDataTransfer(binding, route);

  return { kind: "hesperia-static-route-adoption", version: 2, binding, route };
}

function readStaticRouteResumeBinding(
  value: unknown,
  expected: StaticRouteResumeBindingV1,
): StaticRouteResumeBindingV1 {
  const rawBinding = object(value);

  exact(rawBinding, staticRouteResumeBindingFields);
  const binding = staticRouteResumeBindingFromRecord(rawBinding);

  if (!sameStaticRouteResumeBinding(expected, binding))
    return routeFault("The static route binding differs from the generated variant");

  return binding;
}

/** Read only wire metadata; this does not allocate or decode the captured value graph. */
function wireMetadata(graph: RouteResumeGraphV1) {
  const entry = (value: unknown): Record<string, unknown> => {
    const reference = object(value);

    if (
      reference.type !== "reference" ||
      typeof reference.value !== "number" ||
      !Number.isSafeInteger(reference.value) ||
      reference.value < 0 ||
      reference.value >= graph.objects.length
    )
      return routeFault("Route metadata must reference its shared object table");

    return object(graph.objects[reference.value]);
  };
  const field = (value: unknown, key: string): unknown => {
    const target = entry(value);

    if (target.type !== "object" && target.type !== "array")
      return routeFault("Route metadata must use ordinary data records");

    const property = sequence(target.properties)
      .map(object)
      .find((property) => property.key === key);

    if (!property) return routeFault(`Missing route metadata field ${key}`);

    return property.value;
  };
  const items = (value: unknown): readonly unknown[] => {
    const target = entry(value);

    if (
      target.type !== "array" ||
      typeof target.length !== "number" ||
      !Number.isSafeInteger(target.length) ||
      target.length < 0
    )
      return routeFault("Invalid route metadata array");

    return Array.from({ length: target.length }, (_, index) => field(value, String(index)));
  };

  return { field, items, record: entry };
}

/** @internal Candidate owners are real lifetimes, allocated before any recipe is decoded. */
export function routeResumeOwnerRecords(graph: RouteResumeGraphV1): readonly {
  readonly owner: string;
  readonly parent: string | null;
  readonly ancestry: readonly string[];
  readonly componentId: string;
}[] {
  const { field, items } = wireMetadata(graph);

  return items(field(graph.root, "components")).map((component) => {
    const parent = field(component, "parent");

    return {
      owner: string(field(component, "owner")),
      parent: parent === null ? null : string(parent),
      ancestry: items(field(component, "ancestry")).map(string),
      componentId: string(field(component, "componentId")),
    };
  });
}

/** @internal Select the structural Page or genuine declared-error query Owner from a checked carrier. */
export function routeResumeStructuralQueryOwner(graph: RouteResumeGraphV1): string {
  const wire = wireMetadata(graph);
  const routeNodes = wire.items(wire.field(graph.root, "routeNodes"));
  const page = routeNodes.find((value) => string(wire.field(value, "role")) === "page");

  if (page) return string(wire.field(page, "ownerId"));

  const routeHost = wire.field(graph.root, "routeHost");

  if (
    string(wire.field(routeHost, "activeRole")) !== "error" ||
    string(wire.field(routeHost, "ownerId")) !== "route-host"
  )
    return routeFault("A complete route query has no structural Page or selected error role");

  const last = routeNodes.at(-1);
  const request = wire.field(graph.root, "request");
  const routeId = string(wire.field(request, "routeId"));
  const errorRouteId = last ? string(wire.field(last, "routeNodeId")) : "";
  const errorOwner = last ? wire.field(last, "errorBoundaryOwnerId") : undefined;

  if (
    last &&
    string(wire.field(last, "role")) === "error" &&
    typeof errorOwner === "string" &&
    wire.field(last, "contentOwnerId") === undefined &&
    routeNodeIsAncestorOrSelf(errorRouteId, routeId)
  )
    return string(wire.field(routeHost, "ownerId"));

  if (
    last &&
    string(wire.field(last, "role")) === "layout" &&
    typeof errorOwner === "string" &&
    wire.field(last, "contentOwnerId") === undefined
  )
    return string(wire.field(routeHost, "ownerId"));

  return routeFault("A complete route query has no genuine selected error role");
}

function resolveRouteRecipe(
  entry: Readonly<Record<string, unknown>>,
  authority: RouteResumeDecodeAuthority,
  mappings: RouteMappedInputsRestoreContext,
  sourceImages: ReadonlyMap<string, unknown>,
): unknown {
  if (entry.type !== "route-recipe" || entry.responseIdentity !== authority.responseIdentity)
    return routeFault("A route recipe belongs to another response");

  switch (entry.recipe) {
    case "required-feed-source": {
      const owner = authority.owners.get(string(entry.ownerId));

      if (!owner || entry.kind !== "feed")
        return routeFault("A required Feed recipe has no actual target Owner");

      const preparation = resolveRequiredRouteFeed(
        authority,
        owner,
        string(entry.ownerId),
        string(entry.useId),
        string(entry.componentId),
      );

      return routeFeedRecipeValue(preparation, entry.projection, entry.field);
    }
    case "required-query-source": {
      const owner = authority.owners.get(string(entry.ownerId));

      if (!owner || (entry.projection !== "view" && entry.projection !== "accessor"))
        return routeFault("A required query recipe has no actual target Owner and projection");

      const source = resolveActualResumeSource(
        owner,
        string(entry.useId),
        entry.componentId === undefined ? undefined : string(entry.componentId),
        "query",
      );

      if (entry.projection === "view") {
        const query = readActualQueryPreparation(owner, source.actual);

        if (!query || query.owner !== owner)
          return routeFault("A query projection has no exact passive Data view");

        return query.view;
      }

      const consumer = authority.owners.get(string(entry.consumerOwnerId));

      if (
        !consumer ||
        consumer.context !== owner.context ||
        typeof entry.aliasId !== "number" ||
        !Number.isSafeInteger(entry.aliasId) ||
        entry.aliasId < 0
      )
        return routeFault("An awaited query recipe has no actual consumer Owner and bounded alias");

      consumer.assertActive();

      return prepareResumeQueryAccessor(
        owner,
        source.actual,
        consumer,
        JSON.stringify([authority.responseIdentity, entry.aliasId]),
        entry.aliasId,
      );
    }
    case "required-reactive-source": {
      const owner = authority.owners.get(string(entry.ownerId));

      if (!owner || (entry.kind !== "state" && entry.kind !== "derived"))
        return routeFault("A required source recipe has no actual target Owner and kind");

      const sourceImageId = string(entry.sourceImageId);
      const sidecar = sourceImages.get(sourceImageId);

      if (!sidecar)
        return routeFault("A required reactive recipe has no retained exact source image");

      const source = resolveValidatedRouteReactiveSource(
        sidecar,
        owner,
        string(entry.slot),
        string(entry.useId),
        string(entry.componentId),
        entry.kind,
        sourceImageId,
      );

      if (entry.projection === "accessor") return source.actual;
      if (entry.projection === "native" && source.reactive) return source.reactive.source;
      return routeFault("A required source recipe has no exact reactive projection");
    }
    case "mapped-props-projection":
      if (entry.projection === "route-data-reader") {
        if (entry.slotName !== "routeData")
          return routeFault("A routeData reader recipe has another slot");

        return mappings.routeDataReader(
          string(entry.mappingId),
          string(entry.componentId),
          string(entry.ownerId),
          string(entry.routeNodeId),
        );
      }

      if (entry.projection !== "container" && entry.projection !== "slot")
        return routeFault("Invalid mapped projection kind");

      return mappings.project(
        string(entry.mappingId),
        string(entry.componentId),
        string(entry.ownerId),
        entry.projection === "slot" ? string(entry.slotName) : undefined,
      );
    case "active-route-query-reader":
      if (
        entry.routeNodeId !== authority.query.routeNodeId ||
        entry.ownerId !== authority.query.ownerId ||
        entry.slot !== "queryParams"
      )
        return routeFault("The query reader recipe does not match the pending route source");

      return authority.query.read;
    case "readonly-query-snapshot":
      if (entry.routeNodeId !== authority.query.routeNodeId)
        return routeFault("A query snapshot belongs to another route node");

      return readonlyQueryParams(string(entry.search));
    case "owner-binding": {
      const owner = authority.owners.get(string(entry.ownerId));

      if (!owner) return routeFault("A binding recipe has no recorded creating owner");
      return flag(entry.optional) ? createBinding(owner, true) : createBinding(owner, false);
    }
    case "qualified-behavior":
      return routeFault("Qualified callback closure restoration has no admitted executable proof");
    default:
      return routeFault("Unsupported route recipe");
  }
}

/** @internal Decode recipes once against the pending route's actual authorities. */
export function decodeRouteResumeGraph(
  graph: RouteResumeGraphV1,
  authority: RouteResumeDecodeAuthority,
  rendered: RenderReferenceResolver,
  defer = false,
): DecodedRouteResumeGraph {
  const mappings = createRouteMappedInputsRestoreContext(
    authority.responseIdentity,
    authority.owners,
  );
  const { field, items } = wireMetadata(graph);

  for (const input of items(field(graph.root, "mappedInputs"))) {
    const transfer = field(input, "transfer");

    if (field(transfer, "type") !== "container")
      return routeFault("A complete mapping requires a container transfer");

    mappings.allocate({
      id: string(field(input, "id")),
      responseIdentity: string(field(input, "responseIdentity")),
      componentId: string(field(input, "componentId")),
      ownerId: string(field(input, "ownerId")),
      slots: items(field(transfer, "slots")).map((slot) => {
        const schema = field(slot, "schema");
        const kind = string(field(schema, "kind"));

        if (!["value", "callback", "plain", "binding"].includes(kind))
          return routeFault("Invalid mapped slot kind");

        const value = field(slot, "value");

        return {
          name: string(field(slot, "name")),
          schema: { kind: kind as PropSchema["kind"], optional: flag(field(schema, "optional")) },
          present: flag(field(slot, "present")),
          defined: !(
            typeof value === "object" &&
            value !== null &&
            object(value).type === "undefined"
          ),
        };
      }),
    });
  }

  const arena = createProgressiveResumeGraphArenaV1(
    authority.responseIdentity,
    inspectProgressiveRouteRecipe,
  );
  const prepared = arena.prepare({
    version: graph.version,
    objectStart: 0,
    root: graph.root,
    objects: graph.objects,
    ...(graph.requiredTransfer === undefined ? {} : { requiredTransfer: graph.requiredTransfer }),
  });
  const materializer = createProgressiveRouteGraphMaterializer({
    responseIdentity: authority.responseIdentity,
    authority,
    mappings,
    owners: authority.owners,
    claimRoot: authority.root,
    rendered,
    requiredTransfer: prepared.requiredTransfer,
    assertCurrent() {
      authority.root.owner.assertActive();
    },
  });
  const root = (
    defer
      ? prepared.readOperands(graph.root, materializer)
      : prepared.materializeReachable(graph.root, materializer)
  ) as RouteResumeGraphRootV1;
  const pendingRoute = completePendingFilesystemRoute(root, authority);

  validateRouteRoot(root, authority, pendingRoute.mappingIds, authority.errorBoundaries ?? []);

  for (const input of root.mappedInputs) mappings.hydrate(input);

  for (const input of root.mappedInputs) {
    const owner = authority.owners.get(input.ownerId);
    const definition = authority.definitions.get(input.componentId);

    if (!owner || !definition)
      return routeFault("A complete input record has no actual component authority");

    mappings.validate(owner, definition, input.id);
  }

  authority.validateComposition(root);

  if (!defer) {
    mappings.finalize();
    prepared.commit();
  }

  return {
    ...(defer
      ? {
          finishPreparation() {
            if (prepared.materializeReachable(graph.root, materializer) !== root)
              return routeFault("A complete operand pass replaced its final route graph identity");
          },
          publication: {
            mappings,
            requiredTransfer: prepared.requiredTransfer,
            mappedStateWrites: [],
            recheck: prepared.recheck,
            publish: prepared.publish,
            decode(value: unknown) {
              return prepared.materializeReachable(value as ResumeValue, materializer);
            },
          },
          discard: prepared.discard,
        }
      : {}),
    root,
    mappings,
    pendingRouteMappings: pendingRoute.mappingIds,
    pendingRouteOwners: pendingRoute.ownerIds,
  };
}

function completePendingFilesystemRoute(
  root: RouteResumeGraphRootV1,
  authority: RouteResumeDecodeAuthority,
): { readonly mappingIds: ReadonlySet<string>; readonly ownerIds: ReadonlySet<string> } {
  const mappingIds = new Set<string>();
  const ownerIds = new Set<string>();

  for (const record of authority.asyncBoundaries ?? []) {
    if (record.boundary.slot !== "async:filesystem-loading" || record.selected !== "loading")
      continue;

    const matchingRoutes = root.routeNodes.filter(
      (route) => route.contentOwnerId === record.contentOwnerId,
    );

    if (matchingRoutes.length === 0) continue;

    if (matchingRoutes.length !== 1)
      return routeFault("A selected filesystem loading host matches multiple route roles");

    const route = matchingRoutes[0]!;
    const instances = root.instances.filter(
      (instance) =>
        instance.routeNodeId === route.routeNodeId && instance.ownerId === record.contentOwnerId,
    );
    const instance = instances[0];
    const input =
      instance?.mappedInputsId === undefined
        ? undefined
        : root.mappedInputs.find((entry) => entry.id === instance.mappedInputsId);
    const boundaryOwner = authority.owners.get(record.boundary.ownerId);
    const loadingOwner = authority.owners.get(record.loadingOwnerId);
    const contentOwner = authority.owners.get(record.contentOwnerId);

    if (
      !instance ||
      instances.length !== 1 ||
      instance.role !== route.role ||
      instance.componentId !== route.componentId ||
      instance.output.kind !== "component-output" ||
      instance.output.ownerId !== record.contentOwnerId ||
      instance.parentOutletId !== route.parentOutletId ||
      !instance.mappedInputsId ||
      !input ||
      input.ownerId !== record.contentOwnerId ||
      input.componentId !== instance.componentId ||
      root.components.some((component) => component.owner === record.contentOwnerId) ||
      !boundaryOwner ||
      boundaryOwner.parent?.identity !== record.parentOwnerId ||
      record.boundary.key !== resumeNodeKey(boundaryOwner, record.boundary.slot) ||
      !loadingOwner ||
      loadingOwner.parent !== boundaryOwner ||
      !contentOwner ||
      contentOwner.parent !== boundaryOwner ||
      instance.parentOwnerId !== record.boundary.ownerId ||
      ownerIds.has(record.contentOwnerId) ||
      mappingIds.has(instance.mappedInputsId)
    )
      return routeFault("A selected filesystem loading host has no exact pending route mapping");

    ownerIds.add(record.contentOwnerId);
    mappingIds.add(instance.mappedInputsId);
  }

  return { mappingIds, ownerIds };
}

function capturedRouteBoundaryFailure(
  root: Pick<RouteResumeGraphRootV1, "mappedInputs" | "components">,
  mappings: RouteMappedInputsRestoreContext,
  selection: Extract<ErrorBoundaryHostRecordV1, { readonly kind: "error" }>,
  definitions: ReadonlyMap<string, Component<unknown>>,
): { readonly present: true; readonly value: unknown } {
  const input = root.mappedInputs.find((entry) => entry.ownerId === selection.viewOwnerId);
  const ownerRecord = root.components.find((entry) => entry.owner === selection.viewOwnerId);
  const definition = input && definitions.get(input.componentId);

  if (
    !input ||
    !ownerRecord ||
    ownerRecord.componentId !== input.componentId ||
    !definition ||
    !input.transfer.slots.some((slot) => slot.name === "error" && slot.present)
  )
    return routeFault("A selected error view has no actual decoded error input mapping");

  const props = mappings.project(input.id, input.componentId, input.ownerId);

  if ((typeof props !== "object" && typeof props !== "function") || props === null)
    return routeFault("A selected error view has no decoded input object");

  const failure = Object.getOwnPropertyDescriptor(props, "error");

  if (!failure || !("value" in failure))
    return routeFault("A selected error view has no own decoded failure value");

  return Object.freeze({ present: true, value: failure.value });
}

export interface ProgressiveRouteVisibility {
  readonly visibleOutletIds: ReadonlySet<string>;
  readonly boundaryHosts: readonly ProgressiveBoundaryHostV1[];
}

function validateRouteRoot(
  root: RouteResumeGraphRootV1,
  authority: RouteResumeDecodeAuthority,
  pendingMappings: ReadonlySet<string> = new Set(),
  progressiveErrors: readonly ProgressiveErrorBoundarySelectionV1[] = [],
  progressiveVisibility?: ProgressiveRouteVisibility,
): void {
  if (
    root.kind !== "filesystem-route-adoption" ||
    root.responseIdentity !== authority.responseIdentity ||
    root.buildIdentity !== authority.buildIdentity ||
    root.renderIdentity !== authority.renderIdentity ||
    !sameRouteResumeCaptureIdentity(root.request, authority.request)
  )
    return routeFault("The decoded route does not match the admitted pending transaction");

  const inputs = new Map(root.mappedInputs.map((input) => [input.id, input]));

  if (
    inputs.size !== root.mappedInputs.length ||
    root.application.ownerId !== "root" ||
    root.application.parentOwnerId !== null ||
    root.application.role !== "application-shell" ||
    root.routeHost.ownerId !== "route-host" ||
    root.routeHost.parentOwnerId !== "root" ||
    authority.owners.get("route-host")?.parent !== authority.root.owner
  )
    return routeFault("Invalid root or RouteHost adoption provenance");

  const representedOwners = new Set<string>();

  for (const component of root.components) {
    const input = root.mappedInputs.find((input) => input.ownerId === component.owner);
    const owner = authority.owners.get(component.owner);

    if (
      !owner ||
      representedOwners.has(component.owner) ||
      !input ||
      input.componentId !== component.componentId ||
      owner.parent?.identity !== (component.parent ?? undefined)
    )
      return routeFault("A continuation has no unique complete input mapping");

    representedOwners.add(component.owner);
  }

  for (const input of root.mappedInputs)
    if (!representedOwners.has(input.ownerId) && !pendingMappings.has(input.id))
      return routeFault("An input mapping is not associated with a delivered or waiting component");

  const outlets = new Map(root.outlets.map((outlet) => [outlet.id, outlet]));

  if (
    outlets.size !== root.outlets.length ||
    !outlets.has(root.routeHost.rootOutletId) ||
    root.application.childOutletId !== root.routeHost.rootOutletId
  )
    return routeFault("The application and RouteHost do not share one root outlet");

  for (const outlet of root.outlets) {
    const owner = authority.owners.get(outlet.ownerId);

    if (
      (!owner || outlet.key !== resumeNodeKey(owner, outlet.occurrence)) &&
      !(
        progressiveVisibility &&
        !progressiveVisibility.visibleOutletIds.has(outlet.id) &&
        outletWithinProgressiveBoundary(root, outlet.id, progressiveVisibility.boundaryHosts)
      )
    )
      return routeFault("An outlet has conflicting range or owner authority");

    if (outlet.parentOutletId !== undefined && !outlets.has(outlet.parentOutletId))
      return routeFault("An outlet has conflicting range or owner authority");
  }

  for (const instance of [root.application, ...root.instances]) {
    const owner = authority.owners.get(instance.ownerId);
    const input =
      instance.mappedInputsId === undefined ? undefined : inputs.get(instance.mappedInputsId);

    const hidden = Boolean(
      progressiveVisibility &&
      instance.role !== "application-shell" &&
      instance.mappedInputsId === undefined &&
      !progressiveVisibility.visibleOutletIds.has(instance.parentOutletId) &&
      outletWithinProgressiveBoundary(
        root,
        instance.parentOutletId,
        progressiveVisibility.boundaryHosts,
      ),
    );

    if (hidden) {
      if (
        instance.output.kind === "component-output" &&
        instance.output.ownerId !== instance.ownerId
      )
        return routeFault("A hidden route instance points at another component output");

      if (instance.output.kind === "route-outlet" && !outlets.has(instance.output.outletId))
        return routeFault("A hidden route instance has no static child outlet authority");

      continue;
    }

    if (
      !owner ||
      owner.parent?.identity !== (instance.parentOwnerId ?? undefined) ||
      !input ||
      input.ownerId !== owner.identity ||
      input.componentId !== instance.componentId ||
      !authority.definitions.has(instance.componentId)
    )
      return routeFault("A route instance has conflicting owner, definition or input provenance");

    if (instance.output.kind === "component-output") {
      if (instance.output.ownerId !== instance.ownerId)
        return routeFault("An instance cannot adopt another component's output");
    } else if (instance.output.kind !== "route-outlet" || !outlets.has(instance.output.outletId))
      return routeFault("An instance output has no full recorded route range");
  }

  const routeNodeIds = new Set<string>();
  const routeOwnerIds = new Set<string>();
  const errorsByOwner = new Map(
    progressiveErrors.map((selection) => [selection.boundary.ownerId, selection]),
  );

  for (const route of root.routeNodes) {
    const roleOwner = authority.owners.get(route.ownerId);
    const parentOwner = authority.owners.get(route.parentOwnerId);
    const hidden = Boolean(
      progressiveVisibility &&
      !progressiveVisibility.visibleOutletIds.has(route.parentOutletId) &&
      outletWithinProgressiveBoundary(
        root,
        route.parentOutletId,
        progressiveVisibility.boundaryHosts,
      ),
    );

    if ((!roleOwner || !parentOwner || roleOwner.parent !== parentOwner) && hidden) {
      if (
        routeNodeIds.has(route.routeNodeId) ||
        routeOwnerIds.has(route.ownerId) ||
        !outlets.has(route.parentOutletId)
      )
        return routeFault(
          "A hidden route role has conflicting static identity or outlet authority",
        );

      routeNodeIds.add(route.routeNodeId);
      routeOwnerIds.add(route.ownerId);

      if (route.childOutletId && !outlets.has(route.childOutletId))
        return routeFault("A hidden route role names an unknown static child outlet");

      continue;
    }

    if (
      !roleOwner ||
      !parentOwner ||
      roleOwner.parent !== parentOwner ||
      routeNodeIds.has(route.routeNodeId) ||
      routeOwnerIds.has(route.ownerId) ||
      !outlets.has(route.parentOutletId)
    )
      return routeFault("A route role has conflicting structural Owner or outlet authority");

    routeNodeIds.add(route.routeNodeId);
    routeOwnerIds.add(route.ownerId);

    if (route.errorBoundaryOwnerId) {
      const errorOwner = authority.owners.get(route.errorBoundaryOwnerId);

      if (!errorOwner || errorOwner.parent !== roleOwner)
        return routeFault(
          "A route error range is not an actual child of its structural role Owner",
        );
    }

    if (route.contentOwnerId) {
      const contentOwner = authority.owners.get(route.contentOwnerId);

      if (
        !contentOwner ||
        !isOwnerWithin(contentOwner, roleOwner) ||
        (route.errorBoundaryOwnerId &&
          !isOwnerWithin(contentOwner, authority.owners.get(route.errorBoundaryOwnerId)!))
      )
        return routeFault("A route content Owner has another role or error-boundary ancestry");

      if (
        !root.instances.some(
          (instance) =>
            instance.routeNodeId === route.routeNodeId && instance.ownerId === route.contentOwnerId,
        )
      )
        return routeFault("A route content Owner has no actual route instance record");
    } else {
      const boundaryOwnerId = route.errorBoundaryOwnerId;
      const selected = boundaryOwnerId ? errorsByOwner.get(boundaryOwnerId) : undefined;
      const viewOwner =
        selected?.kind === "error" ? authority.owners.get(selected.viewOwnerId) : undefined;
      const errorOwner = boundaryOwnerId ? authority.owners.get(boundaryOwnerId) : undefined;

      if (
        !selected ||
        selected.kind !== "error" ||
        !viewOwner ||
        !errorOwner ||
        !isOwnerWithin(viewOwner, errorOwner)
      )
        return routeFault(
          "A structural route role without content has no actual selected error view",
        );

      if (
        root.instances.some((instance) => instance.routeNodeId === route.routeNodeId) ||
        root.mappedInputs.some((input) => input.ownerId === route.ownerId)
      )
        return routeFault(
          "A destroyed route content Owner cannot retain an instance or input mapping",
        );
    }

    if (route.childOutletId && !outlets.has(route.childOutletId))
      return routeFault("A route role names an unclaimed child outlet");
  }

  const page = root.routeNodes.find(
    (route) => route.role === "page" && route.routeNodeId === authority.query.routeNodeId,
  );

  if (progressiveVisibility && page) {
    if (authority.query.ownerId !== page.ownerId)
      return routeFault("The progressive query reader is not bound to its structural Page role");
  } else if (authority.errorBoundaries !== undefined && page) {
    if (authority.query.ownerId !== page.ownerId)
      return routeFault("The complete V2 query reader is not bound to its structural Page role");
  } else if (page?.contentOwnerId) {
    const queryInput = root.mappedInputs.find((input) => input.ownerId === authority.query.ownerId);

    if (
      authority.query.ownerId !== page.contentOwnerId ||
      !queryInput ||
      queryInput.transfer.slots.find((slot) => slot.name === "queryParams")?.value !==
        authority.query.read
    )
      return routeFault("The decoded Page does not retain the actual Router query reader");
  } else if (page && page.errorBoundaryOwnerId && authority.query.ownerId === page.ownerId) {
    const selected = errorsByOwner.get(page.errorBoundaryOwnerId);

    if (!selected || selected.kind !== "error")
      return routeFault("A failed Page query reader is not bound to its selected error range");
  } else if (
    !page &&
    root.routeHost.activeRole === "error" &&
    authority.query.ownerId === root.routeHost.ownerId
  ) {
    const last = root.routeNodes[root.routeNodes.length - 1];
    const selected = last?.errorBoundaryOwnerId
      ? errorsByOwner.get(last.errorBoundaryOwnerId)
      : undefined;
    const selectedDeclaredError =
      last?.role === "error" &&
      selected?.kind === "error" &&
      last.contentOwnerId === undefined &&
      authority.query.routeNodeId === authority.request.routeId &&
      routeNodeIsAncestorOrSelf(last.routeNodeId, authority.request.routeId);
    const selectedLayoutPrefixError =
      last?.role === "layout" && selected?.kind === "error" && last.contentOwnerId === undefined;

    if (
      (!selectedDeclaredError && !selectedLayoutPrefixError) ||
      root.instances.some((instance) => instance.role === "page")
    )
      return routeFault("A route-host query reader has no genuine selected error-role authority");
  } else {
    return routeFault(
      "The query reader is not bound to the actual route content or selected error prefix",
    );
  }
}

function sameParams(left: RouteParams, right: RouteParams): boolean {
  const keys = Object.keys(left);

  if (keys.length !== Object.keys(right).length) return false;

  return keys.every((key) => {
    if (!Object.prototype.hasOwnProperty.call(right, key)) return false;

    const a = left[key];
    const b = right[key];

    return Array.isArray(a)
      ? Array.isArray(b) && a.length === b.length && a.every((value, index) => value === b[index])
      : a === b;
  });
}
