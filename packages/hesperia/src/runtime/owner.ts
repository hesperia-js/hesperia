import { Signal, withoutWrites } from "aeolia";
import type { Graph, QueryStore } from "aeolia";
import type { Scheduler } from "./scheduler.ts";

/** Lifecycle phases distinguish cleanup access from final destruction. */
export type OwnerState = "building" | "mounted" | "suspended" | "cleaning" | "destroyed";

let bodyDepth = 0;
let cleanupDepth = 0;

const nativePromiseConstructor = Promise;
const nativePromiseThen = Promise.prototype.then;
const nativeReflectApply = Reflect.apply;

interface RenderExecution {
  readonly owner: Owner;
  readonly scheduled: boolean;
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
export function runRenderContext<T>(owner: Owner, run: () => T): T {
  owner.assertActive();

  renderOwners.push({ owner, scheduled: false });

  try {
    return run();
  } finally {
    renderOwners.pop();
  }
}

/** Scope a scheduler render task even when it runs during another component setup. */
export function runScheduledRenderContext<T>(owner: Owner, run: () => T): T {
  owner.assertActive();

  renderOwners.push({ owner, scheduled: true });

  try {
    return run();
  } finally {
    renderOwners.pop();
  }
}

/** Current render owner, if a body or scheduler render is executing. */
export function currentRenderOwner(): Owner | undefined {
  return renderOwners[renderOwners.length - 1]?.owner;
}

/** Identify a scheduler render pass that can suspend on reset-unavailable data. */
export function isScheduledRender(owner: Owner): boolean {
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

/** Internal control-flow signal after a boundary routes a stale render to loading. */
export class ResetRenderSuspension extends Error {
  constructor() {
    super("A query source is unavailable while its reset recovery is pending");

    this.name = "ResetRenderSuspension";
  }
}

/** Document-scoped services shared by a mounted tree. */
export interface RuntimeContext {
  /** Document used for native node construction; no ambient document is required. */
  readonly document: Document;
  /** Delivers faults that no component boundary handled. */
  readonly onError: (error: unknown) => void;
  /** Delivers development diagnostics. */
  readonly warn: (message: string) => void;
  /** Executes DOM updates and ordered effects. */
  scheduler: Scheduler;
  /** Monotonically increasing instance generation within this tree. */
  nextGeneration: number;
  /** Root whose containment defines a permitted bound-element move. */
  readonly container: Element | Document;
}

type CleanupSlotState = "pending" | "fulfilled" | "rejected";

interface CleanupFailureOccurrence {
  reported?: boolean;
}

interface CleanupFailureCause {
  readonly reason: unknown;
  readonly occurrence: CleanupFailureOccurrence;
  readonly supplemental?: boolean;
}

interface CleanupFailureSlot {
  asynchronous: boolean;
  incomplete: boolean;
  state: CleanupSlotState;
  reason?: unknown;
  cause?: CleanupFailureCause;
  causes?: readonly CleanupFailureCause[];
  observed?: true | "attaching";
  sharedObservation?: CleanupFailureSlot;
  followers?: RetirementObservationFollower[];
  reportable?: boolean;
  supplemental?: boolean;
}

interface RetirementObservationFollower {
  readonly operation: OwnerRetirementOperation;
  readonly slot: CleanupFailureSlot;
}

type OwnerRetirementMode = "sync" | "join";
const closeOwnerAdmission = Symbol("Owner.closeAdmission");

interface OwnerRetirementOperation {
  readonly initiator: Owner;
  readonly mode: OwnerRetirementMode;
  readonly reportSynchronous: boolean;
  readonly failures: CleanupFailureSlot[];
  readonly promise: Promise<void>;
  readonly dependencies: Set<OwnerRetirementOperation>;
  readonly dependencySlots: Map<OwnerRetirementOperation, CleanupFailureSlot>;
  registeringDescendants?: Set<OwnerRetirementOperation>;
  deferredDescendants?: Set<OwnerRetirementOperation>;
  attaching?: number;
  observationWaiters?: OwnerRetirementOperation[];
  waitingForScan?: OwnerRetirementOperation;
  readonly resolve: () => void;
  readonly reject: (reason: unknown) => void;
  pending: number;
  teardownFinished: boolean;
  incomplete: boolean;
  settled: boolean;
  hasSynchronousFailure: boolean;
  synchronousReported: boolean;
  asynchronousReported: boolean;
}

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

interface ActiveOwnerRetirements {
  readonly operations: Set<OwnerRetirementOperation>;
  sharedDepth: number | undefined;
  topologyVersion: number;
}

const ownerRetirementOperations = new WeakMap<RuntimeContext, ActiveOwnerRetirements>();
const ownerRetirementByPromise = new WeakMap<Promise<void>, OwnerRetirementOperation>();
const ownerRetirementByOwner = new WeakMap<Owner, OwnerRetirementOperation>();
const ownerRetirementAliasesByOwner = new WeakMap<Owner, Set<Promise<void>>>();
const actualOwnerInstances = new WeakSet<Owner>();
const retirementAggregateCauses = new WeakMap<object, readonly CleanupFailureCause[]>();

function bindOwnerRetirementAliases(owner: Owner, operation: OwnerRetirementOperation): void {
  ownerRetirementByOwner.set(owner, operation);

  const aliases = ownerRetirementAliasesByOwner.get(owner);

  if (!aliases) return;

  for (const alias of aliases) ownerRetirementByPromise.set(alias, operation);

  ownerRetirementAliasesByOwner.delete(owner);
}

function observeSyncRetirementPromise(operation: OwnerRetirementOperation): void {
  nativeReflectApply(nativePromiseThen, operation.promise, [undefined, () => undefined]);
}

function retirementFailureCauses(reason: unknown): readonly CleanupFailureCause[] {
  // The public rejection may have been changed by an earlier Promise reaction.
  const retained =
    typeof reason === "object" && reason !== null
      ? retirementAggregateCauses.get(reason)
      : undefined;

  return retained ?? [{ reason, occurrence: {} }];
}

function cleanupFailureAggregate(
  failures: readonly CleanupFailureSlot[],
  reporting = false,
): AggregateError | undefined {
  const causes: CleanupFailureCause[] = [];

  for (const failure of failures) {
    if (failure.state !== "rejected") continue;

    if (failure.causes) {
      for (const cause of failure.causes) {
        causes.push(failure.supplemental ? { ...cause, supplemental: true } : cause);
      }

      continue;
    }

    failure.cause ??= { reason: failure.reason, occurrence: {} };
    causes.push(failure.cause);
  }

  if (!causes.length) return undefined;

  let included = causes;

  if (causes.some((cause) => cause.supplemental)) {
    // Preserve ordinary slots and include a recovered cause only when it adds an occurrence.
    const seen = new Set(
      causes.filter((cause) => !cause.supplemental).map((cause) => cause.occurrence),
    );

    included = causes.filter((cause) => {
      if (!cause.supplemental) return true;
      if (seen.has(cause.occurrence) || (reporting && cause.occurrence.reported)) return false;

      seen.add(cause.occurrence);

      return true;
    });
  }

  if (!included.length) return undefined;

  const aggregate = new AggregateError(
    included.map((cause) => cause.reason),
    "Component cleanup failed",
  );

  if (reporting) {
    for (const cause of included) cause.occurrence.reported = true;
  } else {
    retirementAggregateCauses.set(aggregate, included);
  }

  return aggregate;
}

function reportRetirementFailures(
  operation: OwnerRetirementOperation,
  failures: readonly CleanupFailureSlot[],
): { readonly threw: boolean; readonly reason?: unknown } {
  const aggregate = cleanupFailureAggregate(failures, true);

  if (!aggregate) return { threw: false };

  try {
    reportFault(operation.initiator, aggregate);

    return { threw: false };
  } catch (reason) {
    return { threw: true, reason };
  }
}

function finishOwnerRetirement(operation: OwnerRetirementOperation): void {
  if (operation.settled || !operation.teardownFinished || operation.pending !== 0) return;

  operation.settled = true;
  const aggregate = cleanupFailureAggregate(operation.failures);
  const active = ownerRetirementOperations.get(operation.initiator.context);

  active?.operations.delete(operation);

  if (active?.operations.size === 0) ownerRetirementOperations.delete(operation.initiator.context);
  operation.dependencies.clear();
  operation.dependencySlots.clear();

  if (aggregate) operation.reject(aggregate);
  else operation.resolve();

  if (operation.mode !== "sync" || operation.asynchronousReported) return;

  const asynchronousFailures = operation.failures.filter(
    (failure) => failure.asynchronous && failure.reportable !== false,
  );

  if (asynchronousFailures.length) {
    operation.asynchronousReported = true;
    reportRetirementFailures(operation, asynchronousFailures);
  }
}

function retirementDependsOn(
  operation: OwnerRetirementOperation,
  target: OwnerRetirementOperation,
  observedOnly = false,
  visited = new Set<OwnerRetirementOperation>(),
): boolean {
  if (operation === target) return true;
  if (visited.has(operation)) return false;

  visited.add(operation);

  for (const dependency of operation.dependencies) {
    if (observedOnly && operation.dependencySlots.get(dependency)?.observed !== true) continue;
    if (retirementDependsOn(dependency, target, observedOnly, visited)) return true;
  }

  return false;
}

function canWaitForRetirementScan(
  observer: OwnerRetirementOperation,
  covering: OwnerRetirementOperation,
): boolean {
  let scan: OwnerRetirementOperation | undefined = covering;

  while (scan) {
    if (scan === observer) return false;

    scan = scan.waitingForScan;
  }

  return true;
}

function pendingRetirementScan(
  operation: OwnerRetirementOperation,
  target: OwnerRetirementOperation,
  observer: OwnerRetirementOperation,
  pending?: OwnerRetirementOperation,
  unblockedVisits = new Set<OwnerRetirementOperation>(),
  blockedVisits = new Set<OwnerRetirementOperation>(),
): OwnerRetirementOperation | undefined {
  if (operation === target) return pending;

  const visited = pending ? blockedVisits : unblockedVisits;

  if (visited.has(operation)) return undefined;

  visited.add(operation);

  if (
    (operation.deferredDescendants?.has(target) ||
      (operation.registeringDescendants?.has(target) &&
        ownerAncestorDistance(operation.initiator, target.initiator) !== undefined)) &&
    canWaitForRetirementScan(observer, operation)
  ) {
    return pending ?? operation;
  }

  for (const dependency of operation.dependencies) {
    const observed = operation.dependencySlots.get(dependency)?.observed;

    if (observed === undefined) continue;

    if (!pending && observed === "attaching" && !canWaitForRetirementScan(observer, operation))
      continue;

    const blocked = pendingRetirementScan(
      dependency,
      target,
      observer,
      pending ?? (observed === "attaching" ? operation : undefined),
      unblockedVisits,
      blockedVisits,
    );

    if (blocked) return blocked;
  }

  return undefined;
}

function ownerAncestorDistance(ancestor: Owner, descendant: Owner): number | undefined {
  let distance = 0;

  for (let current: Owner | null = descendant; current; current = current.parent) {
    if (current === ancestor) return distance;

    distance++;
  }

  return undefined;
}

function storeSynchronousIncompleteFailure(
  operation: OwnerRetirementOperation,
  slot: CleanupFailureSlot,
  reason: unknown,
): void {
  recordCleanupFailureAtSlot(operation, slot, reason);

  slot.incomplete = true;
  operation.incomplete = true;

  // Resumed observations can fail after a synchronous disposal has returned.
  if (operation.teardownFinished) {
    slot.asynchronous = true;
    slot.reportable = true;
  }
}

function resumeRetirementObservers(operation: OwnerRetirementOperation): void {
  const waiting = operation.observationWaiters;

  // A reentrant observer needs the whole scan, including any deferred siblings.
  if (
    !waiting ||
    !operation.teardownFinished ||
    operation.deferredDescendants ||
    operation.attaching
  ) {
    return;
  }

  delete operation.observationWaiters;

  for (const observer of waiting) {
    delete observer.waitingForScan;
    observeDeferredDescendants(observer);
    observer.pending--;
    finishOwnerRetirement(observer);
  }
}

function attachingAncestorObservation(
  operation: OwnerRetirementOperation,
  dependency: OwnerRetirementOperation,
): CleanupFailureSlot | undefined {
  for (let owner = operation.initiator.parent; owner; owner = owner.parent) {
    const ancestor = ownerRetirementByOwner.get(owner);

    if (!ancestor || ancestor === operation) continue;

    const slot = ancestor.dependencySlots.get(dependency);

    if (slot?.observed === "attaching") return slot.sharedObservation ?? slot;
  }

  return undefined;
}

function settleRetirementDependency(
  operation: OwnerRetirementOperation,
  dependency: OwnerRetirementOperation,
  slot: CleanupFailureSlot,
  state: "fulfilled" | "rejected",
  reason?: unknown,
): void {
  slot.state = state;

  if (state === "rejected") {
    slot.reason = reason;
    slot.incomplete = dependency.incomplete;
    slot.causes = retirementFailureCauses(reason);
    operation.incomplete ||= dependency.incomplete;
  }

  operation.pending--;
  finishOwnerRetirement(operation);
}

function attachRetirementDependency(
  operation: OwnerRetirementOperation,
  dependency: OwnerRetirementOperation,
  slot: CleanupFailureSlot,
): void {
  const settle = (state: "fulfilled" | "rejected", reason?: unknown) => {
    settleRetirementDependency(operation, dependency, slot, state, reason);

    for (const follower of slot.followers ?? [])
      settleRetirementDependency(follower.operation, dependency, follower.slot, state, reason);

    delete slot.followers;
  };

  try {
    nativeReflectApply(nativePromiseThen, dependency.promise, [
      () => settle("fulfilled"),
      (reason: unknown) => settle("rejected", reason),
    ]);
    slot.observed = true;
  } catch (reason) {
    delete slot.observed;
    operation.pending--;
    storeSynchronousIncompleteFailure(operation, slot, new CleanupObservationFault(reason));
  }

  operation.attaching = (operation.attaching ?? 1) - 1;

  if (slot.observed === true) {
    for (const follower of slot.followers ?? []) {
      follower.slot.observed = true;
      if (operation.mode === "sync") follower.slot.reportable = false;
      delete follower.slot.sharedObservation;
      follower.operation.attaching = (follower.operation.attaching ?? 1) - 1;
    }

    for (const follower of slot.followers ?? []) resumeRetirementObservers(follower.operation);
  } else {
    const followers = slot.followers;

    delete slot.followers;

    if (followers?.length) {
      const retry = followers[0]!;
      const waiting = followers.slice(1);

      delete retry.slot.sharedObservation;

      if (waiting.length) {
        retry.slot.followers = waiting;

        for (const follower of waiting) follower.slot.sharedObservation = retry.slot;
      }

      attachRetirementDependency(retry.operation, dependency, retry.slot);
      finishOwnerRetirement(retry.operation);
    }
  }

  resumeRetirementObservers(operation);
}

function dependOnOwnerRetirement(
  operation: OwnerRetirementOperation,
  dependency: OwnerRetirementOperation,
  dependencySlot?: CleanupFailureSlot,
  supplemental = false,
): void {
  if (operation.settled || operation.dependencies.has(dependency)) return;

  const slot: CleanupFailureSlot = dependencySlot ?? {
    asynchronous: false,
    incomplete: false,
    state: "pending",
  };

  if (!dependencySlot) operation.failures.push(slot);
  if (supplemental) slot.supplemental = true;

  if (operation === dependency || retirementDependsOn(dependency, operation)) {
    storeSynchronousIncompleteFailure(operation, slot, new CleanupRetirementCycleFault());

    return;
  }

  slot.asynchronous = true;
  slot.incomplete = dependency.incomplete;
  slot.reportable = dependency.mode !== "sync";
  operation.incomplete ||= dependency.incomplete;
  operation.dependencies.add(dependency);
  operation.dependencySlots.set(dependency, slot);
  operation.pending++;
  operation.attaching = (operation.attaching ?? 0) + 1;
  slot.observed = "attaching";

  const shared =
    operation.registeringDescendants || operation.deferredDescendants
      ? attachingAncestorObservation(operation, dependency)
      : undefined;

  if (shared) {
    // The ancestor's attachment observes the same result without waiting for its retirement.
    slot.sharedObservation = shared;
    slot.supplemental = true;
    (shared.followers ??= []).push({ operation, slot });

    return;
  }

  attachRetirementDependency(operation, dependency, slot);
}

function retirementDepth(initiator: Owner): number | undefined {
  let depth = 0;

  for (let parent = initiator.parent; parent; parent = parent.parent) {
    // A move invalidates only the pending retirements in the moved owner's context.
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
      topologyVersion: 0,
    });

    return;
  }

