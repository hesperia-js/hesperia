import { Signal, withoutWrites } from "aeolia";
import type { Graph, QueryStore } from "aeolia";
import type { Scheduler } from "./scheduler.ts";
import type { RequestApiScope } from "../data/api.ts";
import type { CompatibleRuntimeState } from "./components.ts";
import {
  acquirePhysicalOwner,
  beginPhysicalOwnerClose,
  completePhysicalOwnerConstruction,
  failPhysicalOwnerConstruction,
  finishPhysicalOwnerClose,
  physicalOwnerAdmissionOpen,
  recordPhysicalOwnerCleanupFailure,
  reservePhysicalOwnerCleanupFailure,
  retainPhysicalOwnerRetirement,
} from "./retirement.ts";
import { retireDataBindingRoot } from "../data/environment.ts";
import {
  beginDevelopmentMemberAcquisition,
  beginDevelopmentOwnerRetirement,
  closeDevelopmentMembership,
  commitDevelopmentOwnerOriginsRecord,
  completeDevelopmentSynchronousWork,
  failDevelopmentSynchronousWork,
  isDevelopmentOwnerSourceSuppressed,
  observeDevelopmentAcquisition,
  observeDevelopmentOwnerJoin,
  readDevelopmentOriginMembership,
  readDevelopmentOriginRoot,
  recordDevelopmentObservationDebt,
  recordDevelopmentOwnerFinalTransition,
  registerDevelopmentOwnerMembershipFromOrigin as registerDevelopmentOwnerMembershipRecord,
  registerDevelopmentOwnerFromOrigin,
  rollbackDevelopmentOwnerOrigin as rollbackDevelopmentOwnerOriginRecord,
  stageDevelopmentOwnerOrigin as stageDevelopmentOwnerOriginRecord,
  registerDevelopmentReceiver,
  type DevelopmentMemberRetention,
  type DevelopmentOwnerOriginStage as RuntimeDevelopmentOwnerOriginStage,
  type DevelopmentOriginBinding,
  type DevelopmentAcquisition,
  type DevelopmentOwnerFinalOutcome,
  type DevelopmentRetentionRoot,
} from "./development-retention.ts";
import type { DevelopmentMembership } from "./update-protocol.ts";

declare const __HESPERIA_DEV__: boolean;

/** Lifecycle phases distinguish cleanup access from final destruction. */
export type OwnerState = "building" | "mounted" | "suspended" | "cleaning" | "destroyed";

let bodyDepth = 0;
let cleanupDepth = 0;

const nativePromiseConstructor = Promise;
const nativePromiseThen = nativePromiseConstructor.prototype.then;
const nativeReflectApply = Reflect.apply;

type CleanupSlotState = "pending" | "fulfilled" | "rejected";

interface CleanupFailureSlot {
  asynchronous: boolean;
  incomplete: boolean;
  state: CleanupSlotState;
  reason?: unknown;
  causes?: readonly unknown[];
  reportable?: boolean;
  physicalFailure?: ReturnType<typeof reservePhysicalOwnerCleanupFailure>;
}

interface OwnerCleanupRegistration {
  readonly run: () => unknown;
  readonly kind: "late-task" | "effect-cleanup";
  readonly untracked: boolean;
  readonly acquisition?: DevelopmentAcquisition;
}

type OwnerRetirementMode = "sync" | "join";

const mountedRouteClosers = new WeakMap<object, (reason: unknown) => () => void>();

interface OwnerRetirementOperation {
  closingRoutes?: boolean;
  readonly initiator: Owner<RuntimeServices>;
  readonly mode: OwnerRetirementMode;
  readonly reportSynchronous: boolean;
  readonly failures: CleanupFailureSlot[];
  synchronousFailures?: unknown[];
  readonly promise: Promise<void>;
  readonly dependencies: Set<OwnerRetirementOperation>;
  readonly dependencySlots: Map<OwnerRetirementOperation, CleanupFailureSlot>;
  readonly developmentOwners: Set<Owner<RuntimeServices>>;
  readonly developmentOwnerMemberships: Map<
    Owner<RuntimeServices>,
    readonly { readonly identity: DevelopmentMembership; readonly assetAttemptId: string }[]
  >;
  readonly resolve: () => void;
  readonly reject: (error: unknown) => void;
  pending: number;
  teardownFinished: boolean;
  incomplete: boolean;
  settled: boolean;
  hasSynchronousFailure: boolean;
  synchronousReported: boolean;
  asynchronousReported: boolean;
  reporterFault?: unknown;
}

interface ActiveOwnerRetirements {
  readonly operations: Set<OwnerRetirementOperation>;
  sharedDepth: number | undefined;
}

const ownerRetirementOperations = new WeakMap<RuntimeServices, ActiveOwnerRetirements>();
const ownerRetirementByPromise = new WeakMap<Promise<void>, OwnerRetirementOperation>();
const ownerRetirementByOwner = new WeakMap<object, OwnerRetirementOperation>();
const ownerRetirementAliasesByOwner = new WeakMap<object, Set<Promise<void>>>();
const actualOwnerInstances = new WeakSet<object>();
const ownerTemplateContents = new WeakMap<object, TemplateCreationBinding>();

type TemplateCreationBinding = {
  readonly owner: Owner;
  readonly template: HTMLTemplateElement;
  readonly content: DocumentFragment;
};
declare const ownerConstructionStageBrand: unique symbol;
interface OwnerConstructionStage {
  readonly [ownerConstructionStageBrand]: true;
}
const ownerConstructionStages = new WeakMap<object, { readonly root: Owner }>();
const stagedCreationInheritance = new WeakMap<
  Owner,
  {
    readonly stage: OwnerConstructionStage;
    readonly owner: Owner;
    readonly parents: readonly Owner<RuntimeServices>[];
    readonly original: TemplateCreationBinding | undefined;
    current: TemplateCreationBinding | undefined;
    readonly revoke: () => void;
  }
>();

/** @internal Only this real stage constructor can issue an inheritance receipt for a fresh Owner. */
export function createOwnerStagingFactory(root: Owner): (parent: Owner, identity: string) => Owner {
  if (!actualOwnerInstances.has(root) || root.parent !== null)
    throw new RenderFault("owner-document", "Owner staging requires the actual runtime root");

  root.assertActive();
  const stage = Object.freeze({}) as OwnerConstructionStage;

  ownerConstructionStages.set(stage, { root });
  return (parent, identity) => new Owner(root.context, parent, identity, undefined, stage);
}

function validateOwnerConstructionStage(
  stage: OwnerConstructionStage | undefined,
  context: RuntimeServices,
  parent: Owner<RuntimeServices> | null,
): void {
  if (stage === undefined) return;
  const issued = ownerConstructionStages.get(stage);

  if (
    !issued ||
    !parent ||
    !actualOwnerInstances.has(parent) ||
    issued.root.context !== context ||
    parent.context !== context
  )
    throw new RenderFault(
      "owner-document",
      "An Owner construction stage has no actual root or parent",
    );

  issued.root.assertActive();
  parent.assertActive();
  let ancestor: Owner<RuntimeServices> | null = parent;

  while (ancestor && ancestor !== issued.root) {
    if (!actualOwnerInstances.has(ancestor))
      throw new RenderFault(
        "owner-document",
        "An Owner stage has a nonactual parent in its lineage",
      );

    ancestor = ancestor.parent;
  }

  if (ancestor !== issued.root)
    throw new RenderFault("owner-document", "A staged Owner is outside its actual runtime root");
}

function consumeStagedCreationInheritance(owner: Owner): void {
  const receipt = stagedCreationInheritance.get(owner);

  if (!receipt) return;
  stagedCreationInheritance.delete(owner);
  owner.signal.removeEventListener("abort", receipt.revoke);
}

function recordStagedCreationInheritance(owner: Owner, stage: OwnerConstructionStage): void {
  const parents: Owner<RuntimeServices>[] = [];

  for (let parent = owner.parent; parent; parent = parent.parent) parents.push(parent);
  const inherited = ownerTemplateContents.get(owner);
  const revoke = (): void => consumeStagedCreationInheritance(owner);

  stagedCreationInheritance.set(owner, {
    stage,
    owner,
    parents: Object.freeze(parents),
    original: inherited,
    current: inherited,
    revoke,
  });
  owner.signal.addEventListener("abort", revoke, { once: true });
}

function consumeStagedCreationSubtree(owner: Owner<RuntimeServices>): void {
  const pending = [owner];

  while (pending.length) {
    const current = pending.pop()!;

    if (isDocumentOwner(current)) consumeStagedCreationInheritance(current);
    pending.push(...current.children);
  }
}

function rebaseUnconsumedStagedCreation(
  owner: Owner,
  inherited: TemplateCreationBinding | undefined,
  creation: TemplateCreationBinding,
): void {
  const pending = [...owner.children];

  while (pending.length) {
    const child = pending.pop()!;
    const receipt = stagedCreationInheritance.get(child);

    if (
      !receipt ||
      receipt.owner !== child ||
      !ownerConstructionStages.has(receipt.stage) ||
      receipt.current !== inherited ||
      ownerTemplateContents.get(child) !== receipt.current
    )
      continue;

    let current: Owner<RuntimeServices> | null = child.parent;
    let belongs = false;

    for (const expected of receipt.parents) {
      if (current !== expected) break;

      if (current === owner) {
        belongs = true;
        break;
      }

      current = current.parent;
    }

    if (!belongs || ownerTemplateContents.get(child)?.owner === child) continue;
    ownerTemplateContents.set(child, creation);
    receipt.current = creation;
    pending.push(...child.children);
  }
}

const templateContentHosts = new WeakMap<DocumentFragment, HTMLTemplateElement>();

/** Exact source memberships retained for one real Runtime Owner receiver. */
export interface DevelopmentOwnerRetentionV1 {
  readonly root: DevelopmentRetentionRoot;
  readonly member: DevelopmentMemberRetention;
  readonly identity: DevelopmentMembership;
  readonly assetAttemptId: string;
  readonly memberships: ReadonlyMap<string, DevelopmentMembership>;
}

/** @internal Opaque candidate-origin stage owned by one compatible CodeLease. */
export type OwnerDevelopmentOriginStage = RuntimeDevelopmentOwnerOriginStage;

interface DevelopmentOwnerRetentionHolder {
  current: DevelopmentOwnerRetentionV1;
}

const developmentOwnerRetentions = new WeakMap<
  Owner<RuntimeServices>,
  DevelopmentOwnerRetentionHolder
>();
const developmentOwnerOriginStages = new WeakMap<
  object,
  {
    readonly owner: Owner<RuntimeServices>;
    readonly root: DevelopmentRetentionRoot;
    readonly member: DevelopmentMemberRetention;
    readonly membership: DevelopmentMembership;
    readonly assetAttemptId: string;
  }
