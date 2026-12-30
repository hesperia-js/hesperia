import { subscribe } from "aeolia";
import type { Graph, QueryStore } from "aeolia";
import {
  frameworkAwaitRegistration,
  markFrameworkQueryFresh,
  registerFrameworkAwaitable,
} from "../data/protocol.ts";
import {
  bindNativeChildSourceOwner,
  instantiateComponent,
  prepareComponent,
  type CallerProps,
  type Component,
} from "./components.ts";
import {
  append as appendDOMOutput,
  claimedRangeOutput,
  deferNativeTableBoundaryReset,
  nativeLayoutContentsForOutput,
  moveNativeLayoutContents,
  withNativeLayoutMoveFrame,
  nativeLayoutRangeFor,
  nativeLayoutSegmentsForOutput,
  publishNativeLayoutRange,
  registerNativeLayoutRange,
  replaceNativeLayoutRange,
  type NativeDOMSegment,
  type Rendered,
} from "./dom.ts";
import { reachableServerProgressiveBoundaries, resumeNodeKey, serverChild } from "./host.ts";
import {
  disposeOwnerSyncPreservingFailure,
  Owner,
  ownerCreationDocument,
  registerOwnerResourceLifecycle,
  RenderFault,
  reportFault,
  runComponentBody,
  runCleanup,
  runRenderContext,
  isScheduledRender,
  developmentOwnerRetentionFor,
  ResetRenderSuspension,
  type AsyncBoundaryHost,
  type FaultReportResult,
  type QueryReadKind,
} from "./owner.ts";
import {
  beginDevelopmentMemberAcquisition,
  beginDevelopmentResourceRelease,
  completeDevelopmentSynchronousResourceRelease,
  failDevelopmentSynchronousAcquisition,
  failDevelopmentSynchronousResourceRelease,
  beginDevelopmentIteratorStep,
  observeDevelopmentIteratorStep,
  completeDevelopmentIteratorCaptureAfterThrow,
  observeDevelopmentAcquisition,
  readCurrentDevelopmentOwnerExecutionOrigin,
  recordDevelopmentObservationDebt,
  recordDevelopmentSynchronousAcquisition,
  type DevelopmentAcquisition,
  type DevelopmentAcquisitionKind,
  type DevelopmentIteratorStep,
  type DevelopmentResourceRelease,
} from "./development-retention.ts";
import { retainServerOriginalWork, serverProgressiveControllerFor } from "./progressive-server.ts";
import { claimAsyncBoundary, type AsyncBoundaryClaimV1 } from "./resume.ts";
import { physicalOwnerAdmissionOpen } from "./retirement.ts";
import { beginNativeMutation, finishNativeMutation } from "./scheduler.ts";

const nativePromiseThen = Promise.prototype.then;
const nativeReflectApply = Reflect.apply;
const ownerAcquisitionOrigins = new WeakMap<DevelopmentAcquisition, string>();

interface AsyncBoundaryWaitRecord {
  readonly owner: Owner;
  readonly generation: number;
  readonly acquisition?: DevelopmentAcquisition;
  readonly release: () => void;
  readonly cancelled: () => void;
}

function reserveOwnerAcquisition(
  owner: Owner,
  kind: DevelopmentAcquisitionKind,
  actualCall: object,
  requestedSourceAssetAttemptId?: string,
): DevelopmentAcquisition | undefined {
  const binding = developmentOwnerRetentionFor(owner);

  if (!binding) return undefined;

  const sourceAssetAttemptId =
    requestedSourceAssetAttemptId ??
    readCurrentDevelopmentOwnerExecutionOrigin(owner)?.assetAttemptId;

  if (!sourceAssetAttemptId || !binding.memberships.has(sourceAssetAttemptId)) {
    recordOwnerObservationDebt(
      binding,
      actualCall,
      new TypeError("Owner acquisition lacks one exact admitted source membership"),
      sourceAssetAttemptId,
    );
    return undefined;
  }

  try {
    const acquisition = beginDevelopmentMemberAcquisition(
      binding.member,
      sourceAssetAttemptId,
      kind,
      actualCall,
    );

    ownerAcquisitionOrigins.set(acquisition, sourceAssetAttemptId);

    return acquisition;
  } catch (cause) {
    recordOwnerObservationDebt(binding, actualCall, cause, sourceAssetAttemptId);
    return undefined;
  }
}

function recordOwnerObservationDebt(
  binding: NonNullable<ReturnType<typeof developmentOwnerRetentionFor>>,
  actualOperation: object,
  originalCause: unknown,
  sourceAssetAttemptId?: string,
): void {
  try {
    recordDevelopmentObservationDebt(
      binding.member,
      binding.root,
      sourceAssetAttemptId && binding.memberships.has(sourceAssetAttemptId)
        ? sourceAssetAttemptId
        : undefined,
      actualOperation,
      originalCause,
    );
  } catch {
    // Retention bookkeeping cannot replace the original asynchronous boundary path.
  }
}

function noteOwnerRetentionIssue(
  owner: Owner,
  actualOperation: object,
  originalCause: unknown,
  sourceAssetAttemptId?: string,
): void {
  const binding = developmentOwnerRetentionFor(owner);

  if (binding) {
    recordOwnerObservationDebt(
      binding,
      actualOperation,
      originalCause,
      sourceAssetAttemptId ?? readCurrentDevelopmentOwnerExecutionOrigin(owner)?.assetAttemptId,
    );
  }
}

function observeOwnerAcquisition(
  owner: Owner,
  acquisition: DevelopmentAcquisition,
  original: Promise<unknown>,
): void {
  try {
    observeDevelopmentAcquisition(acquisition, original);
  } catch (cause) {
    const binding = developmentOwnerRetentionFor(owner);

    if (binding)
      recordOwnerObservationDebt(
        binding,
        original,
        cause,
        ownerAcquisitionOrigins.get(acquisition),
      );
  }
}

function beginOwnerResourceRelease(
  owner: Owner,
  acquisition: DevelopmentAcquisition | undefined,
  actualReleaseCall: object,
):
  | {
      readonly binding: NonNullable<ReturnType<typeof developmentOwnerRetentionFor>>;
      readonly release: DevelopmentResourceRelease;
      readonly sourceAssetAttemptId?: string;
    }
  | undefined {
  if (!acquisition) return undefined;

  const binding = developmentOwnerRetentionFor(owner);

  if (!binding) return undefined;

  try {
    return {
      binding,
      release: beginDevelopmentResourceRelease(acquisition, actualReleaseCall),
      ...(ownerAcquisitionOrigins.has(acquisition)
        ? { sourceAssetAttemptId: ownerAcquisitionOrigins.get(acquisition) }
        : {}),
    };
  } catch (cause) {
    recordOwnerObservationDebt(
      binding,
      actualReleaseCall,
      cause,
      ownerAcquisitionOrigins.get(acquisition),
    );
    return undefined;
  }
}

function finishOwnerResourceRelease(
  binding: NonNullable<ReturnType<typeof developmentOwnerRetentionFor>>,
  release: DevelopmentResourceRelease,
  actualReleaseCall: object,
  sourceAssetAttemptId?: string,
): void {
  try {
    completeDevelopmentSynchronousResourceRelease(release);
  } catch (cause) {
    recordOwnerObservationDebt(binding, actualReleaseCall, cause, sourceAssetAttemptId);
  }
}

function reportAndDisposeOwnerFailure(owner: Owner, originalFailure: unknown): void {
  let reportFailure: unknown;
  let reportFailed = false;

  try {
    reportFault(owner, originalFailure);
  } catch (failure) {
    reportFailure = failure;
    reportFailed = true;
  }

  let cleanupFailure: unknown;
  let cleanupFailed = false;

  if (owner.state !== "cleaning" && owner.state !== "destroyed") {
    try {
      owner.disposeSync(originalFailure);
    } catch (failure) {
      cleanupFailure = failure;
      cleanupFailed = true;
    }
  }

  if (reportFailed && !cleanupFailed && Object.is(reportFailure, originalFailure))
    throw reportFailure;

  if (reportFailed || cleanupFailed) {
    const failures: unknown[] = [originalFailure];

    if (cleanupFailed) failures.push(cleanupFailure);
    if (reportFailed && !Object.is(reportFailure, originalFailure)) failures.push(reportFailure);

    throw new AggregateError(failures, "Async boundary failure and cleanup reporting both failed");
  }
}

/** @internal Actual committed view selected by one live async-boundary generation. */
export interface SelectedAsyncView {
  readonly token: object;
  readonly kind: "loading" | "content";
  readonly boundaryOwner: Owner;
  readonly viewOwner: Owner;
  readonly contentOwner: Owner | undefined;
  readonly range: {
    readonly start: Comment;
    readonly end: Comment;
    readonly segments: readonly NativeDOMSegment[];
  };
  readonly generation: number;
  readonly invalidationSignal: AbortSignal;
  isCurrent(): boolean;
}

/** @internal Actual retained content selection, including while its Owners are suspended. */
export interface RetainedAsyncContent {
  readonly boundaryOwner: Owner;
  readonly contentOwner: Owner;
  readonly generation: number;
  isCurrent(): boolean;
}

/** @internal One-time handoff from the actual waiting boundary's loading writer. */
export interface RetiredLoadingWriter {
  readonly faults: readonly unknown[];
  /** Install a normal loading writer; the host owns any returned Promise and its append work. */
  install(render: (owner: Owner) => Rendered | Promise<Rendered>): void;
  release(reason?: unknown): void;
}

/** @internal Capture or retire the current selection without creating another boundary. */
export interface AsyncBoundaryControl {
  captureView(): SelectedAsyncView | undefined;
  /** Read this boundary's actual content Owner and generation without connected-view authority. */
  captureRetainedContent(): RetainedAsyncContent | undefined;
  retireLoading(expected: SelectedAsyncView, reason?: unknown): RetiredLoadingWriter;
  /** @internal Adopt the actual claimed content Owner into this boundary's live host state. */
  adoptContent(expected: SelectedAsyncView, contentOwner: Owner): readonly unknown[];
  /**
   * Propagate an actual failed terminal through this boundary's existing Owner chain.
   * @param expectedSelectedOwner The exact loading or content Owner selected by the browser host.
   * @param failure The decoded failure value, including `undefined` when explicitly present.
   * @returns The actual Owner/root report result and all cleanup faults from revoking this host.
   * @throws {RenderFault} If the selected Owner is stale or another terminal already settled.
   */
  adoptFailure(expectedSelectedOwner: Owner, failure: unknown): AsyncBoundaryFailureAdoptionV1;
  /**
   * Revoke the selected view and its waiting content for an actual cancelled claim.
   * @param expectedSelectedOwner The exact actual selected Owner retained by the claim.
   * @param reason The cancellation reason passed to real Owner cleanup.
   * @returns Cleanup faults from live Owners, or an empty list for a retained destroyed Owner.
   * @throws {RenderFault} If the claim targets another Owner or a conflicting terminal.
   */
  cancelClaim(expectedSelectedOwner: Owner, reason?: unknown): readonly unknown[];
}

/** @internal Actual fault-channel result and cleanup work for a failed route terminal. */
export interface AsyncBoundaryFailureAdoptionV1 {
  /** Result of the actual nearest Owner handler or root error channel. */
  readonly report: FaultReportResult;
  /** Cleanup faults collected while revoking the selected/loading/content Owners. */
  readonly cleanupFaults: readonly unknown[];
}