  // At equal depth no pending initiator can be an ancestor of another, even across lists.
  const { sharedDepth, topologyVersion } = active;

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

  const registering = new Set(pending);

  operation.registeringDescendants = registering;
  active.operations.add(operation);

  if (ancestors.length) dependOnOwnerRetirement(ancestors[0]!.operation, operation);

  for (const candidate of registering) {
    if (ownerAncestorDistance(operation.initiator, candidate.initiator) === undefined) {
      registering.delete(candidate);
      continue;
    }

    // Registering a Promise dependency can run a constructor getter that moves an owner.
    const hasIntermediateOperation =
      (sharedDepth === undefined || active.topologyVersion !== topologyVersion) &&
      pending.some(
        (intermediate) =>
          intermediate !== candidate &&
          ownerAncestorDistance(operation.initiator, intermediate.initiator) !== undefined &&
          ownerAncestorDistance(intermediate.initiator, candidate.initiator) !== undefined,
      );

    if (hasIntermediateOperation) {
      (operation.deferredDescendants ??= new Set()).add(candidate);
    } else {
      dependOnOwnerRetirement(operation, candidate);
    }

    registering.delete(candidate);
  }

  delete operation.registeringDescendants;
}

function deferAbsorbedDescendants(owner: Owner, operation: OwnerRetirementOperation): void {
  const active = ownerRetirementOperations.get(owner.context);

  if (!active || (active.operations.size === 1 && active.operations.has(operation))) return;

  for (const candidate of active.operations) {
    if (candidate === operation || candidate.settled) continue;

    if (ownerAncestorDistance(owner, candidate.initiator) !== undefined)
      (operation.deferredDescendants ??= new Set()).add(candidate);
  }
}