>();

function readOwnerDevelopmentRetention(
  owner: Owner<RuntimeServices>,
): DevelopmentOwnerRetentionV1 | undefined {
  return developmentOwnerRetentions.get(owner)?.current;
}

function setOwnerDevelopmentRetention(
  owner: Owner<RuntimeServices>,
  binding: DevelopmentOwnerRetentionV1,
): DevelopmentOwnerRetentionHolder {
  const holder = developmentOwnerRetentions.get(owner);

  if (holder) holder.current = binding;
  else developmentOwnerRetentions.set(owner, { current: binding });

  return developmentOwnerRetentions.get(owner)!;
}

function bindOwnerRetirementAliases(owner: object, operation: OwnerRetirementOperation): void {
  ownerRetirementByOwner.set(owner, operation);

  const aliases = ownerRetirementAliasesByOwner.get(owner);

  if (!aliases) return;

  for (const alias of aliases) ownerRetirementByPromise.set(alias, operation);

  ownerRetirementAliasesByOwner.delete(owner);
}

function storeReporterFault(operation: OwnerRetirementOperation, reason: unknown): void {
  if (!Object.hasOwn(operation, "reporterFault")) operation.reporterFault = reason;
}

function observeSyncRetirementPromise(operation: OwnerRetirementOperation): void {
  nativeReflectApply(nativePromiseThen, operation.promise, [undefined, () => undefined]);
}

function preserveSynchronousFailuresBeforeOverwrite(
  operation: OwnerRetirementOperation,
  slot: CleanupFailureSlot,
): void {
  if (!slot.asynchronous && slot.state === "rejected") {
    // The slot can be reclassified or overwritten while the immediate failure remains visible.
    operation.synchronousFailures ??= operation.failures
      .filter((failure) => !failure.asynchronous && failure.state === "rejected")
      .map((failure) => failure.reason);
  }
}

function storeSynchronousIncompleteFailure(
  operation: OwnerRetirementOperation,
  slot: CleanupFailureSlot,
  owner: Owner<RuntimeServices>,
  fault: unknown,
): void {
  preserveSynchronousFailuresBeforeOverwrite(operation, slot);

  let synchronousIndex = 0;

  if (operation.synchronousFailures) {
    for (const current of operation.failures) {
      if (current === slot) break;
      if (!current.asynchronous && current.state === "rejected") synchronousIndex++;
    }
  }

  slot.asynchronous = false;
  slot.incomplete = true;
  slot.state = "rejected";
  slot.reason = fault;
  operation.synchronousFailures?.splice(synchronousIndex, 0, fault);
  operation.hasSynchronousFailure = true;
  operation.incomplete = true;

  if (slot.physicalFailure) slot.physicalFailure([fault]);
  else recordPhysicalOwnerCleanupFailure(owner, fault);
}

function storeObservationFault(
  operation: OwnerRetirementOperation,
  slot: CleanupFailureSlot,
  owner: Owner<RuntimeServices>,
  reason: unknown,
): void {
  storeSynchronousIncompleteFailure(operation, slot, owner, new CleanupObservationFault(reason));
}

function storeRetirementCycleFault(
  operation: OwnerRetirementOperation,
  slot: CleanupFailureSlot,
  owner: Owner<RuntimeServices>,
): void {
  storeSynchronousIncompleteFailure(operation, slot, owner, new CleanupRetirementCycleFault());
}

function retirementDependsOn(
  operation: OwnerRetirementOperation,
  target: OwnerRetirementOperation,
  visited = new Set<OwnerRetirementOperation>(),
): boolean {
  if (operation === target) return true;
  if (visited.has(operation)) return false;

  visited.add(operation);

  for (const dependency of operation.dependencies)
    if (retirementDependsOn(dependency, target, visited)) return true;

  return false;
}

function ownerAncestorDistance(
  ancestor: Owner<RuntimeServices>,
  descendant: Owner<RuntimeServices>,
): number | undefined {
  let distance = 0;

  for (let current: Owner<RuntimeServices> | null = descendant; current; current = current.parent) {
    if (current === ancestor) return distance;

    distance++;
  }

  return undefined;
}

function dependOnOwnerRetirement(
  operation: OwnerRetirementOperation,
  dependency: OwnerRetirementOperation,
  dependencySlot?: CleanupFailureSlot,
): void {
  if (operation.settled || operation.dependencies.has(dependency)) return;

  const slot: CleanupFailureSlot = dependencySlot ?? {
    asynchronous: false,
    incomplete: false,
    state: "pending",
  };

  if (!dependencySlot) operation.failures.push(slot);

  if (operation === dependency || retirementDependsOn(dependency, operation)) {
    storeRetirementCycleFault(operation, slot, operation.initiator);

    return;
  }

  slot.asynchronous = true;
  slot.incomplete = dependency.incomplete;
  slot.reportable = dependencySlot ? dependency.mode !== "sync" : false;
  operation.incomplete ||= dependency.incomplete;

  operation.dependencies.add(dependency);
  operation.dependencySlots.set(dependency, slot);

  operation.pending++;

  try {
    nativeReflectApply(nativePromiseThen, dependency.promise, [
      () => {
        slot.state = "fulfilled";
        operation.pending--;
        finishOwnerRetirement(operation);
      },
      (reason: unknown) => {
        slot.state = "rejected";
        slot.reason = reason;
        slot.incomplete = dependency.incomplete;
        slot.causes =
          reason instanceof AggregateError && reason.message === "Component cleanup failed"
            ? [...reason.errors]
            : [reason];

        slot.physicalFailure?.(slot.causes, dependency.initiator);
        operation.incomplete ||= dependency.incomplete;
        operation.pending--;
        finishOwnerRetirement(operation);
      },
    ]);
  } catch (reason) {
    operation.pending--;
    storeObservationFault(operation, slot, operation.initiator, reason);
  }
}

function retirementDepth(initiator: Owner<RuntimeServices>): number | undefined {
  let depth = 0;

  for (let parent = initiator.parent; parent; parent = parent.parent) {
    if (parent.context !== initiator.context) return undefined;

    depth++;
  }

  return depth;
}

function registerOwnerRetirement(operation: OwnerRetirementOperation): void {
  const { initiator } = operation;
  const active = ownerRetirementOperations.get(initiator.context);

  if (!active) {
    ownerRetirementOperations.set(initiator.context, {
      operations: new Set([operation]),
      sharedDepth: retirementDepth(initiator),
    });

    return;
  }

  const { sharedDepth } = active;

  if (sharedDepth !== undefined && sharedDepth === retirementDepth(initiator)) {
    active.operations.add(operation);

    return;
  }

  active.sharedDepth = undefined;
  const pending = [...active.operations].filter((candidate) => !candidate.settled);
  const ancestors = pending
    .map((candidate) => ({
      operation: candidate,
      distance: ownerAncestorDistance(candidate.initiator, operation.initiator),
    }))
    .filter(
      (candidate): candidate is { operation: OwnerRetirementOperation; distance: number } =>
        candidate.distance !== undefined,
    )
    .sort((left, right) => left.distance - right.distance);

  active.operations.add(operation);

  if (ancestors.length) {
    dependOnOwnerRetirement(ancestors[0]!.operation, operation);

    return;
  }

  for (const candidate of pending) {
    if (ownerAncestorDistance(operation.initiator, candidate.initiator) === undefined) continue;

    const hasIntermediateOperation =
      sharedDepth === undefined &&
      pending.some(
        (intermediate) =>
          intermediate !== candidate &&
          ownerAncestorDistance(operation.initiator, intermediate.initiator) !== undefined &&
          ownerAncestorDistance(intermediate.initiator, candidate.initiator) !== undefined,
      );

    if (!hasIntermediateOperation) dependOnOwnerRetirement(operation, candidate);
  }
}

function makeOwnerRetirementOperation(
  initiator: Owner<RuntimeServices>,
  mode: OwnerRetirementMode,
  reportSynchronous: boolean,
): OwnerRetirementOperation {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new nativePromiseConstructor<void>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });

  const operation: OwnerRetirementOperation = {
    initiator,
    mode,
    reportSynchronous,
    failures: [],
    promise,
    dependencies: new Set(),
    dependencySlots: new Map(),
    developmentOwners: new Set(),
    developmentOwnerMemberships: new Map(),
    resolve: resolve!,
    reject: reject!,
    pending: 0,
    teardownFinished: false,
    incomplete: false,
    settled: false,
    hasSynchronousFailure: false,
    synchronousReported: false,
    asynchronousReported: false,
  };

  ownerRetirementByPromise.set(promise, operation);

  return operation;
}

function cleanupFailureAggregate(
  failures: readonly CleanupFailureSlot[],
  message: string,
): AggregateError | undefined {
  const reasons = failures
    .filter((failure) => failure.state === "rejected")
    .flatMap((failure) => failure.causes ?? [failure.reason]);

  return reasons.length ? new AggregateError(reasons, message) : undefined;
}

function reportRetirementFailures(
  operation: OwnerRetirementOperation,
  failures: readonly CleanupFailureSlot[],
): { readonly threw: boolean; readonly reason?: unknown } {
  const aggregate = cleanupFailureAggregate(failures, "Component cleanup failed");

  if (!aggregate) return { threw: false };

  try {
    reportFault(operation.initiator, aggregate);

    return { threw: false };
  } catch (reason) {
    storeReporterFault(operation, reason);

    return { threw: true, reason };
  }
}

function finishOwnerRetirement(operation: OwnerRetirementOperation): void {
  if (operation.settled || !operation.teardownFinished || operation.pending !== 0) return;

  operation.settled = true;
  const aggregate = cleanupFailureAggregate(operation.failures, "Component cleanup failed");
  const active = ownerRetirementOperations.get(operation.initiator.context);

  active?.operations.delete(operation);

  if (active?.operations.size === 0) ownerRetirementOperations.delete(operation.initiator.context);
  operation.dependencies.clear();
  operation.dependencySlots.clear();

  for (const owner of operation.developmentOwners)
    recordOwnerDevelopmentFinalTransition(owner, operation, aggregate);

  if (operation.mode === "join" && aggregate) operation.reject(aggregate);
  else if (aggregate) operation.reject(aggregate);
  else operation.resolve();

  for (const owner of operation.developmentOwners) observeOwnerDevelopmentJoin(owner, operation);

  operation.developmentOwners.clear();
  operation.developmentOwnerMemberships.clear();

  if (operation.mode !== "sync" || operation.asynchronousReported) return;

  const asynchronousFailures = operation.failures.filter(
    (failure) => failure.asynchronous && failure.reportable !== false,
  );

  if (asynchronousFailures.length) {
    operation.asynchronousReported = true;
    reportRetirementFailures(operation, asynchronousFailures);
  }
}