/** Actual normal compiled writers used only by later query-reset recovery. */
export interface AsyncBoundaryWritersV1 {
  /** Build the actual loading view under a host-created Owner; async child work may suspend it. */
  readonly loading: (owner: Owner) => Rendered | Promise<Rendered>;

  /** Build the actual content view under a host-created Owner. */
  readonly content: (owner: Owner) => Rendered | Promise<Rendered>;
}

interface BrowserAsyncBoundaryInitialization {
  readonly fragment?: DocumentFragment;
  readonly control: AsyncBoundaryControl;
}

const asyncBoundaryControls = new WeakMap<Owner, AsyncBoundaryControl>();

/** @internal Retrieve the control issued by this actual boundary Owner. */
export function asyncBoundaryControlFor(owner: Owner): AsyncBoundaryControl | undefined {
  owner.assertActive();
  return asyncBoundaryControls.get(owner);
}

/** Authored waiting-boundary props. The compiler lowers both trees lazily with their owners. */
export interface AsyncBoundaryProps {
  /** Native loading view while any contained component is waiting. */
  readonly fallback: Rendered;
  /** Content tree whose asynchronous descendants share this waiting boundary. */
  readonly children?: Rendered;
}

/** Authoring marker for the compiler's explicit asynchronous waiting boundary. */
export function AsyncBoundary(_props: AsyncBoundaryProps): never {
  throw new RenderFault("compiler-required", "AsyncBoundary requires Hesperia compilation");
}

function append(parent: Node, value: Rendered, owner: Owner, preserveRanges = false): void {
  if (value == null || typeof value === "boolean") return;

  if (Array.isArray(value)) {
    for (const child of value) append(parent, child, owner, preserveRanges);
  } else if (typeof value === "string" || typeof value === "number") {
    const node = (parent.ownerDocument ?? ownerCreationDocument(owner)).createTextNode(
      String(value),
    );

    owner.nodes.add(node);

    parent.appendChild(node);
  } else if (typeof value === "object" && "nodeType" in value) {
    if (preserveRanges) appendDOMOutput(parent, value, ownerCreationDocument(owner), owner);
    else parent.appendChild(value as Node);
  } else
    throw new RenderFault(
      "render-value",
      "A boundary view must return native nodes or primitive children",
    );
}

function rebindInheritedAsyncBoundary(
  owner: Owner,
  inherited: AsyncBoundaryHost | undefined,
  replacement: AsyncBoundaryHost,
): void {
  if (owner.asyncBoundary === inherited) owner.asyncBoundary = replacement;

  for (const child of owner.children) rebindInheritedAsyncBoundary(child, inherited, replacement);
}

interface QuerySource {
  readonly graph: Graph;
  readonly identity: object;
  store: QueryStore<unknown, unknown>;
  freshVersion: number | undefined;
  freshFailure: unknown;
  freshFailed: boolean;
}

interface QueryLease {
  upgradeToValue(): void;

  stop(): void;
}

interface QueryLeaseRegistration {
  mode: QueryReadKind;
  lease: QueryLease | undefined;
}

interface AsyncBoundaryRecoveryRecord {
  dependsOn(graph: Graph): boolean;

  sourcesFor(graph: Graph): Set<QuerySource>;

  hasFreshSource(graph: Graph, source: QuerySource): boolean;
}

interface AsyncBoundaryRecoveryTarget {
  readonly version: number;
  readonly stores: Set<QuerySource>;
  readonly refreshOnActivation: Set<QuerySource>;
  readonly freshSources: Set<QuerySource>;
}

const asyncBoundaryRecoveryRecords = new WeakMap<Owner, AsyncBoundaryRecoveryRecord>();
const querySourcesByGraph = new WeakMap<Graph, WeakMap<object, QuerySource>>();
const activeQueryConsumers = new WeakMap<QuerySource, Set<Owner>>();
const activeQueryGates = new WeakMap<QuerySource, Set<Owner>>();

function holdQueryGate(source: QuerySource, owner: Owner): () => void {
  const gates = activeQueryGates.get(source) ?? new Set<Owner>();

  gates.add(owner);

  activeQueryGates.set(source, gates);

  return () => {
    gates.delete(owner);

    if (!gates.size) activeQueryGates.delete(source);
  };
}

function querySourceFor<T>(graph: Graph, store: QueryStore<T, unknown>): QuerySource {
  const identity = store.value as unknown as object;
  let graphSources = querySourcesByGraph.get(graph);

  if (!graphSources) {
    graphSources = new WeakMap();

    querySourcesByGraph.set(graph, graphSources);
  }

  let source = graphSources.get(identity);

  if (!source) {
    source = {
      graph,
      identity,
      store: store as QueryStore<unknown, unknown>,
      freshVersion: undefined,
      freshFailure: undefined,
      freshFailed: false,
    };

    graphSources.set(identity, source);
  } else {
    source.store = store as QueryStore<unknown, unknown>;
  }

  return source;
}

/**
 * Generated waiting boundary. The complete content tree remains detached and
 * uncommitted until its consumed query sources are ready for the current graph
 * reset versions and all async child renders settle. A normal loading writer may
 * await child work; its output is installed only while that loading Owner and
 * generation remain current.
 */
export function asyncBoundary(
  parent: Owner,
  slot: string,
  loading: (owner: Owner) => Rendered | Promise<Rendered>,
  content: (owner: Owner) => Rendered | Promise<Rendered>,
  onReady?: (ready: Promise<void>) => void,
  bind?: (control: AsyncBoundaryControl) => void,
): DocumentFragment {
  parent.assertActive();

  if (parent.context.target === "server")
    return serverAsyncBoundary(parent, slot, loading, content, onReady)
      .output as unknown as DocumentFragment;

  return initializeBrowserAsyncBoundary(parent, slot, loading, content, onReady, bind).fragment!;
}

/**
 * @internal Resume one admitted compiled boundary with its claim continuation.
 * @param parent The exact actual parent Owner from the active response claim.
 * @param slot The generated boundary slot named by the compiler.
 * @param claimLoading The generated continuation that claims the existing loading view.
 * @param claimContent The generated continuation that claims the existing content view.
 * @param renderLoading The normal generated loading writer retained for later recovery.
 * @param renderContent The normal generated content writer retained for later recovery.
 * @returns The existing claimed range placeholder; no normal writer or authored body runs here.
 * @throws {RenderFault} If the active claim has no exact boundary entry or the target is not a browser.
 * @throws {AggregateError} If retiring an unselected loading Owner reports cleanup failures.
 */
export function resumeAsyncBoundary(
  parent: Owner,
  slot: string,
  claimLoading: (owner: Owner) => Rendered,
  claimContent: (owner: Owner) => Rendered,
  renderLoading: (owner: Owner) => Rendered | Promise<Rendered>,
  renderContent: (owner: Owner) => Rendered | Promise<Rendered>,
): DocumentFragment {
  parent.assertActive();

  if (parent.context.target === "server")
    throw new RenderFault(
      "async-boundary",
      "A resumed async boundary requires the active browser claim",
    );

  const restored = claimAsyncBoundary(parent, slot);

  if (!restored)
    throw new RenderFault("async-boundary", "A resumed async boundary has no exact active claim");

  return initializeBrowserAsyncBoundary(
    parent,
    slot,
    renderLoading,
    renderContent,
    undefined,
    undefined,
    restored,
    { loading: claimLoading, content: claimContent },
  ).fragment!;
}

/**
 * @internal Bind a filesystem sidecar to the shared browser boundary host.
 * @param restored The actual admitted boundary Owner, child Owners, range, and selected state.
 * @param writers The real normal generated writers retained for future query-reset recovery.
 * @returns The control installed on the exact boundary Owner.
 * @throws {RenderFault} If the restored Owner or range authority is inconsistent.
 * @throws {AggregateError} If disposing the unselected loading Owner reports cleanup failures.
 */
export function restoreAsyncBoundaryHost(
  restored: AsyncBoundaryClaimV1,
  writers: AsyncBoundaryWritersV1,
): AsyncBoundaryControl {
  const parent = restored.boundaryOwner.parent;

  if (
    !parent ||
    parent.context.target === "server" ||
    typeof writers.loading !== "function" ||
    typeof writers.content !== "function"
  )
    throw new RenderFault(
      "async-boundary",
      "A restored async boundary requires a browser Owner and both normal writers",
    );

  parent.assertActive();

  return initializeBrowserAsyncBoundary(
    parent,
    restored.descriptor.slot,
    writers.loading,
    writers.content,
    undefined,
    undefined,
    restored,
  ).control;
}