function observeDeferredDescendants(operation: OwnerRetirementOperation): void {
  const pending = operation.deferredDescendants;

  if (!pending) return;

  // Resolve obligations in the covering scan before opening another observation.
  while (pending.size) {
    for (const dependency of pending) {
      if (
        retirementDependsOn(operation, dependency, true) ||
        operation.dependencies.has(dependency)
      ) {
        pending.delete(dependency);
        continue;
      }

      let blocked = pendingRetirementScan(operation, dependency, operation);
      let covered = false;

      for (const other of pending) {
        if (other === dependency) continue;

        if (retirementDependsOn(other, dependency, true)) {
          covered = true;
          break;
        }

        blocked ??= pendingRetirementScan(other, dependency, operation);
      }

      if (covered) continue;

      if (blocked) {
        operation.pending++;
        operation.waitingForScan = blocked;
        (blocked.observationWaiters ??= []).push(operation);

        return;
      }

      pending.delete(dependency);
      dependOnOwnerRetirement(operation, dependency, undefined, true);
    }
  }

  operation.deferredDescendants = undefined;

  resumeRetirementObservers(operation);
}

function makeOwnerRetirementOperation(
  initiator: Owner,
  mode: OwnerRetirementMode,
  reportSynchronous: boolean,
): OwnerRetirementOperation {
  let resolve!: () => void;
  let reject!: (reason: unknown) => void;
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

function recordCleanupFailure(operation: OwnerRetirementOperation, reason: unknown): void {
  const slot: CleanupFailureSlot = {
    asynchronous: false,
    incomplete: false,
    state: "rejected",
    reason,
  };

  operation.failures.push(slot);
  operation.hasSynchronousFailure = true;
}

function recordCleanupFailureAtSlot(
  operation: OwnerRetirementOperation,
  slot: CleanupFailureSlot,
  reason: unknown,
): void {
  slot.asynchronous = false;
  slot.state = "rejected";
  slot.reason = reason;
  operation.hasSynchronousFailure = true;
}

function storeCleanupObservationFault(
  operation: OwnerRetirementOperation,
  slot: CleanupFailureSlot,
  reason: unknown,
): void {
  storeSynchronousIncompleteFailure(operation, slot, new CleanupObservationFault(reason));
}

function observeCleanupReturn(
  operation: OwnerRetirementOperation,
  slot: CleanupFailureSlot,
  value: unknown,
): void {
  if ((typeof value !== "object" || value === null) && typeof value !== "function") {
    slot.state = "fulfilled";

    return;
  }

  const dependency = ownerRetirementByPromise.get(value as Promise<void>);

  if (dependency) {
    const dependencySlot = operation.dependencySlots.get(dependency);

    if (dependencySlot) {
      // A failed attachment belongs to this operation, even when the callback returns its target.
      if (dependencySlot.observed !== undefined) {
        dependencySlot.asynchronous = true;
        dependencySlot.incomplete = dependency.incomplete;
        operation.incomplete ||= dependency.incomplete;
      }

      const callbackIndex = operation.failures.indexOf(slot);
      const dependencyIndex = operation.failures.indexOf(dependencySlot);

      if (callbackIndex >= 0 && dependencyIndex >= 0 && callbackIndex < dependencyIndex) {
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
        finishOwnerRetirement(operation);
      },
    ]);
  } catch (reason) {
    operation.pending--;
    storeCleanupObservationFault(operation, slot, reason);
  }
}