/** @internal Contains no references to the render, its Owner or the adopted Store. */
export interface ChannelSampleWindow {
  attaching: boolean;
  tracked: boolean;
  accepted: boolean;
  lost: boolean;
}

type RetainSample = (window: ChannelSampleWindow) => () => boolean;

// This helper must not close over the render frame. Even an excluded nested
// Observer can keep its own immutable dependency until it retracks or retires.
function witnessScalarAccess(window: ChannelSampleWindow): void {
  let first = true;
  let accepted = false;
  const marker = new Signal.State(false, {
    label: "Claimed scalar access",
    [Signal.subtle.watched]() {
      if (!first) return;
      first = false;

      if (window.attaching) {
        accepted = true;
        window.accepted = true;
      }
    },
    [Signal.subtle.unwatched]() {
      if (accepted) window.lost = true;
    },
  });

  marker.get();
}

interface RenderExecution {
  readonly owner: Owner<RuntimeServices>;
  readonly scheduled: boolean;
  readonly retainSample?: RetainSample;
  queryRead?: () => void;
  channelRead?: (target: object, claimedStore: object) => void;
}

/** @internal Report only a successful passive Channel value read in the exact scheduled frame. */
export function recordPageChannelValueRead(
  owner: Owner,
  target: object,
  claimedStore: object,
): void {
  const frame = renderOwners.at(-1);

  if (
    frame?.owner === owner &&
    frame.channelRead &&
    !isExecutingCleanup() &&
    Signal.subtle.currentComputed() === null
  )
    frame.channelRead(target, claimedStore);
}

/** @internal Witness the successful read of a published, resumed Query accessor. */
export function recordResumedQueryRead(owner: Owner): void {
  const frame = renderOwners.at(-1);

  if (
    frame?.owner === owner &&
    frame.queryRead &&
    !isExecutingCleanup() &&
    Signal.subtle.currentComputed() === null
  )
    frame.queryRead();
}

/** @internal Track one synchronous child expression without changing its observer or rereading it. */
export function readClaimedScalarChild(
  owner: Owner,
  read: () => unknown,
  matches: "query" | ((target: object, claimedStore: object) => boolean),
  retain: (current: () => boolean | undefined) => void,
): unknown {
  const frame = renderOwners.at(-1);

  if (frame?.owner !== owner || !frame.retainSample) return read();

  if (frame.channelRead || frame.queryRead)
    throw new RenderFault("resume-claim", "A claimed scalar reused its active render frame");

  const window: ChannelSampleWindow = {
    attaching: false,
    tracked: false,
    accepted: false,
    lost: false,
  };
  const valid = frame.retainSample(window);
  let observed = false;

  const witness = () => {
    witnessScalarAccess(window);
    observed = true;
  };

  if (matches === "query") frame.queryRead = witness;
  else
    frame.channelRead = (target, store) => {
      if (matches(target, store)) witness();
    };

  try {
    const value = read();

    if (observed && (typeof value === "string" || typeof value === "number")) {
      retain(() => {
        if (!window.tracked) return false;
        if (!window.accepted) return undefined;
        return !window.lost && valid();
      });
    }

    return value;
  } finally {
    delete frame.channelRead;
    delete frame.queryRead;
  }
}

const renderOwners: RenderExecution[] = [];

/** Identify synchronous body execution, including opaque calls into another owner's binding. */
export function isExecutingBody(): boolean {
  return bodyDepth > 0;
}

/** Identify user cleanup, which may read but must not acquire render dependencies. */
export function isExecutingCleanup(): boolean {
  return cleanupDepth > 0;
}

/** Scope only the synchronous body stack; asynchronous ownership remains explicit. */
export function runComponentBody<T>(run: () => T): T {
  bodyDepth++;

  try {
    return run();
  } finally {
    bodyDepth--;
  }
}

/** Scope synchronous reads performed by a component render or scheduled render task. */
export function runRenderContext<T>(owner: Owner<RuntimeServices>, run: () => T): T {
  owner.assertActive();

  renderOwners.push({ owner, scheduled: false });

  try {
    return run();
  } finally {
    renderOwners.pop();
  }
}

/** Scope a scheduler render task even when it runs during another component setup. */
export function runScheduledRenderContext<T>(
  owner: Owner<RuntimeServices>,
  run: () => T,
  retainSample: RetainSample,
): T {
  owner.assertActive();

  renderOwners.push({ owner, scheduled: true, retainSample });

  try {
    return run();
  } finally {
    renderOwners.pop();
  }
}

/** Current document render owner, used by document-only query and async composition. */
export function currentRenderOwner(): Owner | undefined {
  const owner = renderOwners[renderOwners.length - 1]?.owner;

  return owner && isDocumentOwner(owner) ? owner : undefined;
}

/** Identify a scheduler render pass that can suspend on reset-unavailable data. */
export function isScheduledRender(owner: Owner<RuntimeServices>): boolean {
  const current = renderOwners[renderOwners.length - 1];

  return current?.owner === owner && current.scheduled;
}

/** A rendering contract violation, routed through the owning component's boundary. */
export class RenderFault extends Error {
  /** Stable category suitable for tests and diagnostic presentation. */
  readonly kind: string;

  /** Create a rendering fault with a human-readable explanation. */
  constructor(kind: string, message: string) {
    super(message);

    this.name = "RenderFault";
    this.kind = kind;
  }
}

/** @internal A cleanup return could not be observed; its work may still be running. */
class CleanupObservationFault extends Error {
  readonly kind = "cleanup-observation";
  readonly incomplete = true;
  readonly cause: unknown;

  constructor(cause: unknown) {
    super("Cleanup observation failed; retirement is incomplete");

    this.name = "CleanupObservationFault";
    this.cause = cause;
  }
}

class CleanupRetirementCycleFault extends Error {
  readonly kind = "cleanup-retirement-cycle";
  readonly incomplete = true;

  constructor() {
    super("Cleanup cannot wait for its own retirement operation");

    this.name = "CleanupRetirementCycleFault";
  }
}

/** Internal control-flow signal after a boundary routes a stale render to loading. */
export class ResetRenderSuspension extends Error {
  constructor() {
    super("A query source is unavailable while its reset recovery is pending");

    this.name = "ResetRenderSuspension";
  }
}

/** @internal Services used by the shared owner, tracking and scheduling machinery. */
export interface RuntimeServices {
  /** Private host session authority, revoked synchronously before cleanup begins. */
  executionGate?: RuntimeExecutionGate;
  /** Private host installation barrier, present only for an explicit terminal root. */
  installation?: RuntimeInstallation;
  /** Root-owned compatible update state, bound before component bodies execute. */
  compatible?: CompatibleRuntimeState;
  /** Native target; omitted for existing browser roots. */
  readonly target?: "browser" | "server" | "terminal-cli";
  /** Delivers faults that no component boundary handled. */
  readonly onError: (error: unknown) => void;
  /** Delivers development diagnostics. */
  readonly warn: (message: string) => void;
  /** Executes native updates and ordered effects. */
  scheduler: Scheduler;
  /** Monotonically increasing instance generation within this tree. */
  nextGeneration: number;
}

/** @internal Complete one terminal native installation or revoke its root on failure. */
export interface RuntimeInstallation {
  finish(): void;

  fail(error: unknown): never;
}

/** Document-scoped services retain real browser/server construction and containment. */
export interface RuntimeContext extends RuntimeServices {
  /** Native target; omitted for existing browser roots. */
  readonly target?: "browser" | "server";
  /** One request-local API scope shared by every server owner in this tree. */
  readonly requestApiScope?: RequestApiScope;
  /** Root document shared by runtime services; native allocation follows the actual Owner. */
  readonly document: Document;
  /** Root whose containment defines a permitted bound-element move. */
  readonly container: Element | Document;
}

/** @internal Narrow only a context that actually owns document services. */
export function isDocumentOwner(owner: Owner<RuntimeServices>): owner is Owner {
  return "document" in owner.context && "container" in owner.context;
}

/**
 * Resolve native allocation through the actual Owner's inherited template content.
 * The fragment reference follows native adoption without replacing shared runtime services.
 * @internal
 * @param owner An actual document Owner, including descendants of a template occurrence.
 * @returns The current content document, or the shared root document outside a template.
 * @throws {RenderFault} If the receiver is not an actual Runtime Owner.
 */
export function ownerCreationDocument(owner: Owner): Document {
  if (!actualOwnerInstances.has(owner))
    throw new RenderFault("owner-document", "Native creation requires an actual Runtime Owner");

  consumeStagedCreationInheritance(owner);
  let creation = ownerTemplateContents.get(owner);

  if (!creation) {
    for (let parent = owner.parent; parent; parent = parent.parent) {
      creation = ownerTemplateContents.get(parent);
      if (!creation) continue;
      ownerTemplateContents.set(owner, creation);
      break;
    }
  }

  return creation?.content.ownerDocument ?? owner.context.document;
}

/**
 * Bind one freshly constructed template occurrence to its actual content fragment.
 * Descendant Owners inherit this fragment while retaining the same RuntimeContext.
 * @internal
 * @param owner The fresh template occurrence Owner.
 * @param template The actual created or claimed HTML template.
 * @throws {RenderFault} If the Owner is not building, is already bound, or the node is not a template.
 */
export function installTemplateCreationDocument(owner: Owner, template: HTMLTemplateElement): void {
  owner.assertActive();

  if (
    !actualOwnerInstances.has(owner) ||
    owner.state !== "building" ||
    ownerTemplateContents.get(owner)?.owner === owner ||
    template.namespaceURI !== "http://www.w3.org/1999/xhtml" ||
    template.localName !== "template" ||
    template.content.nodeType !== 11
  )
    throw new RenderFault(
      "owner-document",
      "Template creation requires a fresh actual Owner and its native content fragment",
    );

  associateTemplateContent(owner, template);

  const inherited = ownerTemplateContents.get(owner);
  const creation = { owner, template, content: template.content };

  consumeStagedCreationInheritance(owner);
  ownerTemplateContents.set(owner, creation);
  rebaseUnconsumedStagedCreation(owner, inherited, creation);
}

/**
 * Record native template ancestry without granting rendered-root membership.
 * Membership still follows the actual host placement, including nested templates.
 * @internal
 */
export function associateTemplateContent(owner: Owner, template: HTMLTemplateElement): void {
  if (
    !actualOwnerInstances.has(owner) ||
    template.namespaceURI !== "http://www.w3.org/1999/xhtml" ||
    template.localName !== "template" ||
    template.content.nodeType !== 11
  )
    throw new RenderFault("owner-document", "Template ancestry requires an actual native template");

  templateContentHosts.set(template.content, template);
}