function initializeBrowserAsyncBoundary(
  parent: Owner,
  slot: string,
  loading: (owner: Owner) => Rendered | Promise<Rendered>,
  content: (owner: Owner) => Rendered | Promise<Rendered>,
  onReady?: (ready: Promise<void>) => void,
  bind?: (control: AsyncBoundaryControl) => void,
  restored?: AsyncBoundaryClaimV1,
  claimContinuations?: {
    readonly loading: (owner: Owner) => Rendered;
    readonly content: (owner: Owner) => Rendered;
  },
): BrowserAsyncBoundaryInitialization {
  const inheritedBoundary = parent.asyncBoundary;
  const owner =
    restored?.boundaryOwner ?? new Owner(parent.context, parent, parent.identity + "/" + slot);

  if (
    restored &&
    (restored.boundaryOwner.parent !== parent ||
      restored.descriptor.slot !== slot ||
      restored.boundaryOwner.identity !== `${parent.identity}/${slot}` ||
      restored.loadingOwner.parent !== owner ||
      restored.contentOwner.parent !== owner ||
      restored.loadingOwner === restored.contentOwner ||
      restored.loadingOwner.context !== owner.context ||
      restored.contentOwner.context !== owner.context ||
      (restored.range.segments !== undefined
        ? restored.range.segments.length === 0 ||
          restored.range.segments.some(
            (segment, index) =>
              segment.ordinal !== index ||
              segment.start.parentNode !== segment.parent ||
              segment.end.parentNode !== segment.parent,
          )
        : !restored.range.start.parentNode ||
          restored.range.start.parentNode !== restored.range.end.parentNode) ||
      (restored.selected !== "loading" && restored.selected !== "content"))
  )
    throw new RenderFault(
      "async-boundary",
      "A resumed async boundary has conflicting claim authority",
    );

  if (restored) {
    owner.assertActive();
    restored.loadingOwner.assertActive();
    restored.contentOwner.assertActive();

    if (asyncBoundaryControls.has(owner))
      throw new RenderFault("async-boundary", "A resumed async boundary already has a live host");

    restored.loadingOwner.executingBody = false;
    restored.contentOwner.executingBody = false;
  }

  bindNativeChildSourceOwner(owner, parent, loading);
  owner.executingBody = false;
  const fragment = restored ? undefined : ownerCreationDocument(owner).createDocumentFragment();
  const end = restored?.range.end ?? ownerCreationDocument(owner).createComment("/async");
  const start = restored?.range.start ?? ownerCreationDocument(owner).createComment("async");

  if (!restored) {
    owner.nodes.add(start);

    owner.nodes.add(end);

    fragment!.append(start, end);
  }

  const boundaryOutput = restored
    ? claimedRangeOutput(start, end, restored.range.segments)
    : fragment!;
  const existingBoundaryRange = nativeLayoutRangeFor(boundaryOutput);
  const boundarySegments =
    nativeLayoutSegmentsForOutput(boundaryOutput) ??
    (start.parentNode && end.parentNode === start.parentNode
      ? [{ ordinal: 0, parent: start.parentNode, start, end }]
      : []);

  if (!boundarySegments.length)
    throw new RenderFault(
      "async-boundary",
      "An async boundary has no actual native range segments",
    );

  const nativeBoundaryRange =
    existingBoundaryRange ??
    registerNativeLayoutRange(
      owner,
      {},
      boundaryOutput,
      nativeLayoutContentsForOutput(boundaryOutput),
      slot,
      undefined,
      boundarySegments,
    );

  if (nativeBoundaryRange.owner !== owner)
    throw new RenderFault(
      "async-boundary",
      "An async boundary range belongs to another actual Owner",
    );

  const boundarySegmentsAreCurrent = (): boolean => {
    const segments = nativeLayoutSegmentsForOutput(boundaryOutput) ?? nativeBoundaryRange.segments;

    return (
      segments.length > 0 &&
      segments.every(
        (segment, index) =>
          segment.ordinal === index &&
          segment.start.parentNode === segment.parent &&
          segment.end.parentNode === segment.parent &&
          owner.context.container.contains(segment.start),
      )
    );
  };

  const waiting = new Map<object, AsyncBoundaryWaitRecord>();
  const loadingWork = new Map<
    object,
    {
      readonly owner: Owner;
      readonly loadingOwner: Owner;
      readonly generation: number;
      readonly promise: Promise<unknown>;
      readonly reportFailure: boolean;
    }
  >();
  const sourceOwners = new Map<QuerySource, Set<Owner>>();
  const ownerSources = new WeakMap<Owner, Map<QuerySource, QueryLeaseRegistration>>();
  const resetSubscriptions = new Map<Graph, () => void>();
  const recentConsumers = new WeakMap<Graph, Set<Owner>>();
  const observedVersions = new Map<Graph, number>();
  const recoveryTargets = new Map<Graph, AsyncBoundaryRecoveryTarget>();
  const gateSubscriptions = new Map<QuerySource, () => void>();

  const releaseWaiting = (
    token: object,
    captured: AsyncBoundaryWaitRecord,
    activateBoundary: boolean,
  ): void => {
    if (waiting.get(token) !== captured) return;

    const pendingRelease = beginOwnerResourceRelease(
      captured.owner,
      captured.acquisition,
      captured.release,
    );
    const removed = waiting.delete(token);

    if (removed && pendingRelease)
      finishOwnerResourceRelease(
        pendingRelease.binding,
        pendingRelease.release,
        captured.release,
        pendingRelease.sourceAssetAttemptId,
      );

    captured.owner.signal.removeEventListener("abort", captured.cancelled);

    if (!activateBoundary || captured.generation !== generation) return;

    activate(captured.generation);
    settleReady();
  };

  const forgetWaiting = (): void => {
    for (const [token, captured] of waiting) releaseWaiting(token, captured, false);
  };

  let generation = 0;
  let initialized = restored?.selected === "content";
  let failed = false;
  let terminalClaim:
    | { readonly kind: "failure" | "cancelled"; readonly expected: Owner }
    | undefined;
  let installed = restored?.selected === "content";
  let loadingOwner: Owner | undefined = restored?.loadingOwner;
  let loadingRendered = restored?.selected === "loading";
  let loadingRenderPending: { readonly owner: Owner; readonly generation: number } | undefined;
  let loadingReady:
    | { readonly owner: Owner; readonly generation: number; readonly view: Rendered }
    | undefined;
  let contentOwner: Owner | undefined = restored?.contentOwner;
  let contentNodes: DocumentFragment | undefined = restored
    ? undefined
    : ownerCreationDocument(owner).createDocumentFragment();
  let readySettled = false;
  let readyNotified = false;
  let recoveryGateGeneration = 0;
  let scheduledBuildGeneration: number | undefined;
  let resolveReady!: () => void;
  let loadingWriter: ((owner: Owner) => Rendered | Promise<Rendered>) | undefined = loading;
  let writerLease: object | undefined;
  let viewInvalidation = new AbortController();
  let capturedView: SelectedAsyncView | undefined;
  const invalidateView = () => {
    capturedView = undefined;
    viewInvalidation.abort(
      new RenderFault("boundary-view-changed", "The async boundary selection changed"),
    );
    viewInvalidation = new AbortController();
  };

  const ready = new Promise<void>((resolve) => {
    resolveReady = resolve;
  });

  const ownerIsUnavailable = (): boolean => {
    const state = owner.state;

    return state === "suspended" || state === "cleaning" || state === "destroyed";
  };

  type ContentMoveActor = {
    readonly boundaryOwner: Owner;
    readonly contentOwner: Owner;
    readonly generation: number;
    readonly output: typeof boundaryOutput;
    readonly range: typeof nativeBoundaryRange;
    readonly destination: DocumentFragment;
    readonly scheduler: Owner["context"]["scheduler"];
    readonly invalidationSignal: AbortSignal;
    readonly isCurrent: () => boolean;
  };

  const activeContentMoves = new Set<ContentMoveActor>();
  let activeContentMove: ContentMoveActor | undefined;
  let pendingResetGeneration: number | undefined;

  const beginContentMove = (
    expectedGeneration: number,
    destination: DocumentFragment,
  ): ContentMoveActor | undefined => {
    const selected = contentOwner;

    if (!selected) return undefined;

    const context = owner.context;
    const scheduler = context.scheduler;
    const gate = context.executionGate;
    const boundarySignal = owner.signal;
    const selectedSignal = selected.signal;
    const invalidationSignal = viewInvalidation.signal;
    const actor: ContentMoveActor = {
      boundaryOwner: owner,
      contentOwner: selected,
      generation: expectedGeneration,
      output: boundaryOutput,
      range: nativeBoundaryRange,
      destination,
      scheduler,
      invalidationSignal,
      isCurrent: () =>
        activeContentMove === actor &&
        generation === expectedGeneration &&
        installed &&
        terminalClaim === undefined &&
        contentOwner === selected &&
        contentNodes === destination &&
        selected.parent === owner &&
        owner.context === context &&
        selected.context === context &&
        context.scheduler === scheduler &&
        owner.context.executionGate === gate &&
        gate?.open !== false &&
        !boundarySignal.aborted &&
        !selectedSignal.aborted &&
        !invalidationSignal.aborted &&
        physicalOwnerAdmissionOpen(owner) &&
        physicalOwnerAdmissionOpen(selected) &&
        nativeLayoutRangeFor(boundaryOutput) === nativeBoundaryRange,
    };

    activeContentMove = actor;
    activeContentMoves.add(actor);

    if (!actor.isCurrent()) {
      activeContentMoves.delete(actor);

      if (activeContentMove === actor) activeContentMove = undefined;

      return undefined;
    }

    beginNativeMutation(scheduler, actor);
    return actor;
  };

  const finishContentMove = (actor: ContentMoveActor): void => {
    activeContentMoves.delete(actor);

    if (activeContentMove === actor) activeContentMove = undefined;
    const failures: unknown[] = [];

    try {
      while (!activeContentMoves.size && pendingResetGeneration !== undefined) {
        const selected = pendingResetGeneration;

        pendingResetGeneration = undefined;
        if (selected !== generation) continue;

        try {
          continueGraphReset(selected);
        } catch (error) {
          failures.push(error);
        }
      }

      if (failures.length === 1) throw failures[0];

      if (failures.length > 1)
        throw new AggregateError(failures, "Async boundary reset handover failed");
    } finally {
      finishNativeMutation(actor.scheduler, actor);
    }
  };

  const performContentMove = (actor: ContentMoveActor): boolean => {
    let entered = false;

    try {
      return withNativeLayoutMoveFrame(boundaryOutput, () => {
        entered = true;
        let movementFailure: { readonly value: unknown } | undefined;

        try {
          moveNativeLayoutContents(boundaryOutput, actor.destination, actor.isCurrent);

          if (!actor.isCurrent()) return false;

          replaceNativeLayoutRange(
            nativeBoundaryRange,
            boundaryOutput,
            [],
            nativeBoundaryRange.revision + 1,
            nativeBoundaryRange.segments,
          );

          if (!actor.isCurrent()) return false;
        } catch (error) {
          movementFailure = { value: error };
        } finally {
          try {
            finishContentMove(actor);
          } catch (handoverFailure) {
            if (movementFailure)
              // oxlint-disable-next-line no-unsafe-finally -- Preserve both original movement and handover failures.
              throw new AggregateError(
                [movementFailure.value, handoverFailure],
                "Async boundary movement and reset handover failed",
              );

            // oxlint-disable-next-line no-unsafe-finally -- Handover failure must override the pending stale-move return.
            throw handoverFailure;
          }
        }

        if (movementFailure) throw movementFailure.value;
        return true;
      });
    } catch (error) {
      if (!entered) {
        try {
          finishContentMove(actor);
        } catch (handoverFailure) {
          throw new AggregateError(
            [error, handoverFailure],
            "Async boundary frame admission and reset handover failed",
          );
        }
      }

      throw error;
    }
  };

  const loadingOwnerFor = (candidate: Owner): Owner | undefined => {
    const selected = loadingOwner;

    if (!selected) return undefined;

    for (let current: Owner | null = candidate; current; current = current.parent)
      if (current === selected) return selected;

    return undefined;
  };

  const clearLoadingRender = (selected?: Owner): void => {
    if (!selected || loadingRenderPending?.owner === selected) loadingRenderPending = undefined;
    if (!selected || loadingReady?.owner === selected) loadingReady = undefined;
  };

  const retainLoadingWork = (
    waitOwner: Owner,
    selectedLoadingOwner: Owner,
    promise: Promise<unknown>,
    expectedGeneration: number,
    reportFailure: boolean,
  ): void => {
    const token = {};
    const sourceAssetAttemptId =
      readCurrentDevelopmentOwnerExecutionOrigin(waitOwner)?.assetAttemptId;
    const acquisition = reserveOwnerAcquisition(waitOwner, "capture", token, sourceAssetAttemptId);
    let record: {
      readonly owner: Owner;
      readonly loadingOwner: Owner;
      readonly generation: number;
      readonly promise: Promise<unknown>;
      readonly reportFailure: boolean;
      readonly acquisition?: DevelopmentAcquisition;
      readonly release: () => void;
    };
    const release = (): void => {
      if (loadingWork.get(token) !== record) return;

      const pendingRelease = beginOwnerResourceRelease(
        waitOwner,
        record.acquisition,
        record.release,
      );
      const removed = loadingWork.delete(token);

      if (removed && pendingRelease)
        finishOwnerResourceRelease(
          pendingRelease.binding,
          pendingRelease.release,
          record.release,
          pendingRelease.sourceAssetAttemptId,
        );
    };

    record = Object.freeze({
      owner: waitOwner,
      loadingOwner: selectedLoadingOwner,
      generation: expectedGeneration,
      promise,
      reportFailure,
      ...(acquisition ? { acquisition } : {}),
      release,
    });
    loadingWork.set(token, record);

    if (acquisition) {
      try {
        recordDevelopmentSynchronousAcquisition(acquisition, record);
      } catch (cause) {
        noteOwnerRetentionIssue(waitOwner, record, cause, sourceAssetAttemptId);
      }
    }

    const work = reserveOwnerAcquisition(waitOwner, "work", promise, sourceAssetAttemptId);

    if (work) observeOwnerAcquisition(waitOwner, work, promise);

    void promise.then(release, (error: unknown) => {
      const current =
        record.reportFailure &&
        record.generation === generation &&
        loadingOwner === record.loadingOwner &&
        !record.loadingOwner.signal.aborted &&
        owner.state !== "cleaning" &&
        owner.state !== "destroyed" &&
        !failed &&
        !installed;

      release();

      if (!current) return;

      failed = true;
      loadingOwner = undefined;
      loadingRendered = false;
      clearLoadingRender(record.loadingOwner);

      reportAndDisposeOwnerFailure(record.owner, error);
    });
  };

  const settleReady = (): void => {
    if (readySettled || !initialized || waiting.size) return;

    readySettled = true;

    resolveReady();
  };

  function* currentStoresForGraph(graph: Graph): Generator<QuerySource> {
    for (const [store, consumers] of sourceOwners) {
      if (store.graph !== graph) continue;

      for (const consumer of consumers) {
        if (consumer.state !== "cleaning" && consumer.state !== "destroyed") {
          yield store;

          break;
        }
      }
    }
  }

  const dependsOnGraph = (graph: Graph): boolean =>
    recoveryTargets.has(graph) || !currentStoresForGraph(graph).next().done;

  const pruneResetSubscriptions = (): void => {
    subscriptions: for (const [graph, stop] of resetSubscriptions) {
      // One live consumer proves the graph is still needed. Its source may have
      // lost all consumers, so a miss still requires the full dependency check.
      const consumers = recentConsumers.get(graph);

      if (consumers) {
        for (const consumer of consumers) {
          if (consumer.state !== "cleaning" && consumer.state !== "destroyed")
            continue subscriptions;
        }
      }

      if (dependsOnGraph(graph)) continue;

      stop();

      resetSubscriptions.delete(graph);

      recentConsumers.delete(graph);

      observedVersions.delete(graph);
    }
  };

  const attachQueryLease = (
    consumer: Owner,
    source: QuerySource,
    mode: QueryReadKind,
  ): QueryLease => {
    let stopped = false;
    let stopValue: (() => void) | undefined;
    let stopPending: (() => void) | undefined;
    let stopStatus: (() => void) | undefined;

    try {
      stopPending = subscribe(source.store.pending, () => undefined);
      stopStatus = subscribe(source.store.status, () => undefined);

      if (mode === "value") stopValue = subscribe(source.store.value, () => undefined);
    } catch (error) {
      stopValue?.();

      stopStatus?.();

      stopPending?.();

      throw error;
    }

    const active = activeQueryConsumers.get(source) ?? new Set<Owner>();

    active.add(consumer);

    activeQueryConsumers.set(source, active);

    return {
      upgradeToValue() {
        if (stopped || stopValue) return;

        stopValue = subscribe(source.store.value, () => undefined);
      },

      stop() {
        if (stopped) return;

        stopped = true;

        stopValue?.();

        stopPending?.();

        stopStatus?.();

        const remaining = activeQueryConsumers.get(source);

        remaining?.delete(consumer);

        if (remaining?.size === 0) activeQueryConsumers.delete(source);
      },
    };
  };

  const revalidateForActivation = (consumer: Owner, source: QuerySource): void => {
    const { store } = source;

    if (store.pending.get()) return;

    try {
      void store.revalidate().catch((error: unknown) => reportFault(consumer, error));
    } catch (error) {
      reportFault(consumer, error);
    }
  };

  const ensureResetObservation = (graph: Graph): void => {
    if (resetSubscriptions.has(graph)) return;

    const version = graph.resetVersion.get();

    observedVersions.set(graph, version);

    const stop = subscribe(graph.resetVersion, (nextVersion) => {
      const previousVersion = observedVersions.get(graph);

      observedVersions.set(graph, nextVersion);

      if (previousVersion === undefined || nextVersion === previousVersion) return;

      onGraphReset(graph, nextVersion);
    });

    resetSubscriptions.set(graph, stop);
  };

  const hasCurrentRecoverySource = (graph: Graph, source: QuerySource): boolean => {
    for (let current: Owner | null = owner; current; current = current.parent) {
      if (asyncBoundaryRecoveryRecords.get(current)?.hasFreshSource(graph, source)) return true;
    }

    return false;
  };

  const markFreshQueryForOwner = <T>(
    consumer: Owner,
    graph: Graph,
    query: QueryStore<T, unknown>,
  ): void => {
    const source = querySourceFor(graph, query);

    if (
      hasCurrentRecoverySource(graph, source) &&
      source.freshVersion === graph.resetVersion.get() &&
      source.store.status.get() === "ready" &&
      !source.store.pending.get()
    )
      markFrameworkQueryFresh(consumer, source.identity);
  };

  const consumeQuery = <T>(
    consumer: Owner,
    graph: Graph,
    query: QueryStore<T, unknown>,
    kind: QueryReadKind,
  ): void => {
    consumer.assertActive();

    const store = querySourceFor(graph, query);
    const used = ownerSources.get(consumer) ?? new Map<QuerySource, QueryLeaseRegistration>();
    const existing = used.get(store);

    if (existing) {
      if (kind === "value" && existing.mode !== "value") {
        existing.lease?.upgradeToValue();

        existing.mode = "value";
      }

      markFreshQueryForOwner(consumer, graph, query);

      return;
    }

    const registration: QueryLeaseRegistration = { mode: kind, lease: undefined };

    used.set(store, registration);

    ownerSources.set(consumer, used);

    const consumers = sourceOwners.get(store) ?? new Set<Owner>();

    consumers.add(consumer);

    sourceOwners.set(store, consumers);

    recentConsumers.set(graph, consumers);

    const attach = (): void => {
      if (registration.lease) return;

      registration.lease = attachQueryLease(consumer, store, registration.mode);
    };

    const detach = (): void => {
      const lease = registration.lease;

      registration.lease = undefined;

      lease?.stop();
    };

    try {
      if (consumer.state !== "suspended") attach();

      registerOwnerResourceLifecycle(consumer, {
        suspended: detach,

        resumed() {
          attach();

          if (store.store.status.get() === "empty" && !store.store.pending.get())
            revalidateForActivation(consumer, store);
        },
      });

      consumer.onRelease(() => {
        detach();

        used.delete(store);

        const remaining = sourceOwners.get(store);

        remaining?.delete(consumer);

        if (remaining?.size === 0) sourceOwners.delete(store);

        pruneResetSubscriptions();
      });

      ensureResetObservation(graph);

      markFreshQueryForOwner(consumer, graph, query);
    } catch (error) {
      detach();

      used.delete(store);

      consumers.delete(consumer);

      if (consumers.size === 0) sourceOwners.delete(store);

      pruneResetSubscriptions();

      throw error;
    }
  };

  const stopRecoveryGate = (): void => {
    recoveryGateGeneration++;
    const stops = [...gateSubscriptions.values()];

    gateSubscriptions.clear();

    for (const stop of stops) stop();
  };

  const currentRecoveryStores = (): Set<QuerySource> => {
    const stores = new Set<QuerySource>();

    for (const target of recoveryTargets.values()) {
      for (const store of target.stores) stores.add(store);
    }

    return stores;
  };

  const scheduleFreshContent = (expectedGeneration: number): void => {
    if (scheduledBuildGeneration === expectedGeneration) return;

    scheduledBuildGeneration = expectedGeneration;

    queueMicrotask(() => {
      if (scheduledBuildGeneration === expectedGeneration) scheduledBuildGeneration = undefined;

      if (expectedGeneration !== generation || ownerIsUnavailable()) return;

      try {
        buildContent(expectedGeneration);
      } catch (error) {
        if (expectedGeneration !== generation) return;

        failed = true;

        reportFault(owner, error);
      }
    });
  };

  const recoverySourceReady = (source: QuerySource): boolean => {
    const graph = source.graph;
    const target = recoveryTargets.get(graph);

    if (
      !target ||
      !target.stores.has(source) ||
      !target.freshSources.has(source) ||
      graph.resetVersion.get() !== target.version
    )
      return false;

    const status = source.store.status.get();
    const ready = !source.store.pending.get() && (status === "ready" || status === "failed");

    if (ready) {
      source.freshVersion = target.version;
      source.freshFailed = status === "failed";
      source.freshFailure = status === "failed" ? source.store.error.get() : undefined;
    }

    return ready;
  };

  const startRecoveryGate = (expectedGeneration: number, activation: boolean): void => {
    if (expectedGeneration !== generation || ownerIsUnavailable()) return;

    stopRecoveryGate();

    if (expectedGeneration !== generation || ownerIsUnavailable()) return;

    const gateGeneration = recoveryGateGeneration;
    const pending = currentRecoveryStores();

    if (!pending.size) {
      scheduleFreshContent(expectedGeneration);

      return;
    }

    const unresolved = new Set(pending);
    const activationRefreshPending = new Set<QuerySource>();
    const requestFailures = new Map<QuerySource, unknown>();
    let installingGate = true;

    const gateIsCurrent = (): boolean =>
      gateGeneration === recoveryGateGeneration &&
      expectedGeneration === generation &&
      owner.state !== "suspended" &&
      owner.state !== "cleaning" &&
      owner.state !== "destroyed";

    const markFreshRequestStarted = (source: QuerySource): void => {
      if (!gateIsCurrent()) return;

      const target = recoveryTargets.get(source.graph);

      if (target?.stores.has(source) && source.graph.resetVersion.get() === target.version)
        target.freshSources.add(source);
    };

    const needsActivationRefresh = (source: QuerySource): boolean => {
      const target = recoveryTargets.get(source.graph);

      return Boolean(activation && target?.refreshOnActivation.has(source));
    };

    const finishSource = (source: QuerySource): void => {
      if (!gateIsCurrent()) return;

      if (!unresolved.delete(source)) return;

      activationRefreshPending.delete(source);

      const target = recoveryTargets.get(source.graph);

      if (target?.stores.has(source) && source.graph.resetVersion.get() === target.version) {
        const failedRequest = requestFailures.get(source);
        const failedStatus = source.store.status.get() === "failed";

        if (requestFailures.has(source) || failedStatus) {
          source.freshVersion = target.version;
          source.freshFailed = true;
          source.freshFailure = requestFailures.has(source)
            ? failedRequest
            : source.store.error.get();
        }
      }

      if (!unresolved.size && gateGeneration === recoveryGateGeneration) {
        const failures = [...pending].flatMap((candidate) => {
          if (requestFailures.has(candidate)) return [requestFailures.get(candidate)];

          if (candidate.store.status.get() === "failed") return [candidate.store.error.get()];

          return [];
        });

        if (failures.length) {
          stopRecoveryGate();

          if (expectedGeneration !== generation || owner.state === "destroyed") return;

          failed = true;
          initialized = true;

          try {
            reportFault(
              owner,
              failures.length === 1
                ? failures[0]
                : new AggregateError(failures, "Fresh query recovery failed"),
            );
          } finally {
            if (expectedGeneration === generation) settleReady();
          }
        } else scheduleFreshContent(expectedGeneration);
      }
    };

    const checkSource = (source: QuerySource): void => {
      if (installingGate || !gateIsCurrent()) return;

      if (activationRefreshPending.has(source) && !source.store.pending.get()) return;

      const status = source.store.status.get();

      if (source.store.pending.get() || status === "fetching" || status === "revalidating")
        markFreshRequestStarted(source);

      if (recoverySourceReady(source)) finishSource(source);
    };

    const requestActivationRefresh = (source: QuerySource): void => {
      const graph = source.graph;
      const target = recoveryTargets.get(graph);

      if (!target || !target.refreshOnActivation.delete(source)) return;

      activationRefreshPending.add(source);

      queueMicrotask(() => {
        if (
          gateGeneration !== recoveryGateGeneration ||
          expectedGeneration !== generation ||
          owner.state === "suspended" ||
          owner.state === "cleaning" ||
          owner.state === "destroyed"
        )
          return;

        if (source.store.pending.get()) {
          activationRefreshPending.delete(source);

          checkSource(source);

          return;
        }

        let request: Promise<unknown>;

        try {
          request = Promise.resolve(source.store.revalidate());
        } catch (error) {
          if (!gateIsCurrent()) return;

          activationRefreshPending.delete(source);

          requestFailures.set(source, error);

          markFreshRequestStarted(source);

          finishSource(source);

          return;
        }

        void request.then(
          () => {
            if (gateGeneration !== recoveryGateGeneration) return;

            markFreshRequestStarted(source);

            activationRefreshPending.delete(source);

            checkSource(source);
          },
          (error: unknown) => {
            if (gateGeneration !== recoveryGateGeneration) return;

            markFreshRequestStarted(source);

            activationRefreshPending.delete(source);

            requestFailures.set(source, error);

            finishSource(source);
          },
        );
      });
    };

    try {
      for (const source of pending) {
        if (!gateIsCurrent()) return;

        const stops: Array<() => void> = [];
        let gateActive = true;
        const releaseGateOwner = holdQueryGate(source, owner);

        const stopGate = (): void => {
          if (!gateActive) return;

          gateActive = false;

          for (const stop of stops.splice(0)) stop();

          releaseGateOwner();
        };

        gateSubscriptions.set(source, stopGate);

        const remember = (stop: () => void): void => {
          if (gateActive) stops.push(stop);
          else stop();
        };

        remember(subscribe(source.store.value, () => checkSource(source)));

        if (!gateIsCurrent()) return;

        remember(subscribe(source.store.pending, () => checkSource(source)));

        if (!gateIsCurrent()) return;

        remember(subscribe(source.store.status, () => checkSource(source)));

        if (!gateIsCurrent()) return;
      }
    } catch (error) {
      const current = gateIsCurrent();

      if (current) stopRecoveryGate();

      if (!current || expectedGeneration !== generation || ownerIsUnavailable()) return;

      throw error;
    }

    installingGate = false;

    for (const source of pending) {
      if (!gateIsCurrent()) return;

      const status = source.store.status.get();
      const requestActive =
        source.store.pending.get() || status === "fetching" || status === "revalidating";

      if (requestActive) markFreshRequestStarted(source);

      const mustRefresh =
        needsActivationRefresh(source) && !requestActive && !recoverySourceReady(source);

      if (!mustRefresh && recoverySourceReady(source)) {
        finishSource(source);

        continue;
      }

      if (needsActivationRefresh(source) && source.store.pending.get()) {
        markFreshRequestStarted(source);

        recoveryTargets.get(source.graph)?.refreshOnActivation.delete(source);
      } else if (mustRefresh) {
        requestActivationRefresh(source);
      }

      checkSource(source);
    }
  };

  const installLoadingOutput = (
    nextLoadingOwner: Owner,
    expectedGeneration: number,
    view: Rendered,
  ): boolean => {
    const isSuspended = (): boolean => nextLoadingOwner.state === "suspended";

    if (
      expectedGeneration !== generation ||
      loadingOwner !== nextLoadingOwner ||
      nextLoadingOwner.signal.aborted ||
      isSuspended() ||
      ownerIsUnavailable() ||
      failed ||
      installed
    )
      return false;

    const loadingNodes = ownerCreationDocument(nextLoadingOwner).createDocumentFragment();

    append(loadingNodes, view, nextLoadingOwner);

    if (
      expectedGeneration !== generation ||
      loadingOwner !== nextLoadingOwner ||
      nextLoadingOwner.signal.aborted ||
      isSuspended() ||
      ownerIsUnavailable() ||
      failed ||
      installed
    )
      return false;

    const loadingParts = [...loadingNodes.childNodes];

    publishNativeLayoutRange(
      nativeBoundaryRange,
      loadingNodes,
      loadingParts,
      nativeBoundaryRange.revision + 1,
    );

    if (
      expectedGeneration !== generation ||
      loadingOwner !== nextLoadingOwner ||
      nextLoadingOwner.signal.aborted ||
      isSuspended() ||
      ownerIsUnavailable() ||
      failed ||
      installed
    )
      return false;

    loadingRendered = true;
    loadingRenderPending = undefined;
    nextLoadingOwner.commitDeferred = false;
    loadingReady = undefined;

    if (owner.state === "mounted") {
      nextLoadingOwner.commit();

      if (
        expectedGeneration !== generation ||
        loadingOwner !== nextLoadingOwner ||
        nextLoadingOwner.signal.aborted ||
        isSuspended() ||
        owner.state !== "mounted" ||
        failed ||
        installed
      )
        return false;

      owner.context.scheduler.requestEffects();
    }

    return true;
  };

  const showLoading = (): void => {
    if (
      !loadingWriter ||
      owner.signal.aborted ||
      owner.state === "suspended" ||
      owner.state === "cleaning" ||
      owner.state === "destroyed"
    )
      return;

    const pending = loadingRenderPending;

    if (pending) {
      if (pending.owner === loadingOwner && pending.generation === generation) return;

      if (pending.owner === loadingOwner && loadingOwner) {
        const staleOwner = loadingOwner;

        loadingOwner = undefined;
        loadingRendered = false;
        clearLoadingRender(staleOwner);
        const cleanupFaults = staleOwner.disposeWithErrors(
          new RenderFault("route-updated", "The pending loading view was replaced"),
        );

        if (cleanupFaults.length)
          throw new AggregateError(cleanupFaults, "Pending loading cleanup failed");
      } else loadingRenderPending = undefined;
    }

    const ready = loadingReady;

    if (ready) {
      if (
        ready.owner === loadingOwner &&
        ready.generation === generation &&
        installLoadingOutput(ready.owner, ready.generation, ready.view)
      )
        return;

      if (ready.owner === loadingOwner && loadingOwner) {
        const staleOwner = loadingOwner;

        loadingOwner = undefined;
        loadingRendered = false;
        clearLoadingRender(staleOwner);
        const cleanupFaults = staleOwner.disposeWithErrors(
          new RenderFault("route-updated", "The prepared loading view was replaced"),
        );

        if (cleanupFaults.length)
          throw new AggregateError(cleanupFaults, "Prepared loading cleanup failed");
      } else loadingReady = undefined;
    }

    if (loadingOwner && loadingRendered) return;

    if (loadingOwner && loadingOwner.state !== "building") {
      const staleOwner = loadingOwner;
      const cleanupFaults = staleOwner.disposeWithErrors(
        new RenderFault("route-updated", "The unselected loading Owner was replaced"),
      );

      loadingOwner = undefined;
      loadingRendered = false;
      clearLoadingRender(staleOwner);

      if (cleanupFaults.length)
        throw new AggregateError(cleanupFaults, "Unselected async loading cleanup failed");
    }

    const expectedGeneration = generation;
    const renderLoading = loadingWriter;

    invalidateView();

    if (installed) {
      contentNodes ??= start.ownerDocument.createDocumentFragment();
      const actor = beginContentMove(expectedGeneration, contentNodes);

      if (!actor) return;

      if (!performContentMove(actor)) return;

      installed = false;

      if (contentOwner) contentOwner.commitDeferred = true;
    }

    const nextLoadingOwner =
      loadingOwner ?? new Owner(parent.context, owner, owner.identity + "/loading");

    loadingOwner = nextLoadingOwner;
    loadingRendered = false;
    invalidateView();
    nextLoadingOwner.asyncBoundary = host;
    nextLoadingOwner.commitDeferred = true;
    nextLoadingOwner.executingBody = true;

    const replaceStaleLoading = (): void => {
      if (loadingOwner === nextLoadingOwner) loadingOwner = undefined;
      loadingRendered = false;
      clearLoadingRender(nextLoadingOwner);

      if (nextLoadingOwner.state !== "destroyed") nextLoadingOwner.disposeSync();

      if (
        expectedGeneration === generation ||
        loadingOwner ||
        (!waiting.size && !recoveryTargets.size) ||
        owner.state === "suspended" ||
        owner.state === "cleaning" ||
        owner.state === "destroyed"
      )
        return;

      queueMicrotask(() => {
        if (
          expectedGeneration !== generation &&
          !loadingOwner &&
          (waiting.size > 0 || recoveryTargets.size > 0) &&
          owner.state !== "suspended" &&
          owner.state !== "cleaning" &&
          owner.state !== "destroyed"
        ) {
          const retryGeneration = generation;

          try {
            showLoading();
          } catch (error) {
            if (retryGeneration === generation) reportFault(owner, error);
          }
        }
      });
    };

    try {
      bindNativeChildSourceOwner(nextLoadingOwner, owner, renderLoading);
      const view = runRenderContext(nextLoadingOwner, () =>
        runComponentBody(() => renderLoading(nextLoadingOwner)),
      );

      if (expectedGeneration !== generation) {
        replaceStaleLoading();

        return;
      }

      nextLoadingOwner.executingBody = false;

      if (view instanceof Promise) {
        const pendingView = { owner: nextLoadingOwner, generation: expectedGeneration };

        loadingRenderPending = pendingView;
        retainLoadingWork(nextLoadingOwner, nextLoadingOwner, view, expectedGeneration, true);
        const appendWork = view.then(
          (output) => {
            if (
              expectedGeneration !== generation ||
              loadingOwner !== nextLoadingOwner ||
              nextLoadingOwner.signal.aborted ||
              owner.state === "cleaning" ||
              owner.state === "destroyed" ||
              failed ||
              installed
            ) {
              replaceStaleLoading();
              return;
            }

            if (owner.state === "suspended" || nextLoadingOwner.state === "suspended") {
              loadingRenderPending = undefined;
              loadingReady = {
                owner: nextLoadingOwner,
                generation: expectedGeneration,
                view: output,
              };
              return;
            }

            if (!installLoadingOutput(nextLoadingOwner, expectedGeneration, output))
              replaceStaleLoading();
          },
          () => undefined,
        );

        retainLoadingWork(nextLoadingOwner, nextLoadingOwner, appendWork, expectedGeneration, true);

        return;
      }

      if (!installLoadingOutput(nextLoadingOwner, expectedGeneration, view)) replaceStaleLoading();
    } catch (error) {
      const current = expectedGeneration === generation;

      if (loadingOwner === nextLoadingOwner) {
        loadingOwner = undefined;
        loadingRendered = false;
      }

      clearLoadingRender(nextLoadingOwner);

      if (nextLoadingOwner.state !== "destroyed")
        nextLoadingOwner.disposeSync(current ? error : undefined);

      if (current && expectedGeneration === generation) throw error;

      replaceStaleLoading();
    }
  };

  const activate = (expectedGeneration: number): void => {
    if (
      expectedGeneration !== generation ||
      !initialized ||
      installed ||
      failed ||
      waiting.size ||
      owner.state === "suspended" ||
      owner.state === "cleaning" ||
      owner.state === "destroyed" ||
      !contentOwner
    )
      return;

    const nextContentOwner = contentOwner;
    const nextContentNodes = contentNodes;

    if (!nextContentNodes) return;

    invalidateView();
    const oldLoadingOwner = loadingOwner;

    loadingOwner = undefined;
    loadingRendered = false;
    clearLoadingRender(oldLoadingOwner);

    oldLoadingOwner?.disposeSync();

    if (
      expectedGeneration !== generation ||
      contentOwner !== nextContentOwner ||
      ownerIsUnavailable()
    )
      return;

    installed = true;
    invalidateView();

    const nextContentParts = [...nextContentNodes.childNodes];

    publishNativeLayoutRange(
      nativeBoundaryRange,
      nextContentNodes,
      nextContentParts,
      nativeBoundaryRange.revision + 1,
    );

    if (
      expectedGeneration !== generation ||
      contentOwner !== nextContentOwner ||
      ownerIsUnavailable()
    )
      return;

    nextContentOwner.commitDeferred = false;

    if (owner.state === "mounted") {
      nextContentOwner.commit();

      if (
        expectedGeneration !== generation ||
        contentOwner !== nextContentOwner ||
        owner.state !== "mounted"
      )
        return;

      owner.context.scheduler.requestEffects();
    }

    if (
      expectedGeneration !== generation ||
      !installed ||
      contentOwner !== nextContentOwner ||
      ownerIsUnavailable()
    )
      return;

    const completedTargets = [...recoveryTargets.entries()];

    if (completedTargets.length) stopRecoveryGate();

    if (expectedGeneration !== generation) return;

    for (const [graph, target] of completedTargets) {
      if (recoveryTargets.get(graph) === target) recoveryTargets.delete(graph);
    }

    pruneResetSubscriptions();
  };

  const host: AsyncBoundaryHost = {
    owner,
    consumeQuery,

    assertQueryReadable(consumer, graph, query) {
      const source = querySourceFor(graph, query);
      const version = graph.resetVersion.get();
      const observed = observedVersions.get(graph);

      if (observed !== undefined && observed !== version) {
        observedVersions.set(graph, version);

        onGraphReset(graph, version);
      }

      const target = recoveryTargets.get(graph);

      if (
        !target ||
        target.version !== version ||
        !target.stores.has(source) ||
        recoverySourceReady(source)
      ) {
        if (target?.version === version && target.stores.has(source)) {
          if (source.freshVersion === version && source.freshFailed) throw source.freshFailure;

          if (source.store.status.get() === "failed") throw source.store.error.get();
        }

        return;
      }

      if (isScheduledRender(consumer)) throw new ResetRenderSuspension();

      throw new RenderFault(
        "query-reset-unavailable",
        "This query source is unavailable while its reset recovery is pending",
      );
    },

    capture(waitOwner, promise) {
      owner.assertActive();

      const selectedLoadingOwner = loadingOwnerFor(waitOwner);

      if (selectedLoadingOwner) {
        retainLoadingWork(waitOwner, selectedLoadingOwner, promise, generation, false);
        return;
      }

      const token = {};
      const tokenGeneration = generation;
      const sourceAssetAttemptId =
        readCurrentDevelopmentOwnerExecutionOrigin(waitOwner)?.assetAttemptId;

      const acquisition = reserveOwnerAcquisition(
        waitOwner,
        "capture",
        token,
        sourceAssetAttemptId,
      );
      let captured: AsyncBoundaryWaitRecord;
      const release = (): void => releaseWaiting(token, captured, true);

      captured = Object.freeze({
        owner: waitOwner,
        generation: tokenGeneration,
        ...(acquisition ? { acquisition } : {}),
        release,
        cancelled: release,
      });
      waiting.set(token, captured);

      if (acquisition) {
        try {
          recordDevelopmentSynchronousAcquisition(acquisition, captured);
        } catch (cause) {
          noteOwnerRetentionIssue(waitOwner, captured, cause, sourceAssetAttemptId);
        }
      }

      const work = reserveOwnerAcquisition(waitOwner, "work", promise, sourceAssetAttemptId);

      if (work) observeOwnerAcquisition(waitOwner, work, promise);

      if (initialized) showLoading();

      waitOwner.signal.addEventListener("abort", captured.cancelled, { once: true });

      void promise.then(captured.release, (error: unknown) => {
        const captured = waiting.get(token);

        if (
          captured?.generation === generation &&
          !waitOwner.signal.aborted &&
          owner.state !== "destroyed" &&
          owner.state !== "cleaning"
        ) {
          failed = true;

          reportAndDisposeOwnerFailure(waitOwner, error);
        }

        const current = waiting.get(token);

        if (current) current.release();
      });
    },
  };

  const snapshotSources = (graph: Graph): Set<QuerySource> => {
    const stores = new Set(currentStoresForGraph(graph));
    const previous = recoveryTargets.get(graph);

    for (const store of previous?.stores ?? []) stores.add(store);

    const addDescendants = (structuralOwner: Owner): void => {
      for (const child of structuralOwner.children) {
        const record = asyncBoundaryRecoveryRecords.get(child);

        if (record) {
          for (const store of record.sourcesFor(graph)) stores.add(store);
        } else addDescendants(child);
      }
    };

    addDescendants(owner);

    return stores;
  };

  const ancestorOwnsGraph = (graph: Graph): boolean => {
    for (let ancestor = owner.parent; ancestor; ancestor = ancestor.parent) {
      const record = asyncBoundaryRecoveryRecords.get(ancestor);

      if (record?.dependsOn(graph)) return true;
    }

    return false;
  };

  const onGraphReset = (graph: Graph, version: number): void => {
    if (
      terminalClaim ||
      owner.state === "cleaning" ||
      owner.state === "destroyed" ||
      ancestorOwnsGraph(graph)
    )
      return;

    // Transfer the consumed source membership before abort cleanup releases its
    // owner leases. Graph.reset() has already taken its own active-query snapshot.
    const stores = snapshotSources(graph);

    if (!stores.size) return;

    const refreshOnActivation = new Set(recoveryTargets.get(graph)?.refreshOnActivation ?? []);

    for (const store of stores) {
      const activeOwner = (activeQueryConsumers.get(store)?.size ?? 0) > 0;
      const activeGate = (activeQueryGates.get(store)?.size ?? 0) > 0;

      if (activeOwner || activeGate) refreshOnActivation.delete(store);
      else refreshOnActivation.add(store);

      store.freshVersion = undefined;
      store.freshFailure = undefined;
      store.freshFailed = false;
    }

    // Invalidate every old release/activation callback before clearing waits or
    // disposing content, since Owner.abort releases captures synchronously.
    invalidateView();
    generation++;
    const resetGeneration = generation;

    recoveryTargets.set(graph, {
      version,
      stores,
      refreshOnActivation,
      freshSources: new Set(),
    });

    if (
      deferNativeTableBoundaryReset(owner, () => {
        if (
          resetGeneration !== generation ||
          owner.state === "cleaning" ||
          owner.state === "destroyed"
        )
          return;

        if (activeContentMoves.size) {
          pendingResetGeneration = resetGeneration;
          return;
        }

        continueGraphReset(resetGeneration);
      })
    )
      return;

    if (activeContentMoves.size) {
      pendingResetGeneration = resetGeneration;
      return;
    }

    continueGraphReset(resetGeneration);
  };

  function continueGraphReset(resetGeneration: number): void {
    stopRecoveryGate();

    if (resetGeneration !== generation) return;

    forgetWaiting();

    initialized = false;
    failed = false;

    if (installed) {
      contentNodes ??= start.ownerDocument.createDocumentFragment();
      const actor = beginContentMove(resetGeneration, contentNodes);

      if (!actor) return;

      if (!performContentMove(actor)) return;
    }

    installed = false;
    const oldContentOwner = contentOwner;

    contentOwner = undefined;
    contentNodes = ownerCreationDocument(owner).createDocumentFragment();

    oldContentOwner?.disposeSync(new RenderFault("query-reset", "Query content was invalidated"));

    if (resetGeneration !== generation) return;

    if (owner.state === "suspended") return;

    try {
      showLoading();

      if (resetGeneration === generation) startRecoveryGate(resetGeneration, true);
    } catch (error) {
      if (resetGeneration !== generation) return;

      failed = true;

      reportFault(owner, error);
    }
  }

  const buildContent = (expectedGeneration: number): void => {
    if (
      expectedGeneration !== generation ||
      owner.state === "suspended" ||
      owner.state === "cleaning" ||
      owner.state === "destroyed"
    )
      return;

    const nextOwner = new Owner(parent.context, owner, owner.identity + "/content");

    const nextOwnerIsDestroyed = (): boolean => nextOwner.state === "destroyed";

    const nextNodes = ownerCreationDocument(nextOwner).createDocumentFragment();

    nextOwner.commitDeferred = true;
    contentOwner = nextOwner;
    contentNodes = nextNodes;
    initialized = false;
    failed = false;

    try {
      bindNativeChildSourceOwner(nextOwner, owner, content);
      const result = runRenderContext(nextOwner, () => runComponentBody(() => content(nextOwner)));

      nextOwner.executingBody = false;

      if (expectedGeneration !== generation || nextOwnerIsDestroyed()) return;

      if (result instanceof Promise) {
        host.capture(nextOwner, result);
        const appendWork = result.then(
          (output) => {
            if (
              expectedGeneration !== generation ||
              nextOwner.state === "cleaning" ||
              nextOwnerIsDestroyed() ||
              owner.state === "cleaning" ||
              owner.state === "destroyed"
            )
              return;

            append(nextNodes, output, nextOwner);

            if (expectedGeneration !== generation || nextOwnerIsDestroyed()) return;

            if (waiting.size) showLoading();

            if (expectedGeneration !== generation || nextOwnerIsDestroyed()) return;

            initialized = true;

            if (!readyNotified) {
              readyNotified = true;

              onReady?.(ready);
            }

            if (expectedGeneration !== generation || nextOwnerIsDestroyed()) return;

            activate(expectedGeneration);

            if (expectedGeneration === generation) settleReady();
          },
          () => undefined,
        );

        host.capture(nextOwner, appendWork);
        showLoading();
        return;
      }

      append(nextNodes, result, nextOwner, true);

      if (expectedGeneration !== generation || nextOwnerIsDestroyed()) return;

      if (waiting.size) showLoading();

      if (expectedGeneration !== generation || nextOwnerIsDestroyed()) return;

      initialized = true;

      if (!readyNotified) {
        readyNotified = true;

        onReady?.(ready);
      }

      if (expectedGeneration !== generation || nextOwnerIsDestroyed()) return;

      activate(expectedGeneration);

      if (expectedGeneration !== generation) return;

      settleReady();
    } catch (error) {
      if (nextOwner.state !== "destroyed") disposeOwnerSyncPreservingFailure(nextOwner, error);

      if (expectedGeneration !== generation) return;

      if (expectedGeneration === 0 && !readyNotified) throw error;

      failed = true;

      reportFault(owner, error);
    }
  };

  const boundaryRecord: AsyncBoundaryRecoveryRecord = {
    dependsOn(graph) {
      return dependsOnGraph(graph);
    },

    sourcesFor(graph) {
      return snapshotSources(graph);
    },

    hasFreshSource(graph, source) {
      const target = recoveryTargets.get(graph);

      return Boolean(
        target &&
        target.version === graph.resetVersion.get() &&
        target.stores.has(source) &&
        target.freshSources.has(source) &&
        source.freshVersion === target.version &&
        source.store.status.get() === "ready" &&
        !source.store.pending.get(),
      );
    },
  };

  asyncBoundaryRecoveryRecords.set(owner, boundaryRecord);

  owner.asyncBoundary = host;

  if (restored) {
    rebindInheritedAsyncBoundary(restored.loadingOwner, inheritedBoundary, host);
    if (contentOwner) rebindInheritedAsyncBoundary(contentOwner, inheritedBoundary, host);
  }

  registerOwnerResourceLifecycle(owner, {
    suspended() {
      invalidateView();

      for (const target of recoveryTargets.values())
        for (const source of target.stores) target.refreshOnActivation.add(source);

      stopRecoveryGate();
    },

    resumed() {
      invalidateView();

      if (recoveryTargets.size || waiting.size) {
        try {
          showLoading();

          if (recoveryTargets.size) startRecoveryGate(generation, true);
        } catch (error) {
          failed = true;

          reportFault(owner, error);
        }
      } else {
        activate(generation);
      }
    },
  });

  owner.onRelease(() => {
    invalidateView();
    loadingWriter = undefined;
    clearLoadingRender();
    writerLease = undefined;
    stopRecoveryGate();

    for (const stop of resetSubscriptions.values()) stop();

    resetSubscriptions.clear();

    observedVersions.clear();

    recoveryTargets.clear();

    asyncBoundaryRecoveryRecords.delete(owner);
  });

  const boundaryControl: AsyncBoundaryControl = {
    captureRetainedContent() {
      const selected = contentOwner;
      const selectedGeneration = generation;

      if (!selected) return undefined;

      const isCurrent = (): boolean =>
        activeContentMoves.size === 0 &&
        initialized &&
        installed &&
        !failed &&
        terminalClaim === undefined &&
        generation === selectedGeneration &&
        contentOwner === selected &&
        selected.parent === owner &&
        selected.context === owner.context &&
        !owner.signal.aborted &&
        !selected.signal.aborted &&
        (owner.state === "mounted" || owner.state === "suspended") &&
        (selected.state === "mounted" || selected.state === "suspended");

      if (!isCurrent()) return undefined;

      return Object.freeze({
        boundaryOwner: owner,
        contentOwner: selected,
        generation: selectedGeneration,
        isCurrent,
      });
    },

    captureView() {
      const visible = installed ? contentOwner : loadingOwner;

      if (
        activeContentMoves.size > 0 ||
        !loadingWriter ||
        !visible ||
        failed ||
        !owner.isCommitted() ||
        !visible.isCommitted() ||
        !boundarySegmentsAreCurrent()
      )
        return undefined;

      const expectedGeneration = generation;
      const expectedKind = installed ? "content" : "loading";
      const expectedSignal = viewInvalidation.signal;

      return (capturedView ??= Object.freeze({
        token: {},
        kind: expectedKind,
        boundaryOwner: owner,
        viewOwner: visible,
        contentOwner,
        range: Object.freeze({
          start: (nativeLayoutSegmentsForOutput(boundaryOutput) ?? nativeBoundaryRange.segments)[0]!
            .start as Comment,
          end: (nativeLayoutSegmentsForOutput(boundaryOutput) ?? nativeBoundaryRange.segments).at(
            -1,
          )!.end as Comment,
          segments: Object.freeze([
            ...(nativeLayoutSegmentsForOutput(boundaryOutput) ?? nativeBoundaryRange.segments),
          ]),
        }),
        generation: expectedGeneration,
        invalidationSignal: expectedSignal,
        isCurrent: () =>
          activeContentMoves.size === 0 &&
          !expectedSignal.aborted &&
          generation === expectedGeneration &&
          (installed ? contentOwner : loadingOwner) === visible &&
          !failed &&
          owner.isCommitted() &&
          visible.isCommitted() &&
          boundarySegmentsAreCurrent(),
      }));
    },

    retireLoading(
      expected,
      reason = new RenderFault("route-updated", "The loading view was retired"),
    ) {
      if (expected !== capturedView || expected.kind !== "loading" || !expected.isCurrent())
        throw new RenderFault(
          "route-update-stale",
          "The selected loading boundary is no longer current",
        );

      const lease = {};
      const outgoing = loadingOwner!;

      writerLease = lease;
      loadingWriter = undefined;
      loadingOwner = undefined;
      clearLoadingRender(outgoing);
      invalidateView();
      const faults = outgoing.disposeWithErrors(reason);
      let released = false;

      return {
        faults,
        install(render) {
          if (released || writerLease !== lease || owner.signal.aborted)
            throw new RenderFault(
              "route-update-stale",
              "The retired loading writer has lost its boundary",
            );

          released = true;
          writerLease = undefined;
          loadingWriter = render;

          if (!installed && !failed && (waiting.size || recoveryTargets.size)) showLoading();
        },
        release() {
          if (released) return;

          released = true;

          if (writerLease === lease) writerLease = undefined;
        },
      };
    },

    adoptContent(expected, nextContentOwner) {
      if (
        expected !== capturedView ||
        expected.kind !== "loading" ||
        loadingOwner !== expected.viewOwner ||
        !expected.isCurrent() ||
        nextContentOwner.parent !== owner ||
        nextContentOwner.context !== owner.context
      )
        throw new RenderFault(
          "route-update-stale",
          "The async content has another boundary authority",
        );

      nextContentOwner.assertActive();

      const outgoingLoadingOwner = loadingOwner;
      const outgoingContentOwner = contentOwner;

      loadingOwner = undefined;
      loadingRendered = false;
      clearLoadingRender(outgoingLoadingOwner);
      contentOwner = nextContentOwner;
      initialized = true;
      installed = true;
      failed = false;
      contentNodes = undefined;
      writerLease = undefined;
      generation++;
      invalidateView();
      rebindInheritedAsyncBoundary(nextContentOwner, nextContentOwner.asyncBoundary, host);

      const cleanupFaults: unknown[] = [
        ...(outgoingLoadingOwner?.disposeWithErrors(
          new RenderFault("route-updated", "The selected loading view was replaced"),
        ) ?? []),
      ];

      if (outgoingContentOwner && outgoingContentOwner !== nextContentOwner)
        cleanupFaults.push(
          ...outgoingContentOwner.disposeWithErrors(
            new RenderFault("route-updated", "The previous async content was replaced"),
          ),
        );

      return cleanupFaults;
    },

    adoptFailure(expectedSelectedOwner, failure) {
      const selectedOwner = installed ? contentOwner : loadingOwner;

      if (
        terminalClaim ||
        failed ||
        expectedSelectedOwner !== selectedOwner ||
        expectedSelectedOwner.parent !== owner ||
        expectedSelectedOwner.context !== owner.context ||
        owner.state === "cleaning" ||
        owner.state === "destroyed"
      )
        throw new RenderFault(
          "route-update-stale",
          "The failed async boundary selection is no longer current",
        );

      terminalClaim = { kind: "failure", expected: expectedSelectedOwner };
      generation++;
      failed = true;
      initialized = true;
      invalidateView();
      stopRecoveryGate();
      forgetWaiting();

      const cleanupFaults: unknown[] = [];

      for (const selected of [contentOwner, loadingOwner]) {
        if (!selected || selected.state === "cleaning" || selected.state === "destroyed") continue;
        cleanupFaults.push(...selected.disposeWithErrors(failure));
      }

      contentOwner = undefined;
      loadingOwner = undefined;
      contentNodes = undefined;
      loadingRendered = false;
      clearLoadingRender();
      installed = false;
      loadingWriter = undefined;
      writerLease = undefined;

      let report: FaultReportResult;

      try {
        report = reportFault(owner, failure);
      } catch (error) {
        report = { kind: "root", failure: error };
      }

      return { report, cleanupFaults };
    },

    cancelClaim(
      expectedSelectedOwner,
      reason = new RenderFault("route-update-cancelled", "The async boundary claim was cancelled"),
    ) {
      const selectedOwner = installed ? contentOwner : loadingOwner;

      if (terminalClaim) {
        if (terminalClaim.kind === "cancelled" && terminalClaim.expected === expectedSelectedOwner)
          return [];

        throw new RenderFault(
          "route-update-stale",
          "The async boundary already settled another terminal claim",
        );
      }

      if (
        expectedSelectedOwner !== selectedOwner ||
        expectedSelectedOwner.parent !== owner ||
        expectedSelectedOwner.context !== owner.context
      )
        throw new RenderFault(
          "route-update-stale",
          "The cancelled async boundary selection is no longer current",
        );

      terminalClaim = { kind: "cancelled", expected: expectedSelectedOwner };
      generation++;
      failed = true;
      initialized = false;
      invalidateView();
      stopRecoveryGate();
      forgetWaiting();

      const cleanupFaults: unknown[] = [];

      for (const selected of [contentOwner, loadingOwner]) {
        if (!selected || selected.state === "cleaning" || selected.state === "destroyed") continue;
        cleanupFaults.push(...selected.disposeWithErrors(reason));
      }

      contentOwner = undefined;
      loadingOwner = undefined;
      contentNodes = undefined;
      loadingRendered = false;
      clearLoadingRender();
      installed = false;
      writerLease = undefined;
      loadingWriter = undefined;
      return cleanupFaults;
    },
  };

  asyncBoundaryControls.set(owner, boundaryControl);
  owner.onRelease(() => asyncBoundaryControls.delete(owner));
  bind?.(boundaryControl);

  if (restored) {
    if (claimContinuations) {
      const selectedOwner =
        restored.selected === "loading" ? restored.loadingOwner : restored.contentOwner;
      const continuation =
        restored.selected === "loading" ? claimContinuations.loading : claimContinuations.content;

      bindNativeChildSourceOwner(selectedOwner, owner, continuation);
      continuation(selectedOwner);

      return { fragment: boundaryOutput, control: boundaryControl };
    }

    return { control: boundaryControl };
  }

  try {
    buildContent(generation);

    settleReady();

    return { fragment: fragment!, control: boundaryControl };
  } catch (error) {
    disposeOwnerSyncPreservingFailure(owner, error);

    throw error;
  }
}