export type QueryReadKind = "metadata" | "value";

/** Waiting-state capability inherited by descendants of an explicit async boundary. */
export interface AsyncBoundaryHost {
  /** Lifetime whose waiting view owns pending descendants. */
  readonly owner: Owner;

  /** Keep content uncommitted until an owned render wait completes. */
  capture(owner: Owner, promise: Promise<void>): void;

  /** Retain a source and observe value only when the owner consumes its value or awaits it. */
  consumeQuery<T>(owner: Owner, graph: Graph, store: QueryStore<T>, kind: QueryReadKind): void;

  /** Route reset-unavailable scheduled reads to loading; reject callback reads clearly. */
  assertQueryReadable<T>(owner: Owner, graph: Graph, store: QueryStore<T>): void;
}

/** Internal style activation follows the same Owner transitions as effects. */
export interface OwnerStyleLifecycle {
  /** Activate this Owner's direct stylesheet references after DOM commit. */
  committed(owner: Owner, ownerId: string): void;

  /** Drop only this Owner's active stylesheet references while suspended. */
  suspended(owner: Owner, ownerId: string): void;

  /** Restore this Owner's stylesheet references when resumed. */
  resumed(owner: Owner, ownerId: string): void;

  /** Release this Owner's stylesheet binding after descendants are destroyed. */
  released(owner: Owner, ownerId: string): void;
}