function discoverTemplateContentHost(
  root: Node,
  fragment: DocumentFragment,
): HTMLTemplateElement | undefined {
  const pending: Node[] = [root];
  const seen = new Set<Node>();

  while (pending.length) {
    const node = pending.pop()!;

    if (seen.has(node)) continue;

    seen.add(node);

    if (node.nodeType === 1) {
      const element = node as Element;

      if (
        element.namespaceURI === "http://www.w3.org/1999/xhtml" &&
        element.localName === "template"
      ) {
        const template = element as HTMLTemplateElement;
        const content = template.content;

        templateContentHosts.set(content, template);

        if (content === fragment) return template;

        pending.push(content);
      }
    }

    for (let index = node.childNodes.length - 1; index >= 0; index--)
      pending.push(node.childNodes.item(index)!);
  }

  return undefined;
}

function actualTemplateHost(
  root: Node,
  fragment: DocumentFragment,
): HTMLTemplateElement | undefined {
  const known = templateContentHosts.get(fragment);

  return known?.content === fragment ? known : discoverTemplateContentHost(root, fragment);
}

/**
 * Observe this element's actual containing template chain and rendered root.
 * A building Owner's known content is observed before append, but never grants
 * membership to a disconnected node.
 * @internal
 */
export function ownerNativeObservationRoots(owner: Owner, element: Element): readonly Node[] {
  if (!actualOwnerInstances.has(owner))
    throw new RenderFault("owner-document", "Native observation requires an actual Runtime Owner");

  const root = owner.context.container;

  if (root.contains(element)) return [root];

  const roots: Node[] = [root];
  const seen = new Set<Node>();
  let current: Node | null = element;
  let usedCreationContent = false;

  while (current && !seen.has(current)) {
    if (root.contains(current)) break;

    seen.add(current);

    if (current.parentNode) {
      current = current.parentNode;

      continue;
    }

    if (current.nodeType === 11) {
      const fragment = current as DocumentFragment;

      roots.push(fragment);
      current = actualTemplateHost(root, fragment) ?? null;

      continue;
    }

    if (owner.state === "building" && !usedCreationContent) {
      usedCreationContent = true;
      current = ownerTemplateContents.get(owner)?.content ?? null;
    } else current = null;
  }

  return roots;
}

/**
 * Check actual rendered-root placement through ordinary parents and template hosts.
 * A template association alone cannot admit a detached or outside-root node.
 * @internal
 */
export function ownerContainsNode(owner: Owner, node: Node): boolean {
  if (!actualOwnerInstances.has(owner))
    throw new RenderFault("owner-document", "Native membership requires an actual Runtime Owner");

  const root = owner.context.container;

  if (root.contains(node)) return true;

  const seen = new Set<Node>();
  let current: Node | null = node;

  while (current && !seen.has(current)) {
    if (root.contains(current)) return true;

    seen.add(current);

    if (current.parentNode) {
      current = current.parentNode;

      continue;
    }

    if (current.nodeType !== 11) return false;

    current = actualTemplateHost(root, current as DocumentFragment) ?? null;
  }

  return false;
}

/** @internal Shared root eligibility; closing a host session cannot be reversed. */
export interface RuntimeExecutionGate {
  readonly open: boolean;
}

export type QueryReadKind = "metadata" | "value";

/** Waiting-state capability inherited by descendants of an explicit async boundary. */
export interface AsyncBoundaryHost<Context extends RuntimeServices = RuntimeContext> {
  /** Lifetime whose waiting view owns pending descendants. */
  readonly owner: Owner<Context>;

  /** Keep content uncommitted until an owned render wait completes. */
  capture(owner: Owner<Context>, promise: Promise<unknown>): void;

  /** Retain a source and observe value only when the owner consumes its value or awaits it. */
  consumeQuery<T>(
    owner: Owner<Context>,
    graph: Graph,
    store: QueryStore<T, unknown>,
    kind: QueryReadKind,
  ): void;

  /** Route reset-unavailable scheduled reads to loading; reject callback reads clearly. */
  assertQueryReadable<T>(owner: Owner<Context>, graph: Graph, store: QueryStore<T, unknown>): void;
}

/** Internal style activation follows the same Owner transitions as effects. */
export interface OwnerStyleLifecycle<Context extends RuntimeServices = RuntimeContext> {
  /** Activate this Owner's direct stylesheet references after DOM commit. */
  committed(owner: Owner<Context>, ownerId: string): void;

  /** Drop only this Owner's active stylesheet references while suspended. */
  suspended(owner: Owner<Context>, ownerId: string): void;

  /** Restore this Owner's stylesheet references when resumed. */
  resumed(owner: Owner<Context>, ownerId: string): void;

  /** Release this Owner's stylesheet binding after descendants are destroyed. */
  released(owner: Owner<Context>, ownerId: string): void;
}

/** Internal resources that must stop after subtree cleanup and restart before effects. */
export interface OwnerResourceLifecycle {
  /** Tear down a native resource after the complete subtree has suspended. */
  suspended(): void;

  /** Recreate a native resource after ordinary owner work has resumed. */
  resumed(): void;
}

const resourceLifecycles = new WeakMap<Owner<RuntimeServices>, Set<OwnerResourceLifecycle>>();

interface NativeTableRemoval {
  readonly context: RuntimeServices;
  readonly parent: Node;
  readonly child: Node;
  readonly previous: NativeTableRemoval | undefined;
  retirement?: Promise<void>;
  finish?: () => void;
}

let activeTableRemoval: NativeTableRemoval | undefined;

/** @internal A trusted iframe pagehide can dispose the row before removeChild returns. */
export function removeNativeTableChild(context: RuntimeServices, parent: Node, child: Node): void {
  const removal: NativeTableRemoval = { context, parent, child, previous: activeTableRemoval };

  activeTableRemoval = removal;

  try {
    parent.removeChild(child);
  } finally {
    activeTableRemoval = removal.previous;
    removal.finish?.();
  }
}

function joinTableRemoval(
  context: RuntimeServices,
  parent: Node,
  child: Node,
): Promise<void> | undefined {
  for (let current = activeTableRemoval; current; current = current.previous) {
    if (current.child !== child || current.parent !== parent || current.context !== context)
      continue;

    const removal = current;

    removal.retirement ??= new nativePromiseConstructor<void>((resolve, reject) => {
      removal.finish = () => {
        try {
          // If the original call failed before detaching, cleanup still owns the remaining node.
          child.parentNode?.removeChild(child);
          resolve();
        } catch (error) {
          reject(error);
        }
      };
    });

    return removal.retirement;
  }

  return undefined;
}

/**
 * Explicit component lifetime. Compiler-generated continuations retain this
 * object rather than extending an ambient owner across an await.
 */
export class Owner<Context extends RuntimeServices = RuntimeContext> {
  /** Runtime services shared with the owning root. */
  readonly context: Context;
  /** First disposal entry owns reporting mode and every later join. */
  private retirementOperation?: OwnerRetirementOperation;
  /** Parent lifetime; null identifies the mounted application root. */
  private parentOwner: Owner<Context> | null;
  /** Logical tree slot, independent of this instance generation. */
  readonly identity: string;
  /** Unique instance generation used to reject stale capabilities. */
  readonly generation: number;
  /** Children in render order. */
  readonly children: Owner<Context>[] = [];
  /** Native nodes constructed by this component and removed at destruction. */
  readonly nodes = new Set<Node>();
  /** Required-reference checks run after the component's first effect pass. */
  readonly publicationChecks = new Set<() => void>();
  /** Current phase of this lifetime. */
  state: OwnerState = "building";
  /** True while the component body, including its async continuation, executes. */
  executingBody = true;
  /** Closest boundary at this owner, if one was installed. */
  errorHandler: ((error: unknown) => void) | undefined;
  /** Closest explicit async waiting boundary, inherited by newly created children. */
  asyncBoundary: AsyncBoundaryHost<Context> | undefined;
  /** Delay browser activation while this owner belongs to an incomplete async tree. */
  commitDeferred = false;
  /** Internal route-host preparation flag; authored trees retain eager structural setup. */
  deferStructural = false;
  private readonly controller: AbortController;
  private readonly cleanups: OwnerCleanupRegistration[] = [];
  private readonly releases: OwnerCleanupRegistration[] = [];
  private readonly commits: (() => void)[] = [];
  private styleLifecycle:
    | {
        readonly lifecycle: OwnerStyleLifecycle<Context>;
        readonly ownerId: string;
        readonly release: OwnerCleanupRegistration;
      }
    | undefined;

  /** Create a fresh lifetime attached to its parent's rendered child order. */
  constructor(
    context: Context,
    parent: Owner<Context> | null,
    identity: string,
    developmentOrigin?: DevelopmentOriginBinding,
    creationStage?: OwnerConstructionStage,
  ) {
    validateOwnerConstructionStage(creationStage, context, parent);
    acquirePhysicalOwner(this, context, parent);

    try {
      this.context = context;
      this.parentOwner = parent;

      const templateContent = parent && ownerTemplateContents.get(parent);

      if (templateContent) ownerTemplateContents.set(this, templateContent);

      this.identity = identity;
      this.controller = new AbortController();
      this.generation = context.nextGeneration++;
      this.asyncBoundary = parent?.asyncBoundary;

      parent?.assertActive();

      parent?.children.push(this);

      completePhysicalOwnerConstruction(this);
      actualOwnerInstances.add(this);

      if (creationStage !== undefined && isDocumentOwner(this))
        recordStagedCreationInheritance(this, creationStage);

      const parentRetention = parent && readOwnerDevelopmentRetention(parent);

      if (developmentOrigin)
        associateDevelopmentOwnerFromOrigin(this, developmentOrigin, parentRetention?.root);
      else if (parentRetention) {
        if (isDevelopmentOwnerSourceSuppressed(parent!)) {
          try {
            recordDevelopmentObservationDebt(
              undefined,
              parentRetention.root,
              undefined,
              this,
              new TypeError("Owner construction cannot inherit source from a suppressed callback"),
            );
          } catch {
            // Preserve ordinary child construction when its source is unproved.
          }
        } else inheritDevelopmentOwnerRetention(this, parentRetention);
      }
    } catch (error) {
      if (isDocumentOwner(this)) consumeStagedCreationInheritance(this);
      failPhysicalOwnerConstruction(this, error);

      throw error;
    }
  }

  /** Parent lifetime; route hosts may reparent only a suspended retained subtree. */
  get parent(): Owner<Context> | null {
    return this.parentOwner;
  }