/** @internal Put a filesystem route instance under its actual server boundary host. */
export interface FilesystemServerAsyncBoundaryResult {
  readonly descriptor: { readonly ownerId: string; readonly slot: string; readonly key: string };
  readonly boundaryOwner: Owner;
  readonly loadingOwner: Owner;
  readonly contentOwner: Owner;
  readonly output: Rendered;
}

export function filesystemServerAsyncBoundary(
  owner: Owner,
  slot: string,
  loading: (owner: Owner) => Rendered | Promise<Rendered>,
  content: (owner: Owner) => Rendered | Promise<Rendered>,
): FilesystemServerAsyncBoundaryResult {
  owner.assertActive();

  if (owner.context.target !== "server")
    throw new RenderFault(
      "server-async",
      "A filesystem server boundary requires the native server target",
    );

  return serverAsyncBoundary(owner, slot, loading, content);
}

function serverAsyncBoundary(
  parent: Owner,
  slot: string,
  loading: (owner: Owner) => Rendered | Promise<Rendered>,
  content: (owner: Owner) => Rendered | Promise<Rendered>,
  onReady?: (ready: Promise<void>) => void,
): FilesystemServerAsyncBoundaryResult {
  const owner = new Owner(parent.context, parent, parent.identity + "/" + slot);

  bindNativeChildSourceOwner(owner, parent, loading);
  owner.executingBody = false;
  const shellChildren: Rendered[] = [];
  const replaceCompleteOutput = (output: Rendered): void => {
    shellChildren.splice(0, shellChildren.length, output);
  };
  const controller = serverProgressiveControllerFor(parent);
  const key = resumeNodeKey(owner, slot);
  const registration = controller.registerBoundary(owner, slot, key, replaceCompleteOutput);

  owner.asyncBoundary = registration.host;

  try {
    const loadingOwner = new Owner(parent.context, owner, owner.identity + "/loading");

    loadingOwner.asyncBoundary = registration.host;
    bindNativeChildSourceOwner(loadingOwner, owner, loading);
    const contentOwner = new Owner(parent.context, owner, owner.identity + "/content");

    contentOwner.asyncBoundary = registration.host;
    bindNativeChildSourceOwner(contentOwner, owner, content);
    registration.bindOwners(loadingOwner, contentOwner);
    const loadingOutput = runRenderContext(loadingOwner, () =>
      runComponentBody(() => loading(loadingOwner)),
    );

    loadingOwner.executingBody = false;
    const shell = serverChild(owner, () => shellChildren, slot);

    const loadingReplaced = () => {
      if (loadingOwner.state !== "cleaning" && loadingOwner.state !== "destroyed")
        loadingOwner.disposeSync(
          new RenderFault(
            "server-loading-superseded",
            "The server loading view was replaced by selected content",
          ),
        );
    };
    const selectLoading = (output: Rendered): void => {
      try {
        if (!registration.selectLoading(output)) loadingReplaced();
      } catch (reason) {
        try {
          registration.fail(reason);
        } catch (forwarded) {
          try {
            reportFault(owner, forwarded);
          } catch {
            // The controller records root failure; the observer must not create detached work.
          }
        }
      }
    };

    if (loadingOutput instanceof Promise) {
      retainServerOriginalWork(loadingOwner, loadingOutput);
      registration.host.capture(loadingOwner, loadingOutput);
      const selected = nativeReflectApply(nativePromiseThen, loadingOutput, [
        (output: Rendered) => selectLoading(output),
        () => undefined,
      ]) as Promise<void>;

      retainServerOriginalWork(loadingOwner, selected);
      void selected.catch((reason: unknown) => {
        try {
          registration.fail(reason);
        } catch (forwarded) {
          try {
            reportFault(owner, forwarded);
          } catch {
            // The controller records root failure; the observer must not create detached work.
          }
        }
      });
    } else {
      shellChildren.push(loadingOutput);
      selectLoading(loadingOutput);
    }

    const contentOutput = runRenderContext(contentOwner, () =>
      runComponentBody(() => content(contentOwner)),
    );

    contentOwner.executingBody = false;

    if (contentOutput && typeof contentOutput === "object" && "then" in contentOutput) {
      retainServerOriginalWork(contentOwner, contentOutput);
      const rendered = (contentOutput as Promise<Rendered>).then(
        (output) => {
          contentOwner.assertActive();
          const contentWon = registration.complete(
            output,
            reachableServerProgressiveBoundaries(contentOwner, output),
          );

          if (contentWon) loadingReplaced();
        },
        (error: unknown) => {
          registration.fail(error);

          throw error;
        },
      );

      registration.host.capture(contentOwner, rendered);
    } else {
      const contentWon = registration.complete(
        contentOutput,
        reachableServerProgressiveBoundaries(contentOwner, contentOutput),
      );

      if (contentWon) loadingReplaced();
    }

    onReady?.(registration.ready);

    return {
      descriptor: registration.descriptor,
      boundaryOwner: owner,
      loadingOwner,
      contentOwner,
      output: shell,
    };
  } catch (error) {
    registration.fail(error);
    disposeOwnerSyncPreservingFailure(owner, error);

    throw error;
  }
}