/** Internal resources that must stop after subtree cleanup and restart before effects. */
export interface OwnerResourceLifecycle {
  /** Tear down a native resource after the complete subtree has suspended. */
  suspended(): void;

  /** Recreate a native resource after ordinary owner work has resumed. */
  resumed(): void;
}

const resourceLifecycles = new WeakMap<Owner, Set<OwnerResourceLifecycle>>();

/**
 * Explicit component lifetime. Compiler-generated continuations retain this
 * object rather than extending an ambient owner across an await.
 */
export class Owner {
  /** Runtime services shared with the owning root. */
  readonly context: RuntimeContext;
  /** Parent lifetime; null identifies the mounted application root. */
  private parentOwner: Owner | null;
  /** Logical tree slot, independent of this instance generation. */
  readonly identity: string;
  /** Unique instance generation used to reject stale capabilities. */
  readonly generation: number;
  /** Children in render order. */
  readonly children: Owner[] = [];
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
  asyncBoundary: AsyncBoundaryHost | undefined;
  /** Delay browser activation while this owner belongs to an incomplete async tree. */
  commitDeferred = false;
  /** Internal route-host preparation flag; authored trees retain eager structural setup. */
  deferStructural = false;
  private readonly controller = new AbortController();
  private readonly cleanups: (() => unknown)[] = [];
  private readonly releases: (() => unknown)[] = [];
  private readonly commits: (() => void)[] = [];
  private styleLifecycle:
    | { readonly lifecycle: OwnerStyleLifecycle; readonly ownerId: string }
    | undefined;