  /**
   * Move a suspended subtree under another owner in the same runtime tree.
   * This is an integration seam for retained route entries, not an authored API.
   */
  reparent(parent: Owner<Context>): void {
    if (this.state !== "suspended")
      throw new RenderFault("owner-state", "Only suspended owners can be reparented");

    parent.assertActive();

    if (parent.state !== "mounted")
      throw new RenderFault("owner-state", "A retained owner requires a mounted parent");

    if (parent.context !== this.context)
      throw new RenderFault("owner-parent", "Owners from different runtimes cannot be reparented");

    for (let current: Owner<Context> | null = parent; current; current = current.parent) {
      if (current === this)
        throw new RenderFault("owner-parent", "An owner cannot be reparented beneath its subtree");
    }

    if (this.parentOwner === parent) return;
    consumeStagedCreationSubtree(this);

    if (this.parentOwner) {
      const index = this.parentOwner.children.indexOf(this);

      if (index >= 0) this.parentOwner.children.splice(index, 1);
    }

    const active = ownerRetirementOperations.get(this.context);

    if (active) active.sharedDepth = undefined;

    this.parentOwner = parent;

    parent.children.push(this);
  }

  /** Signal aborted immediately when teardown starts, with its cancellation reason. */
  get signal(): AbortSignal {
    return this.controller.signal;
  }

  /** Reject capabilities used after teardown started. */
  assertActive(): void {
    if (
      !physicalOwnerAdmissionOpen(this) ||
      this.context.executionGate?.open === false ||
      this.state === "cleaning" ||
      this.state === "destroyed"
    ) {
      throw new RenderFault("disposed", `Component ${this.identity} is no longer active`);
    }
  }

  /** @internal Whether shared work may enter this lifetime and its ancestors. */
  isDispatchEligible(): boolean {
    if (!physicalOwnerAdmissionOpen(this) || this.context.executionGate?.open === false)
      return false;

    if (this.state === "suspended" || this.state === "cleaning" || this.state === "destroyed")
      return false;

    for (let current: Owner<Context> | null = this.parent; current; current = current.parent) {
      if (
        current.state === "suspended" ||
        current.state === "cleaning" ||
        current.state === "destroyed"
      )
        return false;
    }

    return true;
  }

  /** Reject public reads after final destruction; cleanup reads remain permitted. */
  assertReadable(): void {
    if (this.state === "destroyed") {
      throw new RenderFault("disposed", `Component ${this.identity} was destroyed`);
    }
  }

  /** Whether this lifetime and every ancestor have installed their complete content. */
  isCommitted(): boolean {
    if (!this.isDispatchEligible() || this.state !== "mounted" || this.commitDeferred) return false;

    let current: Owner<Context> | null = this.parent;

    while (current) {
      if (current.state !== "mounted" || current.commitDeferred) return false;

      current = current.parent;
    }

    return true;
  }

  /** Pause this lifetime and its descendants while retaining their DOM and state. */
  suspend(): void {
    if (this.state !== "mounted") return;

    this.context.scheduler.suspend(this);
  }

  /** Resume a suspended lifetime and refresh its DOM and effects without rerunning bodies. */
  resume(): void {
    if (this.state !== "suspended") return;

    this.context.scheduler.resume(this);
  }

  /**
   * Register author cleanup, executed before descendants and in reverse order.
   *
   * A non-function callback throws a synchronous TypeError during development.
   * Owner admission runs first and throws RenderFault when this Owner is disposed.
   * Primitive returns are ignored; object and function returns use native Promise
   * observation and can make retirement incomplete.
   *
   * @throws {RenderFault} When this Owner is no longer active, before callback validation.
   * @throws {TypeError} In development when cleanup is not a function.
   */
  onCleanup(cleanup: () => unknown): void {
    this.assertActive();

    if (typeof __HESPERIA_DEV__ !== "undefined" && __HESPERIA_DEV__) {
      if (typeof cleanup !== "function") {
        throw new TypeError("HES-DEV-OWNER-CLEANUP: onCleanup() expects cleanup to be a function");
      }
    }

    this.cleanups.push(
      registerOwnerCleanup(this as Owner<RuntimeServices>, cleanup, "late-task", true),
    );
  }

  /** @internal Register one effect cleanup whose actual task is reserved by Scheduler. */
  onEffectCleanup(cleanup: () => unknown): void {
    this.assertActive();

    this.cleanups.push(
      registerOwnerCleanup(this as Owner<RuntimeServices>, cleanup, "effect-cleanup", true),
    );
  }

  /**
   * Register a resource release after descendant destruction.
   *
   * In development, a non-function callback throws synchronously after the
   * disposed-owner check.
   *
   * @throws {RenderFault} When this Owner is no longer active, before validation.
   * @throws {TypeError} In development when release is not a function.
   */
  onRelease(release: () => void): void {
    this.assertActive();

    if (typeof release !== "function") {
      if (typeof __HESPERIA_DEV__ !== "undefined" && __HESPERIA_DEV__) {
        throw new TypeError("HES-DEV-OWNER-RELEASE: onRelease() expects release to be a function");
      }
    }

    this.releases.push(registerOwnerCleanup(this as Owner<RuntimeServices>, release, "late-task"));
  }

  /**
   * Register activation work; runs once after this owner's complete DOM is installed.
   *
   * In development, a non-function callback throws synchronously after the
   * disposed-owner check and before immediate invocation or queueing.
   *
   * @throws {RenderFault} When this Owner is no longer active, before validation.
   * @throws {TypeError} In development when run is not a function.
   */
  onCommit(run: () => void): void {
    this.assertActive();

    if (typeof __HESPERIA_DEV__ !== "undefined" && __HESPERIA_DEV__) {
      if (typeof run !== "function") {
        throw new TypeError("HES-DEV-OWNER-COMMIT: onCommit() expects run to be a function");
      }
    }

    if (this.state === "mounted") run();
    else this.commits.push(run);
  }

  /**
   * Bind one compiler-emitted style definition to this actual Owner instance.
   * Runtime-only seam; each Owner has at most one generated definition binding.
   */
  bindStyleLifecycle(lifecycle: OwnerStyleLifecycle<Context>, ownerId: string): void {
    this.assertActive();

    if (this.state !== "building")
      throw new RenderFault("style-owner-state", "Styles must bind while an Owner is building");

    const existing = this.styleLifecycle;

    if (existing) {
      if (existing.lifecycle === lifecycle && existing.ownerId === ownerId) return;

      throw new RenderFault(
        "style-owner-binding",
        "An Owner cannot bind multiple style definitions",
      );
    }

    this.styleLifecycle = {
      lifecycle,
      ownerId,
      release: registerOwnerCleanup(
        this as Owner<RuntimeServices>,
        () => lifecycle.released(this, ownerId),
        "late-task",
      ),
    };
  }

  /** Notify the style runtime after Scheduler has suspended this Owner. */
  suspendStyles(): void {
    const binding = this.styleLifecycle;

    if (binding) binding.lifecycle.suspended(this, binding.ownerId);
  }

  /** Notify the style runtime after Scheduler has resumed this Owner. */
  resumeStyles(): void {
    const binding = this.styleLifecycle;

    if (binding) binding.lifecycle.resumed(this, binding.ownerId);
  }

  /** Mark installed DOM and all completed child bodies eligible for effects. */
  commit(): void {
    this.assertActive();

    if (this.commitDeferred) return;

    if (this.state === "mounted") {
      // A parent can have committed while a staged child was deliberately
      // deferred. Walk through mounted structural owners so a staged child
      // that has since become ready can commit; suspended retained subtrees
      // stay paused until an explicit resume handshake.
      for (const child of this.children) {
        if (!this.isDispatchEligible()) return;

        if (child.state === "cleaning" || child.state === "destroyed") continue;

        if (child.state === "building" || child.state === "mounted") child.commit();
      }

      return;
    }

    this.executingBody = false;
    this.state = "mounted";

    if (this.styleLifecycle) {
      this.styleLifecycle.lifecycle.committed(this, this.styleLifecycle.ownerId);
    }

    for (const child of this.children) {
      if (!this.isDispatchEligible()) return;

      if (child.state === "cleaning" || child.state === "destroyed") continue;

      child.commit();
    }

    for (const run of this.commits.splice(0)) {
      if (!this.isDispatchEligible()) return;

      run();
    }
  }

  /**
   * Revoke publication synchronously, then join every observable cleanup tail.
   * The first disposal entry fixes this lifetime's reporting behavior.
   */
  dispose(reason: unknown = new RenderFault("cancelled", "Component removed")): Promise<void> {
    return this.startRetirement("join", reason, false).promise;
  }

  /** Revoke synchronously and report failures through the existing Owner route. */
  disposeSync(reason: unknown = new RenderFault("cancelled", "Component removed")): void {
    this.startRetirement("sync", reason, true);
  }

  /** @internal Dispose synchronously while a host retains immediate failures. */
  disposeWithErrors(reason: unknown): readonly unknown[] {
    const existing = this.retirementOperation;

    // Authentication attach can close the root before returning its detach
    // function. Setup failure must drain that callback into the original join.
    if (existing && !existing.settled && this.parentOwner === null)
      this.retireDataBinding(reason, existing);

    const operation = this.startRetirement("sync", reason, false);

    return operation.synchronousFailures
      ? operation.synchronousFailures.slice()
      : operation.failures
          .filter((failure) => !failure.asynchronous && failure.state === "rejected")
          .map((failure) => failure.reason);
  }

  private startRetirement(
    mode: OwnerRetirementMode,
    reason: unknown,
    reportSynchronous: boolean,
  ): OwnerRetirementOperation {
    if (this.retirementOperation) return this.retirementOperation;

    // The Router disposes staged and installed subtrees synchronously. During
    // that pass they belong to the routed root's existing cleanup operation.
    if (mode === "sync" && reportSynchronous) {
      for (let parent = this.parentOwner; parent; parent = parent.parentOwner) {
        const active = parent.retirementOperation;

        if (active?.closingRoutes) {
          this.destroy(reason, active);

          return active;
        }
      }
    }

    const operation = makeOwnerRetirementOperation(
      this as Owner<RuntimeServices>,
      mode,
      reportSynchronous,
    );

    this.retirementOperation = operation;
    bindOwnerRetirementAliases(this, operation);
    retainPhysicalOwnerRetirement(this, operation.promise);

    beginOwnerDevelopmentRetirement(this as Owner<RuntimeServices>, operation);

    if (mode === "sync") observeSyncRetirementPromise(operation);

    registerOwnerRetirement(operation);

    this.destroy(reason, operation);
    operation.teardownFinished = true;

    if (
      operation.mode === "sync" &&
      operation.reportSynchronous &&
      !operation.synchronousReported &&
      operation.hasSynchronousFailure
    ) {
      operation.synchronousReported = true;
      const report = reportRetirementFailures(
        operation,
        operation.failures.filter((failure) => !failure.asynchronous),
      );

      finishOwnerRetirement(operation);

      if (report.threw) throw report.reason;
    }

    finishOwnerRetirement(operation);

    return operation;
  }