/**
 * Drive a compiled async body as explicit synchronous continuation segments.
 * Registered queries, child renders, and compiler-generated module imports may
 * suspend component work. Module imports share their Promise independently of
 * the owner; each continuation retains this owner's lifecycle.
 */
export function runAsyncBody(
  owner: Owner,
  create: () => Generator<unknown, Rendered, unknown>,
): Promise<Rendered> {
  owner.assertActive();

  if (!owner.asyncBoundary)
    throw new RenderFault("async-boundary", "Async component work requires an enclosing boundary");

  const sourceAssetAttemptId = readCurrentDevelopmentOwnerExecutionOrigin(owner)?.assetAttemptId;
  const iteratorAcquisition = reserveOwnerAcquisition(
    owner,
    "capture",
    create,
    sourceAssetAttemptId,
  );
  let iterator: Generator<unknown, Rendered, unknown>;

  try {
    iterator = create();
  } catch (cause) {
    if (iteratorAcquisition) {
      try {
        failDevelopmentSynchronousAcquisition(iteratorAcquisition, cause);
      } catch (observationError) {
        const binding = developmentOwnerRetentionFor(owner);

        if (binding)
          recordOwnerObservationDebt(binding, create, observationError, sourceAssetAttemptId);
      }
    }

    throw cause;
  }

  if (iteratorAcquisition) {
    try {
      recordDevelopmentSynchronousAcquisition(iteratorAcquisition, iterator);
    } catch (observationError) {
      const binding = developmentOwnerRetentionFor(owner);

      if (binding)
        recordOwnerObservationDebt(binding, create, observationError, sourceAssetAttemptId);
    }
  }

  let finished = false;
  let closed = false;
  let iteratorCaptureEnded = iteratorAcquisition === undefined;
  let closeAttempted = false;
  let deferredContinuation:
    | { readonly method: "next" | "throw"; readonly value: unknown }
    | undefined;
  let step: ((method: "next" | "throw", value: unknown) => void) | undefined;
  let rejectWait!: (reason: unknown) => void;

  const abort = () => {
    if (finished) return;

    finished = true;
    deferredContinuation = undefined;

    rejectWait(owner.signal.reason);
  };

  owner.signal.addEventListener("abort", abort, { once: true });

  owner.onCleanup(() => {
    deferredContinuation = undefined;

    if (closeAttempted || (closed && iteratorCaptureEnded)) return;

    closeAttempted = true;
    const closeIterator = () => iterator.return(undefined);
    const pendingRelease = beginOwnerResourceRelease(owner, iteratorAcquisition, closeIterator);
    let returned: IteratorResult<unknown, Rendered>;

    try {
      returned = runCleanup(closeIterator);
    } catch (cause) {
      if (pendingRelease) {
        try {
          failDevelopmentSynchronousResourceRelease(pendingRelease.release, cause);
        } catch (observationError) {
          recordOwnerObservationDebt(
            pendingRelease.binding,
            closeIterator,
            observationError,
            pendingRelease.sourceAssetAttemptId,
          );
        }
      }

      throw cause;
    }

    if (returned.done) {
      closed = true;

      if (pendingRelease) {
        finishOwnerResourceRelease(
          pendingRelease.binding,
          pendingRelease.release,
          closeIterator,
          pendingRelease.sourceAssetAttemptId,
        );

        iteratorCaptureEnded = true;
      }
    }
  });

  registerOwnerResourceLifecycle(owner, {
    suspended() {},

    resumed() {
      const continuation = deferredContinuation;

      deferredContinuation = undefined;

      if (!continuation) return;

      if (!step) {
        deferredContinuation = continuation;
        return;
      }

      queueMicrotask(() => step?.(continuation.method, continuation.value));
    },
  });

  let resolveDriver!: (value: Rendered) => void;
  let rejectDriver!: (reason: unknown) => void;
  const result = new Promise<Rendered>((resolve, reject) => {
    resolveDriver = resolve;
    rejectDriver = reject;
    rejectWait = reject;
  });

  const startedInBody = owner.executingBody;
  const runStep = (method: "next" | "throw", value: unknown) => {
    if (finished) return;

    if (owner.state === "suspended") {
      deferredContinuation = { method, value };
      return;
    }

    try {
      owner.assertActive();

      let invoked = false;
      let returned = false;
      const actualIteratorCall = (): IteratorResult<unknown, Rendered> => {
        // A boundary writer leaves its synchronous body when it yields. Only
        // the resumed generator may compose another child under that same Owner.
        const restore = startedInBody && !owner.executingBody;

        if (restore) owner.executingBody = true;

        try {
          invoked = true;
          const result = iterator[method](value);

          returned = true;
          return result;
        } finally {
          if (restore) owner.executingBody = false;
        }
      };
      let iteratorStep: DevelopmentIteratorStep | undefined;

      if (iteratorAcquisition) {
        try {
          iteratorStep = beginDevelopmentIteratorStep(
            iteratorAcquisition,
            iterator,
            actualIteratorCall,
          );
        } catch (cause) {
          noteOwnerRetentionIssue(owner, actualIteratorCall, cause, sourceAssetAttemptId);
        }
      }

      let next: IteratorResult<unknown, Rendered>;

      try {
        next = runRenderContext(owner, () => runComponentBody(actualIteratorCall));
      } catch (error) {
        if (iteratorAcquisition && iteratorStep && invoked && !returned) {
          closed = true;

          try {
            completeDevelopmentIteratorCaptureAfterThrow(
              iteratorAcquisition,
              iterator,
              iteratorStep,
              error,
            );
            iteratorCaptureEnded = true;
          } catch (cause) {
            noteOwnerRetentionIssue(owner, actualIteratorCall, cause, sourceAssetAttemptId);
          }
        }

        throw error;
      }

      if (iteratorAcquisition && iteratorStep) {
        try {
          iteratorCaptureEnded = observeDevelopmentIteratorStep(
            iteratorAcquisition,
            iterator,
            iteratorStep,
            next,
          );
        } catch (cause) {
          noteOwnerRetentionIssue(owner, actualIteratorCall, cause, sourceAssetAttemptId);
        }
      }

      if (next.done) {
        closed = true;
        finished = true;

        owner.signal.removeEventListener("abort", abort);

        resolveDriver(next.value);

        return;
      }

      const registered = frameworkAwaitRegistration(next.value);

      if (
        !registered ||
        registered.kind === "task" ||
        (registered.kind === "render" && registered.owner !== owner)
      ) {
        throw new RenderFault(
          "render-await",
          "Component bodies may await only a registered query, child render, or module import",
        );
      }

      if (registered.kind !== "import") registered.onConsume?.(owner);

      const waiting =
        registered.kind === "query" && registered.waitForOwner
          ? registered.waitForOwner(owner)
          : next.value;

      if (owner.context.target === "server") retainServerOriginalWork(owner, waiting);

      const waitingPromise = Promise.resolve(waiting);

      if (registered.kind !== "import") {
        const lateTask = reserveOwnerAcquisition(
          owner,
          "late-task",
          waitingPromise,
          sourceAssetAttemptId,
        );

        if (lateTask) observeOwnerAcquisition(owner, lateTask, waitingPromise);
      }

      waitingPromise.then(
        (value) => runStep("next", value),
        (error: unknown) => runStep("throw", error),
      );
    } catch (error) {
      finished = true;

      owner.signal.removeEventListener("abort", abort);

      rejectDriver(error);
    }
  };

  const driverAcquisition = reserveOwnerAcquisition(owner, "work", runStep, sourceAssetAttemptId);

  step = runStep;

  runStep("next", undefined);

  if (driverAcquisition) observeOwnerAcquisition(owner, driverAcquisition, result);

  return result;
}

/** Await a child's render result while retaining attachment and lifetime until the parent installs it. */
export function awaitComponent<P>(
  parent: Owner,
  definition: Component<P>,
  props: CallerProps<P>,
  slot: string,
): Promise<Rendered> {
  parent.assertActive();

  if (!parent.executingBody)
    throw new RenderFault("render-await", "Child composition awaits belong in a component body");

  const child = new Owner(parent.context, parent, `${parent.identity}/${slot}`);

  try {
    const instance = instantiateComponent(child, prepareComponent(definition, props), true);
    const result = Promise.resolve(instance.output).then((output) => {
      parent.assertActive();

      child.assertActive();

      return output;
    });

    void result.catch(() => undefined);

    return registerFrameworkAwaitable(result, parent, "render");
  } catch (error) {
    disposeOwnerSyncPreservingFailure(child, error);

    throw error;
  }
}