  /** Create a fresh lifetime attached to its parent's rendered child order. */
  constructor(context: RuntimeContext, parent: Owner | null, identity: string) {
    this.context = context;
    this.parentOwner = parent;
    this.identity = identity;
    this.generation = context.nextGeneration++;
    this.asyncBoundary = parent?.asyncBoundary;

    parent?.assertActive();

    parent?.children.push(this);
    actualOwnerInstances.add(this);
  }

  /** Parent lifetime; route hosts may reparent only a suspended retained subtree. */
  get parent(): Owner | null {
    return this.parentOwner;
  }

  /**
   * Move a suspended subtree under another owner in the same runtime tree.
   * This is an integration seam for retained route entries, not an authored API.
   */
  reparent(parent: Owner): void {
    if (this.state !== "suspended")
      throw new RenderFault("owner-state", "Only suspended owners can be reparented");

    parent.assertActive();

    if (parent.state !== "mounted")
      throw new RenderFault("owner-state", "A retained owner requires a mounted parent");

    if (parent.context !== this.context)
      throw new RenderFault("owner-parent", "Owners from different runtimes cannot be reparented");

    for (let current: Owner | null = parent; current; current = current.parent) {
      if (current === this)
        throw new RenderFault("owner-parent", "An owner cannot be reparented beneath its subtree");
    }

    if (this.parentOwner === parent) return;

    if (this.parentOwner) {
      const index = this.parentOwner.children.indexOf(this);

      if (index >= 0) this.parentOwner.children.splice(index, 1);
    }

    // A cleanup can suspend a subtree and move an owner with a pending retirement.
    const active = ownerRetirementOperations.get(this.context);

    if (active) {
      active.sharedDepth = undefined;
      active.topologyVersion++;
    }

    this.parentOwner = parent;

    parent.children.push(this);
  }