  private destroy(reason: unknown, operation: OwnerRetirementOperation): void {
    if (this.retirementOperation && this.retirementOperation !== operation) {
      bindOwnerRetirementAliases(this, this.retirementOperation);
      dependOnOwnerRetirement(operation, this.retirementOperation);

      return;
    }

    this.retirementOperation = operation;
    bindOwnerRetirementAliases(this, operation);
    beginOwnerDevelopmentRetirement(this as Owner<RuntimeServices>, operation);
    closeOwnerDevelopmentMembership(this, operation);
    beginPhysicalOwnerClose(this);

    try {
      this.destroyOwned(reason, operation);
    } finally {
      finishPhysicalOwnerClose(this);
    }
  }

  private recordCleanupFailure(
    operation: OwnerRetirementOperation,
    reason: unknown,
    asynchronous = false,
    incomplete = false,
  ): void {
    operation.failures.push({
      asynchronous,
      incomplete,
      state: "rejected",
      reason,
    });

    if (!asynchronous) {
      operation.synchronousFailures?.push(reason);
      operation.hasSynchronousFailure = true;
    }

    if (incomplete) operation.incomplete = true;

    recordPhysicalOwnerCleanupFailure(this, reason);
  }

  private recordCleanupFailureAtSlot(
    operation: OwnerRetirementOperation,
    slot: CleanupFailureSlot,
    reason: unknown,
  ): void {
    preserveSynchronousFailuresBeforeOverwrite(operation, slot);

    let synchronousIndex = 0;

    if (operation.synchronousFailures) {
      for (const current of operation.failures) {
        if (current === slot) break;
        if (!current.asynchronous && current.state === "rejected") synchronousIndex++;
      }
    }

    slot.asynchronous = false;
    slot.state = "rejected";
    slot.reason = reason;
    operation.synchronousFailures?.splice(synchronousIndex, 0, reason);
    operation.hasSynchronousFailure = true;
    slot.physicalFailure?.([reason]);
  }

  private invokeCleanup(
    operation: OwnerRetirementOperation,
    cleanup: OwnerCleanupRegistration,
  ): void {
    const slot: CleanupFailureSlot = {
      asynchronous: false,
      incomplete: false,
      state: "pending",
      physicalFailure: reservePhysicalOwnerCleanupFailure(this),
    };

    operation.failures.push(slot);

    let value: unknown;

    try {
      value = cleanup.untracked ? runCleanup(cleanup.run) : cleanup.run();
    } catch (reason) {
      failOwnerCleanupAcquisition(this as Owner<RuntimeServices>, cleanup, reason);
      this.recordCleanupFailureAtSlot(operation, slot, reason);

      return;
    }

    observeOwnerCleanupAcquisition(this as Owner<RuntimeServices>, cleanup, value);

    try {
      this.observeCleanupReturn(value, operation, slot);
    } catch (reason) {
      this.recordCleanupFailureAtSlot(operation, slot, reason);
    }
  }

  private observeCleanupReturn(
    value: unknown,
    operation: OwnerRetirementOperation,
    slot: CleanupFailureSlot,
  ): void {
    if ((typeof value !== "object" || value === null) && typeof value !== "function") {
      slot.state = "fulfilled";

      return;
    }

    const dependency = ownerRetirementByPromise.get(value as Promise<void>);

    if (dependency) {
      const dependencySlot = operation.dependencySlots.get(dependency);

      if (dependencySlot) {
        preserveSynchronousFailuresBeforeOverwrite(operation, dependencySlot);

        dependencySlot.asynchronous = true;
        dependencySlot.incomplete = dependency.incomplete;
        dependencySlot.reportable = dependency.mode !== "sync";
        operation.incomplete ||= dependency.incomplete;
        const callbackIndex = operation.failures.indexOf(slot);
        const dependencyIndex = operation.failures.indexOf(dependencySlot);

        if (callbackIndex >= 0 && dependencyIndex >= 0 && callbackIndex < dependencyIndex) {
          dependencySlot.physicalFailure = slot.physicalFailure;
          operation.failures.splice(dependencyIndex, 1);
          operation.failures.splice(callbackIndex, 1, dependencySlot);
        } else if (callbackIndex >= 0) {
          operation.failures.splice(callbackIndex, 1);
        }

        return;
      }

      dependOnOwnerRetirement(operation, dependency, slot);

      return;
    }

    slot.asynchronous = true;
    operation.pending++;

    try {
      nativeReflectApply(nativePromiseThen, value, [
        () => {
          slot.state = "fulfilled";
          operation.pending--;
          finishOwnerRetirement(operation);
        },
        (reason: unknown) => {
          slot.state = "rejected";
          slot.reason = reason;
          operation.pending--;
          slot.physicalFailure?.([reason]);
          finishOwnerRetirement(operation);
        },
      ]);
    } catch (reason) {
      operation.pending--;
      storeObservationFault(operation, slot, this as Owner<RuntimeServices>, reason);
    }
  }

  private retireDataBinding(reason: unknown, operation: OwnerRetirementOperation): void {
    if (this.parentOwner !== null) return;

    try {
      for (const error of retireDataBindingRoot(this, reason))
        this.recordCleanupFailure(operation, error);
    } catch (error) {
      this.recordCleanupFailure(operation, error);
    }
  }

  private destroyOwned(reason: unknown, operation: OwnerRetirementOperation): void {
    if (this.state === "cleaning" || this.state === "destroyed") {
      this.retireDataBinding(reason, operation);

      return;
    }

    this.state = "cleaning";
    const closeAdmission = this.parentOwner === null ? mountedRouteClosers.get(this) : undefined;
    let finishAdmission: (() => void) | undefined;

    if (closeAdmission) {
      mountedRouteClosers.delete(this);

      try {
        finishAdmission = closeAdmission(reason);
      } catch (error) {
        this.recordCleanupFailure(operation, error);
      }
    }

    this.retireDataBinding(reason, operation);

    if (finishAdmission) {
      operation.closingRoutes = true;

      try {
        finishAdmission();
      } catch (error) {
        this.recordCleanupFailure(operation, error);
      } finally {
        operation.closingRoutes = false;
      }
    }

    try {
      this.controller?.abort(reason);
    } catch (error) {
      this.recordCleanupFailure(operation, error);
    }

    for (const cleanup of this.cleanups.splice(0).reverse()) this.invokeCleanup(operation, cleanup);

    for (const child of this.children.slice()) child.destroy(reason, operation);

    for (const release of this.releases.splice(0).reverse()) this.invokeCleanup(operation, release);

    if (this.styleLifecycle) {
      const binding = this.styleLifecycle;

      this.styleLifecycle = undefined;

      this.invokeCleanup(operation, binding.release);
    }

    for (const node of this.nodes) {
      try {
        const parent = node.parentNode;

        if (!parent) continue;

        const retirement = activeTableRemoval && joinTableRemoval(this.context, parent, node);

        if (!retirement) {
          parent.removeChild(node);
          continue;
        }

        const slot: CleanupFailureSlot = {
          asynchronous: true,
          incomplete: false,
          state: "pending",
          physicalFailure: reservePhysicalOwnerCleanupFailure(this),
        };

        operation.failures.push(slot);
        this.observeCleanupReturn(retirement, operation, slot);
      } catch (error) {
        this.recordCleanupFailure(operation, error);
      }
    }

    this.nodes.clear();

    this.publicationChecks.clear();

    this.commits.length = 0;

    resourceLifecycles.delete(this);

    this.state = "destroyed";

    if (this.parentOwner) {
      const index = this.parentOwner.children.indexOf(this);

      if (index >= 0) this.parentOwner.children.splice(index, 1);
    }
  }
}

/** @internal Close navigation in the original retirement even when the root closes first. */
export function registerMountedRouteClose(
  owner: Owner,
  close: (reason: unknown) => () => void,
): void {
  owner.assertActive();

  if (owner.parent !== null || mountedRouteClosers.has(owner))
    throw new TypeError("A routed application requires its own live root");

  mountedRouteClosers.set(owner, close);
}

/** Register the exact root Owner before its first component body can run. */
export function registerDevelopmentRootOwner<Context extends RuntimeServices>(
  actualOwner: Owner<Context>,
  root: DevelopmentRetentionRoot,
  identity: DevelopmentMembership,
): DevelopmentMemberRetention {
  if (!actualOwnerInstances.has(actualOwner) || actualOwner.parent !== null)
    throw new TypeError("Development root registration requires the actual Runtime root Owner");

  return associateDevelopmentOwner(actualOwner as Owner<RuntimeServices>, root, identity);
}

/** Read one authentic Owner's original retention binding for runtime-owned work. */
export function developmentOwnerRetentionFor<Context extends RuntimeServices>(
  actualOwner: Owner<Context>,
): DevelopmentOwnerRetentionV1 | undefined {
  if (!actualOwnerInstances.has(actualOwner)) return undefined;

  return readOwnerDevelopmentRetention(actualOwner as Owner<RuntimeServices>);
}

function associateDevelopmentOwner(
  owner: Owner<RuntimeServices>,
  root: DevelopmentRetentionRoot,
  identity: DevelopmentMembership,
): DevelopmentMemberRetention {
  const exactIdentity = snapshotDevelopmentMembership(identity);
  const existing = readOwnerDevelopmentRetention(owner);

  if (existing) {
    const assetAttemptId = developmentMembershipAssetAttemptId(exactIdentity);
    const current = assetAttemptId && existing.memberships.get(assetAttemptId);

    if (existing.root === root && current && sameDevelopmentMembership(current, exactIdentity))
      return existing.member;

    throw new TypeError("A Runtime Owner cannot replace its original development membership");
  }

  const assetAttemptId = developmentMembershipAssetAttemptId(exactIdentity);
  const member = registerDevelopmentReceiver(root, owner, "owner", exactIdentity);
  const memberships = new Map([[assetAttemptId, exactIdentity]]);
  const binding = Object.freeze({
    root,
    member,
    identity: exactIdentity,
    assetAttemptId,
    memberships,
  });

  setOwnerDevelopmentRetention(owner, binding);

  return member;
}