  /** Signal aborted immediately when teardown starts, with its cancellation reason. */
  get signal(): AbortSignal {
    return this.controller.signal;
  }

  /** Reject capabilities used after teardown started. */
  assertActive(): void {
    if (this.state === "cleaning" || this.state === "destroyed") {
      throw new RenderFault("disposed", `Component ${this.identity} is no longer active`);
    }
  }

  /** Reject public reads after final destruction; cleanup reads remain permitted. */
  assertReadable(): void {
    if (this.state === "destroyed") {
      throw new RenderFault("disposed", `Component ${this.identity} was destroyed`);
    }
  }

  /** Whether this lifetime and every ancestor have installed their complete content. */
  isCommitted(): boolean {
    if (this.state !== "mounted" || this.commitDeferred) return false;

    let current: Owner | null = this.parent;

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

  /** Register cleanup before descendants in reverse order; returned Promises join disposal. */
  onCleanup(cleanup: () => unknown): void {
    this.assertActive();

    this.cleanups.push(cleanup);
  }

  /** Register release after descendants; returned Promises join disposal. */
  onRelease(release: () => unknown): void {
    this.assertActive();

    this.releases.push(release);
  }

  /** Register activation work; runs once after this owner's complete DOM is installed. */
  onCommit(run: () => void): void {
    this.assertActive();

    if (this.state === "mounted") run();
    else this.commits.push(run);
  }

  /**
   * Bind one compiler-emitted style definition to this actual Owner instance.
   * Runtime-only seam; each Owner has at most one generated definition binding.
   */
  bindStyleLifecycle(lifecycle: OwnerStyleLifecycle, ownerId: string): void {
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

    this.styleLifecycle = { lifecycle, ownerId };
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
        if (child.state === "building" || child.state === "mounted") child.commit();
      }

      return;
    }

    this.executingBody = false;
    this.state = "mounted";

    if (this.styleLifecycle) {
      this.styleLifecycle.lifecycle.committed(this, this.styleLifecycle.ownerId);
    }

    for (const child of this.children) child.commit();

    for (const run of this.commits.splice(0)) {
      if (this.signal.aborted) return;

      run();
    }
  }

  /**
   * Revoke synchronously, then join every cleanup Promise and descendant retirement.
   * @returns A Promise that rejects with ordered cleanup failures after retirement completes.
   */
  dispose(reason: unknown = new RenderFault("cancelled", "Component removed")): Promise<void> {
    return this.startRetirement("join", reason, false).promise;
  }

  /**
   * Revoke synchronously and report synchronous failures through the Owner route.
   * Async cleanup failures use the same route when they settle; call `dispose` to join them.
   */
  disposeSync(reason: unknown = new RenderFault("cancelled", "Component removed")): void {
    this.startRetirement("sync", reason, true);
  }

  /** @internal Close routed admission after reserving this Owner retirement. */
  [closeOwnerAdmission](
    mode: OwnerRetirementMode,
    reason: unknown = new RenderFault("cancelled", "Component removed"),
    closeAdmission: () => void,
  ): Promise<void> {
    return this.startRetirement(mode, reason, mode === "sync", closeAdmission).promise;
  }

  private startRetirement(
    mode: OwnerRetirementMode,
    reason: unknown,
    reportSynchronous: boolean,
    closeAdmission?: () => void,
  ): OwnerRetirementOperation {
    const existing = ownerRetirementByOwner.get(this);

    if (existing) {
      return existing;
    }

    for (let parent = this.parent; parent; parent = parent.parent) {
      const ancestor = ownerRetirementByOwner.get(parent);

      if (ancestor && !ancestor.teardownFinished && parent.state === "cleaning") {
        deferAbsorbedDescendants(this, ancestor);
        this.destroy(reason, ancestor);
        return ancestor;
      }
    }

    const operation = makeOwnerRetirementOperation(this, mode, reportSynchronous);

    bindOwnerRetirementAliases(this, operation);

    if (mode === "sync") observeSyncRetirementPromise(operation);

    registerOwnerRetirement(operation);

    this.destroy(reason, operation, closeAdmission);
    observeDeferredDescendants(operation);
    operation.teardownFinished = true;

    if (operation.observationWaiters) resumeRetirementObservers(operation);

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

  private destroy(
    reason: unknown,
    operation: OwnerRetirementOperation,
    closeAdmission?: () => void,
  ): void {
    const existing = ownerRetirementByOwner.get(this);
    const wasRetiring = this.state === "cleaning" || this.state === "destroyed";

    if (existing && existing !== operation) {
      bindOwnerRetirementAliases(this, existing);
      dependOnOwnerRetirement(operation, existing);

      return;
    }

    if (!wasRetiring) {
      bindOwnerRetirementAliases(this, operation);
      this.state = "cleaning";
    }

    if (wasRetiring) return;

    if (closeAdmission) {
      try {
        closeAdmission();
      } catch (error) {
        recordCleanupFailure(operation, error);
      }
    }

    try {
      this.controller.abort(reason);
    } catch (error) {
      recordCleanupFailure(operation, error);
    }

    for (const cleanup of this.cleanups.splice(0).reverse()) this.invokeCleanup(cleanup, operation);

    for (const child of this.children.slice()) {
      try {
        child.destroy(reason, operation);
      } catch (error) {
        recordCleanupFailure(operation, error);
      }
    }

    for (const release of this.releases.splice(0).reverse()) this.invokeRelease(release, operation);

    if (this.styleLifecycle) {
      const binding = this.styleLifecycle;

      this.styleLifecycle = undefined;

      try {
        binding.lifecycle.released(this, binding.ownerId);
      } catch (error) {
        recordCleanupFailure(operation, error);
      }
    }

    for (const node of this.nodes) {
      try {
        node.parentNode?.removeChild(node);
      } catch (error) {
        recordCleanupFailure(operation, error);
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

  private invokeCleanup(cleanup: () => unknown, operation: OwnerRetirementOperation): void {
    const slot: CleanupFailureSlot = {
      asynchronous: false,
      incomplete: false,
      state: "pending",
    };

    operation.failures.push(slot);

    try {
      observeCleanupReturn(operation, slot, runCleanup(cleanup));
    } catch (reason) {
      recordCleanupFailureAtSlot(operation, slot, reason);
    }
  }

  private invokeRelease(release: () => unknown, operation: OwnerRetirementOperation): void {
    const slot: CleanupFailureSlot = {
      asynchronous: false,
      incomplete: false,
      state: "pending",
    };

    operation.failures.push(slot);

    try {
      observeCleanupReturn(operation, slot, release());
    } catch (reason) {
      recordCleanupFailureAtSlot(operation, slot, reason);
    }
  }
}

/** @internal Close application admission inside its actual root retirement. */
export function disposeOwnerWithAdmissionClose(
  owner: Owner,
  mode: OwnerRetirementMode,
  reason: unknown,
  closeAdmission: () => void,
): Promise<void> {
  return owner[closeOwnerAdmission](mode, reason, closeAdmission);
}

/** @internal Associate a wrapper Promise with the Owner retirement it returns. */
export function registerOwnerDisposalPromiseAlias(owner: Owner, alias: Promise<void>): void {
  if (!actualOwnerInstances.has(owner))
    throw new TypeError("Owner disposal aliases require an actual Runtime Owner");

  if ((typeof alias !== "object" || alias === null) && typeof alias !== "function")
    throw new TypeError("Owner disposal aliases require a Promise object");

  const operation = ownerRetirementByOwner.get(owner);

  if (operation) {
    ownerRetirementByPromise.set(alias, operation);

    return;
  }

  const aliases = ownerRetirementAliasesByOwner.get(owner) ?? new Set<Promise<void>>();

  aliases.add(alias);
  ownerRetirementAliasesByOwner.set(owner, aliases);
}

/** @internal Retain an original failure when synchronous cleanup reporting also throws. */
export function disposeOwnerSyncPreservingFailure(owner: Owner, originalFailure: unknown): void {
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
  owner: Owner,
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
export function suspendOwnerResources(owner: Owner): void {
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
export function resumeOwnerResources(owner: Owner): void {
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

/** Route a fault through nearest boundaries, forwarding a boundary's own failure upward. */
export function reportFault(owner: Owner, error: unknown): void {
  let current: Owner | null = owner;
  let failure = error;

  while (current) {
    if (current.errorHandler) {
      try {
        current.errorHandler(failure);

        return;
      } catch (error) {
        failure = error;
      }
    }

    current = current.parent;
  }

  owner.context.onError(failure);
}