function inheritDevelopmentOwnerRetention(
  owner: Owner<RuntimeServices>,
  parent: DevelopmentOwnerRetentionV1,
): void {
  try {
    associateDevelopmentOwner(owner, parent.root, parent.identity);
  } catch (cause) {
    try {
      recordDevelopmentObservationDebt(undefined, parent.root, parent.assetAttemptId, owner, cause);
    } catch {
      // A failed source observation must not replace the original Owner construction path.
    }
  }
}

function associateDevelopmentOwnerFromOrigin(
  owner: Owner<RuntimeServices>,
  origin: DevelopmentOriginBinding,
  fallbackRoot?: DevelopmentRetentionRoot,
): void {
  const root = readDevelopmentOriginRoot(origin) ?? fallbackRoot;

  if (!root) return;

  const source = readDevelopmentOriginMembership(root, origin);

  if (!source) {
    try {
      recordDevelopmentObservationDebt(
        undefined,
        root,
        undefined,
        owner,
        new TypeError("Generated Owner origin does not retain one exact source membership"),
      );
    } catch {
      // A failed source observation must not replace the original Owner construction path.
    }

    return;
  }

  try {
    const existing = readOwnerDevelopmentRetention(owner);

    if (existing) {
      const current = existing.memberships.get(source.assetAttemptId);

      if (current) {
        if (existing.root === root && sameDevelopmentMembership(current, source.membership)) return;

        throw new TypeError("A Runtime Owner cannot replace an existing source membership");
      }

      if (
        existing.root !== root ||
        owner.signal.aborted ||
        owner.state === "cleaning" ||
        owner.state === "destroyed"
      )
        throw new TypeError(
          "A generated definition cannot extend a closed or different-root Owner",
        );

      const admitted = registerDevelopmentOwnerMembershipRecord(existing.member, origin);

      if (
        admitted.assetAttemptId !== source.assetAttemptId ||
        !sameDevelopmentMembership(admitted.membership, source.membership)
      )
        throw new TypeError("A generated Owner origin changed during membership admission");

      const memberships = new Map(existing.memberships);

      memberships.set(source.assetAttemptId, snapshotDevelopmentMembership(source.membership));
      setOwnerDevelopmentRetention(owner, Object.freeze({ ...existing, memberships }));

      return;
    }

    const member = registerDevelopmentOwnerFromOrigin(root, owner, origin);
    const identity = snapshotDevelopmentMembership(source.membership);
    const memberships = new Map([[source.assetAttemptId, identity]]);
    const binding = Object.freeze({
      root,
      member,
      identity,
      assetAttemptId: source.assetAttemptId,
      memberships,
    });

    setOwnerDevelopmentRetention(owner, binding);
  } catch (cause) {
    try {
      recordDevelopmentObservationDebt(undefined, root, source.assetAttemptId, owner, cause);
    } catch {
      // A failed source observation must not replace the original Owner construction path.
    }
  }
}

/** Add the exact source origin retained by one registered compiled definition. */
export function associateDevelopmentOwnerWithDefinitionOrigin(
  owner: Owner<RuntimeServices>,
  origin: DevelopmentOriginBinding,
): void {
  if (!actualOwnerInstances.has(owner)) return;

  associateDevelopmentOwnerFromOrigin(owner, origin, readOwnerDevelopmentRetention(owner)?.root);
}

/** Stage one real reused Owner's candidate origin until its CodeLease commits. */
export function stageOwnerDevelopmentOrigin(
  owner: Owner<RuntimeServices>,
  candidate: object,
  origin: DevelopmentOriginBinding,
): RuntimeDevelopmentOwnerOriginStage | undefined {
  if (!actualOwnerInstances.has(owner)) return undefined;

  const binding = readOwnerDevelopmentRetention(owner);

  if (!binding) return undefined;

  const source = readDevelopmentOriginMembership(binding.root, origin);

  if (!source)
    throw new TypeError("Managed candidate definition has no authenticated source membership");

  const stage = stageDevelopmentOwnerOriginRecord(owner, candidate, origin);

  developmentOwnerOriginStages.set(stage, {
    owner,
    root: binding.root,
    member: binding.member,
    membership: snapshotDevelopmentMembership(source.membership),
    assetAttemptId: source.assetAttemptId,
  });

  return stage;
}

/** Commit every staged Owner membership with its matching prepared CodeLease publication. */
export function commitOwnerDevelopmentOrigins(
  stages: readonly RuntimeDevelopmentOwnerOriginStage[],
  publishPrepared: () => void,
): boolean {
  if (stages.length === 0) {
    publishPrepared();
    return true;
  }

  const preparedByOwner = new Map<
    Owner<RuntimeServices>,
    {
      readonly holder: DevelopmentOwnerRetentionHolder;
      readonly previous: DevelopmentOwnerRetentionV1;
      readonly memberships: Map<string, DevelopmentMembership>;
    }
  >();

  for (const stage of stages) {
    const stagedOrigin = developmentOwnerOriginStages.get(stage);
    const holder = stagedOrigin && developmentOwnerRetentions.get(stagedOrigin.owner);
    const binding = holder?.current;

    if (!stagedOrigin)
      throw new TypeError("Candidate Owner batch lost one exact retained Runtime receiver");

    if (
      !holder ||
      !binding ||
      binding.root !== stagedOrigin.root ||
      binding.member !== stagedOrigin.member ||
      !actualOwnerInstances.has(stagedOrigin.owner)
    ) {
      const cause = new TypeError("Candidate Owner batch lost one exact retained Runtime receiver");

      try {
        recordDevelopmentObservationDebt(
          stagedOrigin.member,
          stagedOrigin.root,
          stagedOrigin.assetAttemptId,
          stage,
          cause,
        );
      } catch {
        // Preserve the original batch refusal when its private observer is unavailable.
      }

      throw cause;
    }

    let prepared = preparedByOwner.get(stagedOrigin.owner);

    if (!prepared) {
      prepared = {
        holder,
        previous: binding,
        memberships: new Map(binding.memberships),
      };
      preparedByOwner.set(stagedOrigin.owner, prepared);
    } else if (prepared.holder !== holder || prepared.previous !== binding) {
      throw new TypeError("Candidate Owner batch crossed a changing receiver binding");
    }

    const current = prepared.memberships.get(stagedOrigin.assetAttemptId);

    if (current && !sameDevelopmentMembership(current, stagedOrigin.membership))
      throw new TypeError("Candidate Owner batch conflicts with an existing exact membership");

    prepared.memberships.set(stagedOrigin.assetAttemptId, stagedOrigin.membership);
  }

  const preparedBindings = [...preparedByOwner.values()].map((prepared) => ({
    holder: prepared.holder,
    next: Object.freeze({ ...prepared.previous, memberships: prepared.memberships }),
  }));

  const admitted = commitDevelopmentOwnerOriginsRecord(stages, () => {
    for (let index = 0; index < preparedBindings.length; index++) {
      const prepared = preparedBindings[index]!;

      prepared.holder.current = prepared.next;
    }

    publishPrepared();

    for (let index = 0; index < stages.length; index++)
      developmentOwnerOriginStages.delete(stages[index]!);
  });

  if (!admitted) return false;

  return true;
}

/** Roll back only a candidate-origin stage that never reached its actual commit point. */
export function rollbackOwnerDevelopmentOrigin(stage: RuntimeDevelopmentOwnerOriginStage): void {
  const stagedOrigin = developmentOwnerOriginStages.get(stage);

  if (!stagedOrigin) return;

  try {
    rollbackDevelopmentOwnerOriginRecord(stage);
  } catch (cause) {
    const binding = readOwnerDevelopmentRetention(stagedOrigin.owner);

    if (binding)
      recordOwnerDevelopmentObservationDebt(binding, stage, cause, stagedOrigin.assetAttemptId);
  } finally {
    developmentOwnerOriginStages.delete(stage);
  }
}

function closeOwnerDevelopmentMembership(
  owner: Owner<RuntimeServices>,
  operation: OwnerRetirementOperation,
): void {
  const binding = readOwnerDevelopmentRetention(owner);

  if (!binding) return;

  const memberships =
    operation.developmentOwnerMemberships.get(owner) ??
    [...binding.memberships].map(([assetAttemptId, identity]) => ({ assetAttemptId, identity }));

  for (const membership of memberships) {
    try {
      closeDevelopmentMembership(binding.member, membership.assetAttemptId);
    } catch (cause) {
      recordOwnerDevelopmentObservationDebt(binding, operation, cause, membership.assetAttemptId);
    }
  }
}

function beginOwnerDevelopmentRetirement(
  owner: Owner<RuntimeServices>,
  operation: OwnerRetirementOperation,
): void {
  const binding = readOwnerDevelopmentRetention(owner);

  if (!binding) return;
  if (operation.developmentOwners.has(owner)) return;

  operation.developmentOwners.add(owner);
  const memberships = Object.freeze(
    [...binding.memberships].map(([assetAttemptId, identity]) =>
      Object.freeze({ assetAttemptId, identity }),
    ),
  );

  operation.developmentOwnerMemberships.set(owner, memberships);

  for (const membership of memberships) {
    try {
      beginDevelopmentOwnerRetirement(
        binding.member,
        membership.assetAttemptId,
        operation,
        operation.promise,
      );
    } catch (cause) {
      recordOwnerDevelopmentObservationDebt(binding, operation, cause, membership.assetAttemptId);
    }
  }
}

function recordOwnerDevelopmentFinalTransition(
  owner: Owner<RuntimeServices>,
  operation: OwnerRetirementOperation,
  aggregate: AggregateError | undefined,
): void {
  const binding = readOwnerDevelopmentRetention(owner);

  if (!binding) return;

  const memberships =
    operation.developmentOwnerMemberships.get(owner) ??
    [...binding.memberships].map(([assetAttemptId, identity]) => ({ assetAttemptId, identity }));

  const outcome: DevelopmentOwnerFinalOutcome = operation.incomplete
    ? Object.freeze({
        state: "incomplete",
        cause:
          aggregate ??
          operation.reporterFault ??
          operation.failures.find((failure) => failure.incomplete)?.reason ??
          operation.promise,
      })
    : Object.freeze({
        state: "settled",
        failures: Object.freeze(aggregate ? [...aggregate.errors] : []),
      });

  for (const membership of memberships) {
    try {
      recordDevelopmentOwnerFinalTransition(
        binding.member,
        membership.assetAttemptId,
        operation,
        operation.promise,
        outcome,
      );
    } catch (cause) {
      recordOwnerDevelopmentObservationDebt(binding, operation, cause, membership.assetAttemptId);
    }
  }
}

function observeOwnerDevelopmentJoin(
  owner: Owner<RuntimeServices>,
  operation: OwnerRetirementOperation,
): void {
  const binding = readOwnerDevelopmentRetention(owner);

  if (!binding) return;

  const memberships =
    operation.developmentOwnerMemberships.get(owner) ??
    [...binding.memberships].map(([assetAttemptId, identity]) => ({ assetAttemptId, identity }));

  for (const membership of memberships) {
    try {
      observeDevelopmentOwnerJoin(
        binding.member,
        membership.assetAttemptId,
        operation,
        operation.promise,
      );
    } catch (cause) {
      recordOwnerDevelopmentObservationDebt(
        binding,
        operation.promise,
        cause,
        membership.assetAttemptId,
      );
    }
  }
}

function recordOwnerDevelopmentObservationDebt(
  binding: DevelopmentOwnerRetentionV1,
  actualOperation: object,
  originalCause: unknown,
  assetAttemptId = binding.assetAttemptId,
): void {
  try {
    recordDevelopmentObservationDebt(
      binding.member,
      binding.root,
      assetAttemptId,
      actualOperation,
      originalCause,
    );
  } catch {
    // Preserve the original Owner operation when its private observer is unavailable.
  }
}

function snapshotDevelopmentMembership(identity: DevelopmentMembership): DevelopmentMembership {
  if (identity.kind === "initial") {
    const publication = identity.installedPublication;

    return Object.freeze({
      kind: "initial",
      installedPublication: Object.freeze({
        epoch: publication.epoch,
        sequence: publication.sequence,
        buildIdentity: publication.buildIdentity,
      }),
      assetAttemptId: identity.assetAttemptId,
    });
  }

  return Object.freeze({
    kind: "offer",
    offer: identity.offer,
    base: Object.freeze({
      epoch: identity.base.epoch,
      sequence: identity.base.sequence,
      buildIdentity: identity.base.buildIdentity,
    }),
    candidate: Object.freeze({
      epoch: identity.candidate.epoch,
      sequence: identity.candidate.sequence,
      buildIdentity: identity.candidate.buildIdentity,
    }),
  });
}

function developmentMembershipAssetAttemptId(identity: DevelopmentMembership): string {
  return identity.kind === "initial" ? identity.assetAttemptId : identity.offer;
}

function sameDevelopmentMembership(
  left: DevelopmentMembership,
  right: DevelopmentMembership,
): boolean {
  if (left.kind !== right.kind) return false;

  if (left.kind === "initial" && right.kind === "initial")
    return (
      left.assetAttemptId === right.assetAttemptId &&
      left.installedPublication.epoch === right.installedPublication.epoch &&
      left.installedPublication.sequence === right.installedPublication.sequence &&
      left.installedPublication.buildIdentity === right.installedPublication.buildIdentity
    );

  if (left.kind === "offer" && right.kind === "offer")
    return (
      left.offer === right.offer &&
      left.base.epoch === right.base.epoch &&
      left.base.sequence === right.base.sequence &&
      left.base.buildIdentity === right.base.buildIdentity &&
      left.candidate.epoch === right.candidate.epoch &&
      left.candidate.sequence === right.candidate.sequence &&
      left.candidate.buildIdentity === right.candidate.buildIdentity
    );

  return false;
}

function registerOwnerCleanup(
  owner: Owner<RuntimeServices>,
  run: () => unknown,
  kind: OwnerCleanupRegistration["kind"],
  untracked = false,
): OwnerCleanupRegistration {
  const binding = readOwnerDevelopmentRetention(owner);
  let acquisition: DevelopmentAcquisition | undefined;

  if (binding && kind === "late-task") {
    try {
      acquisition = beginDevelopmentMemberAcquisition(
        binding.member,
        binding.assetAttemptId,
        kind,
        run,
      );
    } catch (cause) {
      recordOwnerDevelopmentObservationDebt(binding, run, cause);
    }
  }

  return Object.freeze({
    run,
    kind,
    untracked,
    ...(acquisition ? { acquisition } : {}),
  });
}

function observeOwnerCleanupAcquisition(
  owner: Owner<RuntimeServices>,
  cleanup: OwnerCleanupRegistration,
  result: unknown,
): void {
  const acquisition = cleanup.acquisition;

  if (!acquisition) return;

  try {
    if ((typeof result === "object" && result !== null) || typeof result === "function")
      observeDevelopmentAcquisition(acquisition, result as Promise<unknown>);
    else completeDevelopmentSynchronousWork(acquisition);
  } catch (cause) {
    const binding = readOwnerDevelopmentRetention(owner);

    if (binding) recordOwnerDevelopmentObservationDebt(binding, cleanup.run, cause);
  }
}

function failOwnerCleanupAcquisition(
  owner: Owner<RuntimeServices>,
  cleanup: OwnerCleanupRegistration,
  cause: unknown,
): void {
  const acquisition = cleanup.acquisition;

  if (!acquisition) return;

  try {
    failDevelopmentSynchronousWork(acquisition, cause);
  } catch (observationFailure) {
    const binding = readOwnerDevelopmentRetention(owner);

    if (binding) recordOwnerDevelopmentObservationDebt(binding, cleanup.run, observationFailure);
  }
}

/** @internal Authenticated snapshot of one actual Owner's retained cleanup operation. */
export type OwnerCleanupDispositionV1 =
  | { readonly state: "not-started" }
  | { readonly state: "pending" }
  | { readonly state: "settled" }
  | { readonly state: "incomplete" };

/**
 * @internal Read the retained operation of an actual Owner without classifying errors by shape.
 * @throws {TypeError} If the receiver was not constructed by this Runtime module.
 */
export function readOwnerCleanupDisposition<Context extends RuntimeServices>(
  owner: Owner<Context>,
): OwnerCleanupDispositionV1 {
  if (typeof owner !== "object" || owner === null || !actualOwnerInstances.has(owner))
    throw new TypeError("Owner cleanup disposition requires an actual Runtime Owner");

  const operation = ownerRetirementByOwner.get(owner);

  if (!operation) return { state: "not-started" };

  if (operation.incomplete) return { state: "incomplete" };

  if (!operation.settled) return { state: "pending" };

  return { state: "settled" };
}

/** @internal Associate a wrapper join Promise with its actual Owner operation before cleanup reentry. */
export function registerOwnerDisposalPromiseAlias<Context extends RuntimeServices>(
  owner: Owner<Context>,
  alias: Promise<void>,
): void {
  if (typeof owner !== "object" || owner === null || !actualOwnerInstances.has(owner))
    throw new TypeError("Owner disposal aliases require an actual Runtime Owner");

  const operation = ownerRetirementByOwner.get(owner);

  if (operation) {
    ownerRetirementByPromise.set(alias, operation);

    return;
  }

  const aliases = ownerRetirementAliasesByOwner.get(owner) ?? new Set<Promise<void>>();

  aliases.add(alias);
  ownerRetirementAliasesByOwner.set(owner, aliases);
}

/** @internal Keep an original construction failure when synchronous cleanup reporting also throws. */
export function disposeOwnerSyncPreservingFailure<Context extends RuntimeServices>(
  owner: Owner<Context>,
  originalFailure: unknown,
): void {
  try {
    owner.disposeSync(originalFailure);
  } catch (cleanupFailure) {
    throw new AggregateError(
      [originalFailure, cleanupFailure],
      "Operation and synchronous cleanup reporting both failed",
    );
  }
}

/** @internal Register one resource hook while its Owner is being constructed. */
export function registerOwnerResourceLifecycle(
  owner: Owner<RuntimeServices>,
  lifecycle: OwnerResourceLifecycle,
): () => void {
  owner.assertActive();

  if (owner.state !== "building" && owner.state !== "mounted" && owner.state !== "suspended")
    throw new RenderFault(
      "owner-resource-state",
      "Owner resources require a building, mounted, or suspended component",
    );

  const lifecycles = resourceLifecycles.get(owner) ?? new Set<OwnerResourceLifecycle>();

  lifecycles.add(lifecycle);

  resourceLifecycles.set(owner, lifecycles);

  let registered = true;

  const unregister = (): void => {
    if (!registered) return;

    registered = false;

    lifecycles.delete(lifecycle);

    if (lifecycles.size === 0 && resourceLifecycles.get(owner) === lifecycles)
      resourceLifecycles.delete(owner);
  };

  if (owner.state === "suspended") {
    try {
      lifecycle.suspended();
    } catch (error) {
      unregister();

      throw error;
    }
  }

  return unregister;
}

/** @internal Run every registered suspension hook, reporting failures after the pass. */
export function suspendOwnerResources(owner: Owner<RuntimeServices>): void {
  const errors: unknown[] = [];

  for (const lifecycle of resourceLifecycles.get(owner) ?? []) {
    if (owner.state !== "suspended") break;

    try {
      lifecycle.suspended();
    } catch (error) {
      errors.push(error);
    }
  }

  if (errors.length) throw new AggregateError(errors, "Owner resource suspension failed");
}

/** @internal Run every registered resume hook, reporting failures after the pass. */
export function resumeOwnerResources(owner: Owner<RuntimeServices>): void {
  const errors: unknown[] = [];

  for (const lifecycle of resourceLifecycles.get(owner) ?? []) {
    if (owner.state !== "mounted") break;

    try {
      lifecycle.resumed();
    } catch (error) {
      errors.push(error);
    }
  }

  if (errors.length) throw new AggregateError(errors, "Owner resource resumption failed");
}

/** Run cleanup without adding dependencies to a surrounding render or effect. */
export function runCleanup<T>(cleanup: () => T): T {
  const priorRenderOwners = renderOwners.splice(0);

  cleanupDepth++;

  try {
    return Signal.subtle.untrack(() => withoutWrites(cleanup));
  } finally {
    cleanupDepth--;

    renderOwners.push(...priorRenderOwners);
  }
}

/** The actual handler reached and the failure value it received. */
export interface FaultReportResult {
  /** A returning Owner handler handles the fault; reaching the root remains a root fault. */
  readonly kind: "handled" | "root";
  /** The original value, or the last replacement thrown by an Owner handler. */
  readonly failure: unknown;
}

/**
 * Report through actual ancestor handlers, then the root channel if none handles it.
 * @param owner The lifetime from which fault propagation starts.
 * @param error The original failure value, including undefined.
 * @returns The reached handler scope and its actual received failure.
 * @throws If the root error channel throws.
 */
export function reportFault(owner: Owner<RuntimeServices>, error: unknown): FaultReportResult {
  let current: Owner<RuntimeServices> | null = owner;
  let failure = error;

  while (current) {
    if (current.errorHandler) {
      try {
        current.errorHandler(failure);

        return { kind: "handled", failure };
      } catch (error) {
        failure = error;
      }
    }

    current = current.parent;
  }

  owner.context.onError(failure);

  return { kind: "root", failure };
}
