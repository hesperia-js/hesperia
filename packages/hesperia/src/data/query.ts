import { watchRefresh } from "./private-query-readers.ts";
import {
  captureReactiveConstruction,
  computed,
  observeQueryProgress,
  signal,
  subscribe,
} from "aeolia";
import type {
  AccumulatePolicy,
  Graph,
  PassiveTransferClaim,
  QueryProgressCohortEntry,
  QueryProgressObservation,
  QueryStore,
  ReactiveConstruction,
  ReducePolicy,
  Signal,
  StoreOptions,
  StoreStatus,
} from "aeolia";
import {
  currentRenderOwner,
  isExecutingCleanup,
  recordResumedQueryRead,
  registerOwnerResourceLifecycle,
  RenderFault,
  type Owner,
  type QueryReadKind,
  reportFault,
} from "../runtime/owner.ts";
import {
  acquirePhysicalOwnerQueryPreparation,
  completePhysicalOwnerQueryPreparation,
  completePhysicalOwnerQueryPreparationDelivery,
  failPhysicalOwnerQueryDelivery,
  registerPhysicalOwnerQueryDelivery,
  retainPhysicalOwnerQueryPreparation,
  type PhysicalOwnerQueryPreparation,
} from "../runtime/retirement.ts";
import type { ValidationWorkTracker } from "../validation/standard-schema.ts";
import { consumeFrameworkQueryFresh, registerFrameworkAwaitable } from "./protocol.ts";
import type {
  PreparedQueryResult,
  QueryResultConstruction,
  QueryResultState,
} from "./query-result.ts";
import { validatedProgress } from "./query-validation.ts";
import type { Accessor, ObservationIssue, QueryView, ValidationQueryView } from "./types.ts";
import {
  createQueryProgressView,
  prepareQueryProgressPolicy,
  prepareQueryProgressView,
  type PreparedQueryProgressPolicy,
  type QueryProgressProject,
  type QueryProgressView,
} from "./query-progress.ts";

const NativePromise = Promise;
const nativePromiseResolve = NativePromise.resolve;
const nativeApply = Reflect.apply;

type RecoverQuery = () => void;

type QuerySourceRole = "raw" | "bound";

/** Original actual query call facts retained before its preparation callback. @internal */
export interface ActualQueryCallFacts {
  readonly owner: Owner;
  readonly definition: object;
  readonly kind: "profiled" | "raw";
  readonly sourceRole: QuerySourceRole;
  readonly registration: object | undefined;
  readonly member: (
    input?: unknown,
    options?: StoreOptions<unknown>,
  ) => QueryStore<unknown, unknown>;
  readonly receiver: unknown;
  readonly args: readonly unknown[];
  readonly inputSupplied: boolean;
  readonly optionsSupplied: boolean;
}

interface PreparedQueryWaitReadPort<T> {
  readonly source: object;
  readonly projected: boolean;
  readonly passive: boolean;
  readValue(): T | undefined;
  readStatus(): StoreStatus;
  readRawStatus(): StoreStatus;
  readPending(): boolean;
  readError(): unknown;
  subscribeStatus(observer: (status: StoreStatus) => void): () => void;
  admitValueRead(): boolean;
  consumeFresh(): boolean;
  refresh(): void;
  revalidate(): Promise<void>;
}

/** Preconstructed await lifecycle for one actual query source. @internal */
export interface PreparedCommittedQueryWait<T, P = never> {
  readonly accessor: Accessor<T>;
  bind<SourceValue extends T, SourceProgress extends P>(
    store: QueryStore<SourceValue, SourceProgress>,
    recover: () => void,
    assertAuthority: () => void,
    result?: PreparedQueryResult<T>,
    passiveSource?: boolean,
  ): void;
  prepareAdoption(store: object, value: unknown): (() => void) | undefined;
  wait(onAccessor?: (accessor: Accessor<T>) => void): Promise<Accessor<T>>;
}

export interface ActualQueryAwaitAlias {
  readonly owner: Owner;
  readonly id: number;
  readonly accessor: Accessor<unknown>;
}

interface PreparedResumeQueryAwaiter {
  readonly owner: Owner;
  readonly sourceAliasId: number;
  readonly alias: ActualQueryAwaitAlias;
  readonly waiter: PreparedCommittedQueryWait<unknown, unknown>;
}

/** Passive claim and its separate publish/activation lifecycle. @internal */
export interface PreparedPassiveQueryPreparation {
  readonly claim: PassiveTransferClaim<unknown, unknown>;
  readonly input: unknown;
  readonly preparedInput: unknown;
  readonly retired: Promise<void>;
  prepareSourceClaim(role: "raw" | "bound"): PassiveTransferClaim<unknown, unknown>;
  recheck(): void;
  assertReadable(): void;
  publish(): void;
  activate?(): void;
  discard(): void;
}

/** The actual acquired caller and its existing recovery operation. */
export interface PreparedQuerySource<T, P = never> {
  /** The acquired Aeolia caller, never a placeholder store. */
  readonly store: QueryStore<T, P>;
  /** Exact native profile binding for this acquired query source. */
  readonly binding?: object;
  /** Existing view built over a passive claim, when no member call is allowed. */
  readonly view?: QueryView<T, P>;
  readonly result?: PreparedQueryResult<T>;
  /** The scoped visible sample stays separate from committed readiness. */
  readonly readProjection?: () => QueryResultState<T> | undefined;
  readonly primaryWatch?: {
    recheck(): void;
    prepareTransferCheck(): () => void;
  };
  /** Passive claim retained until the receiver publishes its adoption. */
  readonly passivePreparation?: PreparedPassiveQueryPreparation;
  /** Record the real await accessor delivered to an actual consumer Owner. */
  readonly onAwaitedAccessor?: (owner: Owner, accessor: Accessor<T>) => void;
  /** Retry through the raw member with this source's already prepared input. */
  readonly recover: RecoverQuery;
  /** Release provisional observation ownership without cancelling finite native work. */
  readonly release?: () => void;
  /** Fence the fixed environment captured by this acquired source. */
  readonly assertCurrent?: () => void;
  /** Read the native shared issue through its typed observation membership. */
  readonly observationIssue?: () => ObservationIssue | undefined;
}

interface ActualQueryResult extends QueryResultConstruction<unknown> {
  recheck(): void;
}

interface ActualAcquiredQuerySource {
  readonly result: ActualQueryResult | undefined;
  readonly primaryWatch: PreparedQuerySource<unknown, unknown>["primaryWatch"];
  readonly store: object;
  readonly binding: object | undefined;
  readonly view: object;
  readonly bindAwaiter: (waiter: PreparedCommittedQueryWait<unknown, unknown>) => void;
}

/** The issued Data preparation facts retained for the exact prepared view. @internal */
export interface AdoptedQueryOutcome {
  readonly phase: "acquired" | "failed";
  readonly hasFailure: boolean;
  readonly failure?: unknown;
}

type ActualQueryStoreMetadataKey =
  | "value"
  | "status"
  | "error"
  | "pending"
  | "available"
  | "key"
  | "graph"
  | "identity";

interface ActualQueryStoreDescriptor {
  readonly key: ActualQueryStoreMetadataKey;
  readonly descriptor: PropertyDescriptor | undefined;
}

interface ActualQueryStorePrototypeNode {
  readonly source: object;
  readonly prototype: object | null;
  readonly descriptors: readonly ActualQueryStoreDescriptor[];
}

interface ActualQueryStorePath {
  readonly source: object;
  readonly nodes: readonly ActualQueryStorePrototypeNode[];
  readonly aliases: readonly object[];
}

export interface ActualQueryPreparationSnapshot {
  readonly kind: "profiled" | "raw";
  readonly sourceRole: QuerySourceRole;
  readonly view: object;
  readonly owner: Owner;
  readonly graph: Graph;
  readonly binding: object | undefined;
  readonly definition: object | undefined;
  readonly registration: object | undefined;
  readonly checkedUse: object | undefined;
  readonly environment: object | undefined;
  readonly options: unknown;
  readonly preparedInputReceipt: object | undefined;
  readonly store: object | undefined;
  readonly result: ActualQueryResult | undefined;
  readonly primaryWatch: PreparedQuerySource<unknown, unknown>["primaryWatch"];
  readonly phase: Signal<"validating" | "failed" | "acquired"> | undefined;
  readonly phaseConstruction:
    | ReactiveConstruction<"validating" | "failed" | "acquired">
    | undefined;
  readonly phaseState: "validating" | "failed" | "acquired" | undefined;
  readonly adoptedOutcome: AdoptedQueryOutcome | undefined;
  readonly callFacts: ActualQueryCallFacts | undefined;
  readonly preparationDelivered: Promise<void> | undefined;
  readonly awaitAlias: ActualQueryAwaitAlias | undefined;
  /** Recheck the exact data-only Store and prototype links retained for this call. */
  recheckSourceAliases(): void;
  readonly hasOriginalPreparation: boolean;
  readonly originalPreparation: unknown;
  readonly hasSuccessfulInput: boolean;
  readonly successfulInput: unknown;
  readonly hasFailure: boolean;
  readonly failure: unknown;
  readonly physicalPreparation: PhysicalOwnerQueryPreparation | undefined;
  readonly deliveryStarted: boolean;
  readonly deliveryCompleted: boolean;
  readonly acquiredSource:
    | {
        readonly store: object;
        readonly binding?: object;
        readonly view: object;
      }
    | undefined;
  readonly passivePreparation: PreparedPassiveQueryPreparation | undefined;
}

interface ActualQueryPreparationRecord extends Omit<
  ActualQueryPreparationSnapshot,
  | "view"
  | "kind"
  | "binding"
  | "phase"
  | "phaseConstruction"
  | "phaseState"
  | "adoptedOutcome"
  | "preparationDelivered"
  | "hasOriginalPreparation"
  | "originalPreparation"
  | "hasSuccessfulInput"
  | "successfulInput"
  | "hasFailure"
  | "failure"
  | "store"
  | "result"
  | "primaryWatch"
  | "deliveryStarted"
  | "deliveryCompleted"
  | "preparedInputReceipt"
  | "passivePreparation"
  | "awaitAlias"
  | "recheckSourceAliases"
  | "physicalPreparation"
  | "acquiredSource"
> {
  kind: "profiled" | "raw";
  view?: object;
  phase?: Signal<"validating" | "failed" | "acquired">;
  phaseConstruction?: ReactiveConstruction<"validating" | "failed" | "acquired">;
  phaseState?: "validating" | "failed" | "acquired";
  adoptedOutcome: AdoptedQueryOutcome | undefined;
  preparationDelivered?: Promise<void>;
  hasOriginalPreparation: boolean;
  originalPreparation: unknown;
  hasSuccessfulInput: boolean;
  successfulInput: unknown;
  hasFailure: boolean;
  failure: unknown;
  deliveryStarted: boolean;
  deliveryCompleted: boolean;
  preparedInputReceipt: object | undefined;
  nextAwaitAliasId: number;
  resumeAwaiters: Map<string, PreparedResumeQueryAwaiter>;
  passivePreparation: PreparedPassiveQueryPreparation | undefined;
  physicalPreparation: PhysicalOwnerQueryPreparation | undefined;
  acquiredSource: ActualAcquiredQuerySource | undefined;
  sourcePaths: ActualQueryStorePath[];
}

const actualQueryPreparations = new WeakMap<object, ActualQueryPreparationRecord>();
const actualQueryAwaitAliases = new WeakMap<object, ActualQueryAwaitAlias>();
const actualQueryResumeAwaitAliases = new WeakMap<object, ActualQueryAwaitAlias>();
const resumedQueryOwners = new WeakSet<Owner>();

/** @internal Select only Owners issued an actual awaited Query alias. */
export function hasResumedQueryCalls(owner: Owner): boolean {
  return resumedQueryOwners.has(owner);
}

const actualQueryPreparationsBySource = new WeakMap<object, ActualQueryPreparationRecord[]>();
const actualQuerySourceRechecks = new WeakMap<ActualQueryPreparationRecord, () => void>();

function registerActualQuerySource(source: object, record: ActualQueryPreparationRecord): void {
  const records = actualQueryPreparationsBySource.get(source) ?? [];

  if (!records.includes(record)) records.push(record);
  actualQueryPreparationsBySource.set(source, records);
}

const actualQueryStoreMetadataKeys: readonly ActualQueryStoreMetadataKey[] = Object.freeze([
  "value",
  "status",
  "error",
  "pending",
  "available",
  "key",
  "graph",
  "identity",
]);

function captureActualQueryStorePath(store: object): ActualQueryStorePath {
  const nodes: ActualQueryStorePrototypeNode[] = [];
  const aliases: object[] = [];
  const visited = new Set<object>();
  let current: object | null = store;

  while (
    current !== null &&
    current !== Object.prototype &&
    nodes.length < 16 &&
    !visited.has(current)
  ) {
    visited.add(current);

    const prototype = Object.getPrototypeOf(current) as object | null;
    const descriptors: ActualQueryStoreDescriptor[] = [];

    for (const key of actualQueryStoreMetadataKeys) {
      const descriptor = Object.getOwnPropertyDescriptor(current, key);

      if (descriptor !== undefined && !("value" in descriptor))
        throw new TypeError("Actual query Store source metadata must use data properties");

      const captured = descriptor === undefined ? undefined : Object.freeze({ ...descriptor });

      descriptors.push(Object.freeze({ key, descriptor: captured }));

      if (
        captured !== undefined &&
        ["value", "status", "error", "pending", "available", "identity"].includes(key) &&
        captured.value !== null &&
        (typeof captured.value === "object" || typeof captured.value === "function")
      )
        aliases.push(captured.value as object);
    }

    nodes.push(
      Object.freeze({ source: current, prototype, descriptors: Object.freeze(descriptors) }),
    );

    const hasNativeQueryBase = (["value", "key", "graph"] as const).every((key) =>
      descriptors.some((entry) => entry.key === key && entry.descriptor !== undefined),
    );

    if (current === store || hasNativeQueryBase) aliases.push(current);

    if (prototype === null || prototype === Object.prototype) break;

    current = prototype;
  }

  return Object.freeze({
    source: store,
    nodes: Object.freeze(nodes),
    aliases: Object.freeze(aliases),
  });
}

function descriptorMatches(source: object, captured: ActualQueryStoreDescriptor): boolean {
  const actual = Object.getOwnPropertyDescriptor(source, captured.key);
  const expected = captured.descriptor;

  if (actual === undefined || expected === undefined) return actual === expected;
  if (!("value" in actual) || !("value" in expected)) return false;

  return (
    actual.value === expected.value &&
    actual.writable === expected.writable &&
    actual.enumerable === expected.enumerable &&
    actual.configurable === expected.configurable
  );
}

function recheckActualQueryStorePaths(record: ActualQueryPreparationRecord): void {
  for (const path of record.sourcePaths) {
    for (const node of path.nodes) {
      if (Object.getPrototypeOf(node.source) !== node.prototype)
        throw new RenderFault(
          "query-environment-expired",
          "The actual query Store prototype changed",
        );

      for (const descriptor of node.descriptors) {
        if (!descriptorMatches(node.source, descriptor))
          throw new RenderFault("query-environment-expired", "Actual query Store metadata changed");
      }
    }
  }
}

function registerActualQueryStoreSource(store: object, record: ActualQueryPreparationRecord): void {
  recheckActualQueryStorePaths(record);
  const existing = record.sourcePaths.find((path) => path.source === store);

  if (existing !== undefined) {
    return;
  }

  const path = captureActualQueryStorePath(store);

  record.sourcePaths.push(path);

  for (const alias of path.aliases) registerActualQuerySource(alias, record);
}

function bindPreparedQueryAwaiter<T, P>(
  waiter: PreparedCommittedQueryWait<unknown, unknown>,
  source: Pick<
    PreparedQuerySource<T, P>,
    "store" | "recover" | "passivePreparation" | "assertCurrent" | "result"
  >,
): void {
  waiter.bind(
    source.store,
    source.recover,
    source.passivePreparation?.assertReadable ?? source.assertCurrent ?? (() => undefined),
    source.result,
    source.passivePreparation !== undefined,
  );
}

function retainActualAcquiredQuerySource<T, P>(
  source: PreparedQuerySource<T, P> & { readonly view: QueryView<T, P> },
): ActualAcquiredQuerySource {
  const prepared = source.result;
  const recheck = source.passivePreparation?.recheck ?? source.assertCurrent ?? (() => undefined);
  let issued: ActualQueryResult | undefined;

  return Object.freeze({
    get result() {
      const transfer = prepared?.transfer;

      if (!transfer) return undefined;
      if (issued?.source !== transfer.source) issued = Object.freeze({ ...transfer, recheck });

      return issued;
    },
    primaryWatch: source.primaryWatch,
    store: source.store,
    binding: source.binding,
    view: source.view,
    bindAwaiter: (waiter: PreparedCommittedQueryWait<unknown, unknown>) =>
      bindPreparedQueryAwaiter(waiter, source),
  });
}

function allocateActualQueryAwaitAliasId(record: ActualQueryPreparationRecord): number {
  if (!Number.isSafeInteger(record.nextAwaitAliasId) || record.nextAwaitAliasId < 1)
    throw new RangeError("The actual query await alias sequence is exhausted");

  const id = record.nextAwaitAliasId;

  record.nextAwaitAliasId += 1;

  return id;
}

function recordActualQueryAwaitAlias(
  record: ActualQueryPreparationRecord,
  owner: Owner,
  accessor: Accessor<unknown>,
): ActualQueryAwaitAlias {
  const key = accessor as object;
  const existing = actualQueryAwaitAliases.get(key);

  if (existing !== undefined) {
    if (
      actualQueryPreparations.get(key) !== record ||
      existing.owner !== owner ||
      existing.accessor !== accessor
    )
      throw new TypeError("An actual query accessor already belongs to another await event");

    return existing;
  }

  const alias: ActualQueryAwaitAlias = Object.freeze({
    owner,
    id: allocateActualQueryAwaitAliasId(record),
    accessor,
  });

  actualQueryPreparations.set(key, record);
  actualQueryAwaitAliases.set(key, alias);

  return alias;
}

/**
 * Prepare the genuine receiver accessor for one response-scoped query alias.
 * @param sourceOwner - Owner that created the exact new Data query view.
 * @param exactActualView - The exact view returned by the new Data call.
 * @param consumerOwner - Actual Owner that will use the accessor.
 * @param wireAliasKey - Opaque response-scoped memo key.
 * @param sourceAliasId - Optional actual source alias ID supplied by the caller.
 * @returns A native Data accessor bound after the real Store is acquired.
 * @internal
 */
export function prepareResumeQueryAccessor(
  sourceOwner: Owner,
  exactActualView: unknown,
  consumerOwner: Owner,
  wireAliasKey: string,
  sourceAliasId?: number,
): Accessor<unknown> {
  if (
    exactActualView === null ||
    (typeof exactActualView !== "object" && typeof exactActualView !== "function")
  )
    throw new TypeError("Receiver query accessors require the exact actual Data view");

  if (wireAliasKey.length === 0)
    throw new TypeError("Receiver query accessors require a response-scoped alias key");

  if (sourceAliasId !== undefined && (!Number.isSafeInteger(sourceAliasId) || sourceAliasId < 0))
    throw new TypeError("A source await alias ID must be a nonnegative safe integer");

  sourceOwner.assertActive();
  consumerOwner.assertActive();

  if (sourceOwner.context !== consumerOwner.context)
    throw new RenderFault("resume-source", "The query accessor Owner belongs to another context");

  const record = actualQueryPreparations.get(exactActualView as object);

  if (record === undefined || record.owner !== sourceOwner || record.view !== exactActualView)
    throw new TypeError("Receiver query accessors require this Owner's exact actual query view");

  const existing = record.resumeAwaiters.get(wireAliasKey);

  if (existing !== undefined) {
    if (
      existing.owner !== consumerOwner ||
      (sourceAliasId !== undefined && existing.sourceAliasId !== sourceAliasId)
    )
      throw new TypeError("A response-scoped query alias already belongs to another receiver");

    return existing.alias.accessor;
  }

  const aliasId = sourceAliasId ?? allocateActualQueryAwaitAliasId(record);

  if (aliasId >= record.nextAwaitAliasId) record.nextAwaitAliasId = aliasId + 1;

  const waiter = prepareActualQueryWait<unknown, unknown>(consumerOwner, record.graph, true);
  const alias: ActualQueryAwaitAlias = Object.freeze({
    owner: consumerOwner,
    id: aliasId,
    accessor: waiter.accessor,
  });
  const prepared: PreparedResumeQueryAwaiter = Object.freeze({
    owner: consumerOwner,
    sourceAliasId: aliasId,
    alias,
    waiter,
  });

  record.resumeAwaiters.set(wireAliasKey, prepared);

  const accessorKey = waiter.accessor as object;

  actualQueryPreparations.set(accessorKey, record);
  actualQueryResumeAwaitAliases.set(accessorKey, alias);
  resumedQueryOwners.add(consumerOwner);

  if (record.acquiredSource !== undefined) record.acquiredSource.bindAwaiter(waiter);

  return waiter.accessor;
}

export function prepareTransferredQueryAwaiters(
  view: object,
  store: object,
  value: unknown,
): readonly (() => void)[] {
  const record = actualQueryPreparations.get(view);

  if (
    record?.view !== view ||
    record.sourceRole !== "raw" ||
    record.acquiredSource?.store !== store ||
    record.passivePreparation?.claim.store !== store ||
    record.acquiredSource.result
  )
    return [];

  const ready: (() => void)[] = [];

  for (const entry of record.resumeAwaiters.values()) {
    const settle = entry.waiter.prepareAdoption(store, value);

    if (settle) ready.push(settle);
  }

  return ready;
}

function actualQueryPreparationSnapshot(
  record: ActualQueryPreparationRecord,
  awaitAlias?: ActualQueryAwaitAlias,
): ActualQueryPreparationSnapshot {
  let recheckSourceAliases = actualQuerySourceRechecks.get(record);

  if (recheckSourceAliases === undefined) {
    recheckSourceAliases = (): void => recheckActualQueryStorePaths(record);
    actualQuerySourceRechecks.set(record, recheckSourceAliases);
  }

  return Object.freeze({
    kind: record.kind,
    sourceRole: record.sourceRole,
    view: record.view!,
    owner: record.owner,
    graph: record.graph,
    binding: record.acquiredSource?.binding,
    definition: record.definition,
    registration: record.registration,
    checkedUse: record.checkedUse,
    environment: record.environment,
    options: record.options,
    preparedInputReceipt: record.preparedInputReceipt,
    store: record.acquiredSource?.store,
    result: record.acquiredSource?.result,
    primaryWatch: record.acquiredSource?.primaryWatch,
    phase: record.phase,
    phaseConstruction: record.phaseConstruction,
    phaseState: record.phaseState,
    adoptedOutcome: record.adoptedOutcome,
    callFacts: record.callFacts,
    preparationDelivered: record.preparationDelivered,
    awaitAlias,
    recheckSourceAliases,
    passivePreparation: record.passivePreparation,
    hasOriginalPreparation: record.hasOriginalPreparation,
    originalPreparation: record.originalPreparation,
    hasSuccessfulInput: record.hasSuccessfulInput,
    successfulInput: record.successfulInput,
    hasFailure: record.hasFailure,
    failure: record.failure,
    physicalPreparation: record.physicalPreparation,
    deliveryStarted: record.deliveryStarted,
    deliveryCompleted: record.deliveryCompleted,
    acquiredSource:
      record.acquiredSource === undefined
        ? undefined
        : Object.freeze({
            store: record.acquiredSource.store,
            binding: record.acquiredSource.binding,
            view: record.acquiredSource.view,
          }),
  });
}

/**
 * Read the actual preparation retained for a Data query view or its exact await result.
 * @param owner - Exact Owner that created the query view.
 * @param actualViewOrReceipt - The view, delivered accessor, or opaque receipt returned by this module.
 * @returns Current preparation facts when the object belongs to this Owner.
 * @internal
 */
export function readActualQueryPreparation(
  owner: Owner,
  actualViewOrReceipt: unknown,
): ActualQueryPreparationSnapshot | undefined {
  if (
    actualViewOrReceipt === null ||
    (typeof actualViewOrReceipt !== "object" && typeof actualViewOrReceipt !== "function")
  )
    return undefined;

  const key = actualViewOrReceipt as object;
  const record = actualQueryPreparations.get(key);

  if (record === undefined || record.view === undefined) return undefined;

  const awaitAlias = actualQueryResumeAwaitAliases.get(key) ?? actualQueryAwaitAliases.get(key);

  if (record.owner !== owner && awaitAlias?.owner !== owner) return undefined;

  return actualQueryPreparationSnapshot(record, awaitAlias);
}

/** Exact Query source readiness retained for resume preparation. @internal */
export interface PreparedQueryResumeSource {
  /** Actual Owner that issued this view. */
  readonly owner: Owner;
  /** Exact returned Query view, never a source alias. */
  readonly view: object;
  /** The original acquisition gate, or undefined for a raw source with no gate. */
  readonly preparationDelivered: Promise<void> | undefined;
  /** Read the same source's current preparation outcome, including failure. */
  snapshot(): ActualQueryPreparationSnapshot;
  /** Recheck Owner, view, receipt and any retained Store aliases. */
  recheck(): void;
}

/**
 * Bind resume preparation to one exact Query view and its authentic lifecycle gate.
 * @param owner - Exact Owner that issued the view.
 * @param actualView - Exact returned Query view.
 * @returns The actual resume source handle, or undefined for an unrelated view.
 * @internal
 */
export function prepareQueryResumeSource(
  owner: Owner,
  actualView: unknown,
): PreparedQueryResumeSource | undefined {
  owner.assertActive();

  if (actualView === null || (typeof actualView !== "object" && typeof actualView !== "function"))
    return undefined;

  const view = actualView as object;
  const record = actualQueryPreparations.get(view);

  if (record === undefined || record.view !== view || record.owner !== owner) return undefined;

  const preparationDelivered = record.preparationDelivered;

  const snapshot = (): ActualQueryPreparationSnapshot => {
    owner.assertActive();

    if (
      actualQueryPreparations.get(view) !== record ||
      record.view !== view ||
      record.owner !== owner ||
      record.preparationDelivered !== preparationDelivered
    )
      throw new RenderFault(
        "query-source-expired",
        "The actual Query source changed during resume preparation",
      );

    return actualQueryPreparationSnapshot(record);
  };

  const recheck = (): void => {
    snapshot().recheckSourceAliases();
  };

  return Object.freeze({
    owner,
    view,
    preparationDelivered,
    snapshot,
    recheck,
  });
}

/** Resolve an exact query object or delivered accessor from its actual realm context. @internal */
export function readActualQueryPreparationInContext(
  context: object,
  actualViewOrAccessor: unknown,
): ActualQueryPreparationSnapshot | undefined {
  if (
    actualViewOrAccessor === null ||
    (typeof actualViewOrAccessor !== "object" && typeof actualViewOrAccessor !== "function")
  )
    return undefined;

  const key = actualViewOrAccessor as object;
  const record = actualQueryPreparations.get(key);

  if (record === undefined || record.view === undefined) return undefined;

  const awaitAlias = actualQueryResumeAwaitAliases.get(key) ?? actualQueryAwaitAliases.get(key);

  if (awaitAlias !== undefined)
    return awaitAlias.owner.context === context
      ? actualQueryPreparationSnapshot(record, awaitAlias)
      : undefined;

  return record.owner.context === context ? actualQueryPreparationSnapshot(record) : undefined;
}

/**
 * Resolve a source Store or native phase readable by its exact context identity.
 * @param context - Actual Owner context whose Data calls may own the source.
 * @param actualStoreOrPhaseReadable - Exact Store, base Store, or readable object identity.
 * @param checkedUse - Optional exact compiler use for shared source identities.
 * @param actualView - Optional exact view for shared uses within one context.
 * @returns The unique matching Data query preparation, or undefined when ambiguous.
 * @internal
 */
export function readActualQueryPreparationForSource(
  context: object,
  actualStoreOrPhaseReadable: unknown,
  checkedUse?: object,
  actualView?: unknown,
): ActualQueryPreparationSnapshot | undefined {
  if (
    actualStoreOrPhaseReadable === null ||
    (typeof actualStoreOrPhaseReadable !== "object" &&
      typeof actualStoreOrPhaseReadable !== "function")
  )
    return undefined;

  const records = actualQueryPreparationsBySource.get(actualStoreOrPhaseReadable as object);

  if (records === undefined) return undefined;

  let match: ActualQueryPreparationRecord | undefined;

  for (let index = 0; index < records.length; index++) {
    const record = records[index];

    if (record === undefined) continue;

    if (
      record.owner.context !== context ||
      record.view === undefined ||
      (checkedUse !== undefined && record.checkedUse !== checkedUse) ||
      (actualView !== undefined && record.view !== actualView)
    )
      continue;

    if (match !== undefined) return undefined;

    match = record;
  }

  if (match === undefined) return undefined;

  recheckActualQueryStorePaths(match);

  return actualQueryPreparationSnapshot(match);
}

/** Resolve one unambiguous actual graph from a source identity. @internal */
export function readActualQueryGraphForSource(
  context: object,
  actualStoreOrPhaseReadable: unknown,
): Graph | undefined {
  if (
    actualStoreOrPhaseReadable === null ||
    (typeof actualStoreOrPhaseReadable !== "object" &&
      typeof actualStoreOrPhaseReadable !== "function")
  )
    return undefined;

  const records = actualQueryPreparationsBySource.get(actualStoreOrPhaseReadable as object);

  if (records === undefined) return undefined;

  let graph: Graph | undefined;

  for (const record of records) {
    if (record.owner.context !== context || record.view === undefined) continue;
    if (graph !== undefined && graph !== record.graph) return undefined;

    graph = record.graph;
  }

  return graph;
}

/** Retain an issued Data input receipt on its actual query preparation. @internal */
export function retainActualQueryPreparationReceipt(
  owner: Owner,
  actualViewOrReceipt: unknown,
  preparedInputReceipt: object,
): void {
  if (
    actualViewOrReceipt === null ||
    (typeof actualViewOrReceipt !== "object" && typeof actualViewOrReceipt !== "function")
  )
    throw new TypeError("A prepared input receipt requires its actual query preparation");

  const record = actualQueryPreparations.get(actualViewOrReceipt as object);

  if (
    record === undefined ||
    record.kind !== "profiled" ||
    record.owner !== owner ||
    record.view === undefined
  )
    throw new TypeError("A prepared input receipt belongs to another profiled query Owner");

  if (
    record.preparedInputReceipt !== undefined &&
    record.preparedInputReceipt !== preparedInputReceipt
  )
    throw new TypeError("A query preparation already has its issued input receipt");

  record.preparedInputReceipt = preparedInputReceipt;
}

/**
 * Stage receiver-only query outcome state without rewriting physical preparation facts.
 * @internal
 */
export function prepareAdoptedQueryOutcome(
  owner: Owner,
  actualView: unknown,
  outcome: AdoptedQueryOutcome,
): { recheck(): void; publish(): void } {
  const preparation = readActualQueryPreparation(owner, actualView);
  const actualRecord =
    actualView !== null && (typeof actualView === "object" || typeof actualView === "function")
      ? actualQueryPreparations.get(actualView as object)
      : undefined;

  if (preparation?.adoptedOutcome !== undefined) {
    const view = preparation.view;
    const phase = preparation.phase;
    const previousOutcome = preparation.adoptedOutcome;

    return Object.freeze({
      recheck: (): void => {
        if (
          actualRecord === undefined ||
          actualQueryPreparations.get(view) !== actualRecord ||
          actualRecord.owner !== owner ||
          actualRecord.view !== view ||
          actualRecord.phase !== phase ||
          actualRecord.adoptedOutcome !== previousOutcome
        )
          throw new RenderFault(
            "query-environment-expired",
            "The existing Data query outcome changed before the no-rehydrate cut",
          );

        recheckActualQueryStorePaths(actualRecord);
      },
      publish: (): void => undefined,
    });
  }

  const deliveredPassiveStore =
    preparation?.kind === "profiled" &&
    preparation.phaseState === "acquired" &&
    preparation.passivePreparation !== undefined &&
    preparation.deliveryCompleted === true;
  const deliveredFailureWithoutStore =
    preparation?.kind === "profiled" &&
    preparation.phaseState === "failed" &&
    preparation.hasFailure &&
    !preparation.hasSuccessfulInput &&
    preparation.store === undefined &&
    preparation.deliveryCompleted === true;

  if (
    preparation === undefined ||
    preparation.kind !== "profiled" ||
    preparation.phase === undefined ||
    (!deliveredPassiveStore && !deliveredFailureWithoutStore)
  )
    throw new TypeError("Adopted query outcomes require a delivered profiled Data query");

  if (
    (outcome.phase !== "acquired" && outcome.phase !== "failed") ||
    typeof outcome.hasFailure !== "boolean" ||
    (outcome.phase === "acquired" && outcome.hasFailure)
  )
    throw new TypeError("The adopted query outcome is invalid");

  const stagedOutcome: AdoptedQueryOutcome = Object.freeze(
    outcome.hasFailure
      ? { phase: outcome.phase, hasFailure: true, failure: outcome.failure }
      : { phase: outcome.phase, hasFailure: false },
  );
  const record = actualQueryPreparations.get(actualView as object);
  const view = preparation.view;
  const phase = preparation.phase;
  const passivePreparation = preparation.passivePreparation;
  const expectedPhaseState = preparation.phaseState;

  const recheck = (): void => {
    owner.assertActive();

    if (
      record === undefined ||
      actualQueryPreparations.get(view) !== record ||
      record.owner !== owner ||
      record.view !== view ||
      record.phase !== phase ||
      record.passivePreparation !== passivePreparation ||
      record.phaseState !== expectedPhaseState ||
      record.deliveryCompleted !== true ||
      record.adoptedOutcome !== undefined
    )
      throw new RenderFault("query-environment-expired", "The adopted Data query outcome expired");

    passivePreparation?.recheck();
  };

  return Object.freeze({
    recheck,
    publish: (): void => {
      record!.adoptedOutcome = stagedOutcome;
    },
  });
}

/**
 * Attach an actual native source identity to its Data query receipt.
 * @internal
 */
export function retainActualQuerySourceAlias(
  owner: Owner,
  actualView: unknown,
  actualStoreOrReadable: unknown,
): void {
  if (
    actualView === null ||
    (typeof actualView !== "object" && typeof actualView !== "function") ||
    actualStoreOrReadable === null ||
    (typeof actualStoreOrReadable !== "object" && typeof actualStoreOrReadable !== "function")
  )
    throw new TypeError("Actual query source aliases require object identities");

  const record = actualQueryPreparations.get(actualView as object);

  if (record === undefined || record.owner !== owner || record.view !== actualView)
    throw new TypeError("The query source alias does not belong to this Owner's actual view");

  registerActualQueryStoreSource(actualStoreOrReadable as object, record);
}

/** Validate one fresh invocation before acquiring its real graph query. */
export function createPreparedQueryView<Input, T, P = never>(
  owner: Owner,
  graph: Graph,
  prepare: (track: ValidationWorkTracker) => Input | PromiseLike<Input>,
  acquire: (
    input: Input,
    preparationReceipt: object,
    progress: readonly QueryProgressCohortEntry<T, P>[],
    assertCurrent: () => void,
  ) => PreparedQuerySource<T, P>,
  callerSignal?: AbortSignal,
  assertAuthority: () => void = () => {},
  actualData?: {
    readonly definition: object;
    readonly registration: object;
    readonly checkedUse?: object;
    readonly environment: object;
    readonly options: unknown;
    readonly callFacts?: ActualQueryCallFacts;
    readonly readOnlyOutput?: boolean;
    readonly liveRawProgress?: boolean;
  },
): ValidationQueryView<T, P> {
  owner.assertActive();

  const context = owner.context;
  const version = graph.resetVersion.get();
  const liveRawProgress = actualData === undefined || actualData.liveRawProgress === true;
  const phase = signal<"validating" | "failed" | "acquired">("validating", {
    label: "query:input-validation",
  });
  const phaseConstruction = captureReactiveConstruction(phase);
  let acquired:
    | (PreparedQuerySource<T, P> & {
        readonly view: QueryView<T, P>;
        readonly readySource: { readonly ready: Promise<T> };
      })
    | undefined;
  let failure: unknown;
  let finished = false;
  let deliveryStarted = false;
  let prepareInvoked = false;
  let validationDelivery: PromiseWithResolvers<void> | undefined;
  let physicalPreparation: PhysicalOwnerQueryPreparation | undefined;
  let cohortStore: QueryStore<T, P> | undefined;
  let cohortObservation: QueryProgressObservation<P> | undefined;
  const pendingProgress = new Set<() => QueryProgressCohortEntry<T, P>>();

  const preparationReceipt = Object.freeze(Object.create(null)) as object;
  let resolvePreparationDelivered!: () => void;
  let rejectPreparationDelivered!: (reason: unknown) => void;
  const preparationDelivered = new Promise<void>((resolve, reject) => {
    resolvePreparationDelivered = resolve;
    rejectPreparationDelivered = reject;
  });

  void preparationDelivered.catch(() => undefined);
  const preparationRecord: ActualQueryPreparationRecord = {
    kind: "profiled",
    sourceRole: actualData?.callFacts?.sourceRole ?? "bound",
    view: undefined,
    owner,
    graph,
    definition: actualData?.definition,
    registration: actualData?.registration,
    checkedUse: actualData?.checkedUse,
    environment: actualData?.environment,
    options: actualData?.options,
    preparedInputReceipt: undefined,
    phase,
    phaseConstruction,
    phaseState: "validating",
    adoptedOutcome: undefined,
    callFacts: actualData?.callFacts,
    preparationDelivered,
    nextAwaitAliasId: 1,
    resumeAwaiters: new Map(),
    passivePreparation: undefined,
    hasOriginalPreparation: false,
    originalPreparation: undefined,
    hasSuccessfulInput: false,
    successfulInput: undefined,
    hasFailure: false,
    failure: undefined,
    physicalPreparation: undefined,
    deliveryStarted: false,
    deliveryCompleted: false,
    acquiredSource: undefined,
    sourcePaths: [],
  };

  actualQueryPreparations.set(preparationReceipt, preparationRecord);
  registerActualQuerySource(phase as object, preparationRecord);
  let stopReset: (() => void) | undefined;
  let resolveAcquisition!: (
    source: PreparedQuerySource<T, P> & { readonly view: QueryView<T, P> },
  ) => void;
  let rejectAcquisition!: (reason: unknown) => void;
  const acquisition = new Promise<PreparedQuerySource<T, P> & { readonly view: QueryView<T, P> }>(
    (resolve, reject) => {
      resolveAcquisition = resolve;
      rejectAcquisition = reject;
    },
  );
  let resolveReady!: (storeReady: Promise<T>) => void;
  let rejectReady!: (reason?: unknown) => void;
  const ready = new Promise<T>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  let readyRequested = false;
  let acquisitionRequested = false;
  let passiveActivated = false;

  void acquisition.catch(() => undefined);
  void ready.catch(() => undefined);

  function deliverRequestedReady(source: NonNullable<typeof acquired>): void {
    if (!readyRequested) return;

    const { readySource, store } = source;

    if (readySource === store) {
      resolveReady(store.ready);
      return;
    }

    try {
      resolveReady(readySource.ready);
    } catch (cause) {
      rejectReady(cause);
    }
  }

  const stop = (): void => {
    const unsubscribe = stopReset;

    stopReset = undefined;

    if (unsubscribe !== undefined)
      stopPreparedQueryListener(owner, () => preparationDelivered, unsubscribe);

    stopPreparedQueryListener(
      owner,
      () => preparationDelivered,
      () => {
        owner.signal.removeEventListener("abort", onOwnerAbort);
      },
    );

    if (callerSignal !== undefined)
      stopPreparedQueryListener(
        owner,
        () => preparationDelivered,
        () => {
          callerSignal.removeEventListener("abort", onCallerAbort);
        },
      );
  };

  const fail = (reason: unknown, readyReason: unknown = reason): void => {
    if (finished) return;

    finished = true;
    failure = reason;
    preparationRecord.hasFailure = true;
    preparationRecord.failure = reason;
    pendingProgress.clear();
    rejectPreparationDelivered(reason);
    rejectReady(readyReason);

    stop();
    rejectAcquisition(reason);
    preparationRecord.phaseState = "failed";
    phase.set("failed");
  };

  const onOwnerAbort = (): void => {
    const reason = owner.signal.reason ?? new RenderFault("cancelled", "Owner disposed");

    // Only registered views have a scoped wait. Preparation keeps the original cause.
    fail(reason, actualData ? new DOMException("Query view closed", "AbortError") : reason);
  };

  const onCallerAbort = (): void => {
    fail(callerSignal?.reason ?? new DOMException("Query validation cancelled", "AbortError"));
  };

  const assertCurrent = (): void => {
    owner.assertActive();
    assertAuthority();

    if (owner.signal.aborted)
      throw owner.signal.reason ?? new RenderFault("cancelled", "Owner disposed");

    if (callerSignal?.aborted)
      throw callerSignal.reason ?? new DOMException("Query validation cancelled", "AbortError");

    if (owner.context !== context || graph.resetVersion.get() !== version)
      throw new RenderFault("query-reset-expired", "Query input validation was superseded");
  };

  const assertProgressStoreCurrent = (store: QueryStore<T, P>): void => {
    if (
      store.graph !== graph.id ||
      (cohortStore !== undefined && cohortStore !== store) ||
      (acquired !== undefined && acquired.store !== store)
    )
      throw new TypeError("Query progress cohort changed its source Store");

    if (acquired) {
      owner.assertReadable();
      assertAuthority();
      acquired.assertCurrent?.();
    } else {
      if (finished) throw failure;
      assertCurrent();
    }

    cohortObservation?.capture();
  };

  const accept = (input: Input): void => {
    preparationRecord.hasSuccessfulInput = true;
    preparationRecord.successfulInput = input;
    deliveryStarted = true;
    preparationRecord.deliveryStarted = true;

    if (finished) {
      preparationRecord.deliveryCompleted = true;

      return;
    }

    let source: PreparedQuerySource<T, P> | undefined;
    let released = false;

    const release = (): void => {
      if (released || !source) return;

      released = true;
      source.release?.();
    };

    try {
      assertCurrent();

      const progress: QueryProgressCohortEntry<T, P>[] = [];
      const projections = Array.from(pendingProgress);

      for (const prepareProgress of projections) {
        if (!pendingProgress.delete(prepareProgress)) continue;
        assertCurrent();
        progress.push(prepareProgress());
      }

      pendingProgress.clear();
      source = acquire(input, preparationReceipt, Object.freeze(progress), assertCurrent);

      if (cohortStore !== undefined && cohortStore !== source.store)
        throw new TypeError("Query progress cohort did not retain its acquired Store");

      if (
        (actualData?.callFacts !== undefined &&
          (source.binding === undefined ? "raw" : "bound") !== preparationRecord.sourceRole) ||
        (source.result !== undefined) !== (actualData?.readOnlyOutput === true)
      )
        throw new TypeError("Prepared Query acquisition has a different source role or result");

      if (finished) {
        release();

        return;
      }

      assertCurrent();

      if (source.passivePreparation === undefined) source.assertCurrent?.();
      else source.passivePreparation.recheck();

      for (const resumeAwaiter of preparationRecord.resumeAwaiters.values())
        bindPreparedQueryAwaiter(resumeAwaiter.waiter, source);

      source = {
        ...source,
        onAwaitedAccessor: (consumer, accessor) =>
          recordActualQueryAwaitAlias(preparationRecord, consumer, accessor),
      };

      if (source.passivePreparation !== undefined) {
        const passive = source.passivePreparation;
        const publish = passive.publish;

        // Acquisition removes the preparation listener before activation can forward readiness.
        owner.onRelease(() => {
          if (!passiveActivated && readyRequested)
            rejectReady(new DOMException("Query view closed", "AbortError"));
        });

        source = {
          ...source,
          passivePreparation: Object.freeze({
            ...passive,
            publish: (): void => {
              publish();
            },
            activate: (): void => {
              if (!acquired) return;

              let activationFailed = false;
              let activationFailure: unknown;

              try {
                passive.activate?.();
              } catch (cause) {
                activationFailed = true;
                activationFailure = cause;
              }

              passiveActivated = true;
              if (acquisitionRequested) resolveAcquisition(acquired);
              deliverRequestedReady(acquired);

              if (activationFailed) throw activationFailure;
            },
          }),
        };
      }

      const suppliedView = source.view;
      const view =
        suppliedView ?? createQueryView(owner, graph, source.store, source.recover, source);

      assertCurrent();

      if (source.passivePreparation === undefined) source.assertCurrent?.();
      else source.passivePreparation.recheck();

      const result = source.result;

      acquired = {
        ...source,
        view,
        readySource: result
          ? {
              get ready() {
                return result.ready();
              },
            }
          : (suppliedView ?? source.store),
      };
      preparationRecord.acquiredSource = retainActualAcquiredQuerySource(acquired);
      registerActualQueryStoreSource(source.store, preparationRecord);
      finished = true;

      stop();
      preparationRecord.passivePreparation = acquired.passivePreparation;

      if (acquired.passivePreparation === undefined) {
        resolveAcquisition(acquired);
        deliverRequestedReady(acquired);
      }

      preparationRecord.phaseState = "acquired";
      phase.set("acquired");
      resolvePreparationDelivered();
    } catch (error) {
      try {
        release();
      } catch (cleanup) {
        fail(new AggregateError([error, cleanup], "Query acquisition cleanup failed"));

        return;
      }

      fail(error);
    }
  };

  const readPhase = (): "validating" | "failed" | "acquired" => {
    owner.assertReadable();
    assertAuthority();
    currentRenderOwner()?.assertReadable();

    return phase.get();
  };

  const displayedResult = () => acquired?.readProjection?.() ?? acquired?.result?.read();

  const requireView = (): QueryView<T, P> => {
    owner.assertActive();

    if (!acquired)
      throw new TypeError(
        "Query store methods require successful input validation and acquisition",
      );

    acquired.assertCurrent?.();

    return acquired.view;
  };

  const projectRaw = (
    policy?: AccumulatePolicy | ReducePolicy<P, any>,
  ): QueryProgressView<unknown> => {
    owner.assertActive();
    assertAuthority();
    acquired?.assertCurrent?.();
    const preparedPolicy = prepareQueryProgressPolicy<P, any>(policy);
    const initialProgressValue =
      preparedPolicy === undefined
        ? undefined
        : preparedPolicy.kind === "reduce"
          ? preparedPolicy.initial
          : [];

    const create = (source: PreparedQuerySource<T, P>): QueryProgressView<unknown> =>
      createQueryProgressForStore(owner, graph, source.store, preparedPolicy, source.assertCurrent);

    if (acquired) {
      acquired.assertCurrent?.();

      return create(acquired);
    }

    if (cohortStore !== undefined && !finished) {
      const store = cohortStore;

      assertProgressStoreCurrent(store);

      return createQueryProgressForStore(owner, graph, store, preparedPolicy, () =>
        assertProgressStoreCurrent(store),
      );
    }

    acquisitionRequested = true;

    const current = signal<QueryProgressView<unknown> | undefined>(undefined, {
      label: "query:prepared-progress-view",
    });
    const localFailure = signal<{ readonly error: unknown } | undefined>(undefined, {
      label: "query:prepared-progress-error",
    });
    let released = false;
    let joined = false;

    const prepareProgress = (): QueryProgressCohortEntry<T, P> => {
      const prepared = prepareQueryProgressView<T, P>(
        owner,
        preparedPolicy,
        () => {
          if (cohortStore === undefined) assertCurrent();
          else assertProgressStoreCurrent(cohortStore);
        },
        (store, observation) => {
          assertProgressStoreCurrent(store);
          cohortStore = store;
          cohortObservation = observation;
          current.set(prepared.view);
          assertProgressStoreCurrent(store);
        },
      );

      joined = true;

      return prepared.entry;
    };

    if (liveRawProgress && !finished) pendingProgress.add(prepareProgress);

    owner.onRelease(() => {
      released = true;
      pendingProgress.delete(prepareProgress);
    });

    void acquisition.then(
      (source) => {
        if (released || joined) return;

        try {
          current.set(create(source));
        } catch (error) {
          localFailure.set({ error });
        }
      },
      () => undefined,
    );

    const readCurrent = (currentPhase = readPhase()): QueryProgressView<unknown> | undefined => {
      if (joined && currentPhase === "failed") return undefined;
      const progress = current.get();

      if (joined && progress !== undefined && cohortStore !== undefined && cohortObservation) {
        const observation = cohortObservation;

        admitQueryProgressRead(owner, graph, cohortStore, () => observation.capture());
      }

      return progress;
    };

    return Object.freeze({
      value: () => {
        const progress = readCurrent();

        return progress === undefined ? initialProgressValue : progress.value();
      },
      pending: () => {
        const currentPhase = readPhase();

        if (currentPhase === "validating" && !joined) return true;
        if (currentPhase === "failed" || localFailure.get() !== undefined) return false;

        const progress = readCurrent(currentPhase);

        return progress === undefined ? true : progress.pending();
      },
      error: () => {
        const currentPhase = readPhase();

        if (currentPhase === "failed") return failure;

        const local = localFailure.get();

        return local === undefined ? readCurrent(currentPhase)?.error() : local.error;
      },
      status: () => {
        const currentPhase = readPhase();

        if (currentPhase === "failed" || localFailure.get() !== undefined) return "failed";
        if (currentPhase === "validating" && !joined) return "pending";

        return readCurrent(currentPhase)?.status() ?? "pending";
      },
    });
  };

  const project = ((policy?: AccumulatePolicy | ReducePolicy<P, any>) => {
    const progress = projectRaw(policy);

    if (!actualData?.readOnlyOutput) return progress;

    return validatedProgress(progress, () => {
      readPhase();

      return acquired?.result;
    });
  }) as QueryProgressProject<P>;

  const recordActualQueryAccessor = (consumer: Owner, accessor: Accessor<T>): void => {
    recordActualQueryAwaitAlias(preparationRecord, consumer, accessor);
  };

  const wait = (consumer: Owner, consumeAfterAcquisition: boolean): Promise<Accessor<T>> => {
    assertAuthority();

    if (consumer.signal.aborted || consumer.state === "cleaning" || consumer.state === "destroyed")
      return Promise.reject(
        consumer.signal.reason ?? new RenderFault("cancelled", "Owner disposed"),
      );

    if (
      acquired &&
      (acquired.result === undefined ||
        acquired.passivePreparation === undefined ||
        passiveActivated)
    ) {
      acquired.assertCurrent?.();

      return waitForCommitted(
        consumer,
        graph,
        acquired.store,
        acquired.recover,
        acquired.assertCurrent,
        (accessor) => recordActualQueryAccessor(consumer, accessor),
        acquired.result,
      );
    }

    acquisitionRequested = true;

    const waiting = new Promise<PreparedQuerySource<T, P>>((resolve, reject) => {
      let settled = false;

      const finish = (complete: () => void): void => {
        if (settled) return;

        settled = true;

        stopPreparedQueryListener(
          consumer,
          () => waiting,
          () => {
            consumer.signal.removeEventListener("abort", abort);
          },
        );
        complete();
      };

      const abort = (): void => {
        finish(() =>
          reject(consumer.signal.reason ?? new RenderFault("cancelled", "Owner disposed")),
        );
      };

      consumer.signal.addEventListener("abort", abort, { once: true });

      void acquisition.then(
        (source) => finish(() => resolve(source)),
        (error: unknown) => finish(() => reject(error)),
      );

      if (consumer.signal.aborted) abort();
    });

    return waiting.then((source) => {
      const { store, recover } = source;

      consumer.assertActive();
      assertAuthority();

      if (consumeAfterAcquisition)
        consumer.asyncBoundary?.consumeQuery(consumer, graph, store, "value");

      return waitForCommitted(
        consumer,
        graph,
        store,
        recover,
        source.assertCurrent,
        (accessor) => recordActualQueryAccessor(consumer, accessor),
        source.result,
      );
    });
  };

  const view = {
    graph: graph.id,

    get key() {
      assertAuthority();

      acquired?.assertCurrent?.();

      return acquired?.store.key;
    },

    get source() {
      owner.assertReadable();
      assertAuthority();
      acquired?.assertCurrent?.();

      if (liveRawProgress) phase.get();
      if (acquired !== undefined) return acquired.store;
      if (finished || cohortStore === undefined) return undefined;
      assertProgressStoreCurrent(cohortStore);

      return cohortStore;
    },

    get ready() {
      owner.assertReadable();
      assertAuthority();

      if (
        acquired &&
        (acquired.result === undefined ||
          acquired.passivePreparation === undefined ||
          passiveActivated)
      ) {
        acquired.assertCurrent?.();

        return acquired.readySource.ready;
      }

      readyRequested = true;

      return ready;
    },

    value: () => {
      readPhase();

      // Retain the original source read even while a scoped projection is visible.
      const raw = acquired?.view.value();
      const result = displayedResult();

      if (!result) return raw;

      return result.kind === "value" ? result.value : undefined;
    },
    observationIssue: () => {
      readPhase();

      return acquired?.view.observationIssue();
    },
    pending: () =>
      readPhase() === "validating" ||
      (acquired?.view.pending() ?? false) ||
      displayedResult()?.kind === "validating",
    error: () => {
      if (readPhase() !== "failed") {
        const rawError = acquired?.view.error();
        const result = displayedResult();

        return result?.kind === "failed" ? result.reason : rawError;
      }

      const adopted = preparationRecord.adoptedOutcome;

      return adopted === undefined ? failure : adopted.hasFailure ? adopted.failure : undefined;
    },
    status: () => {
      const current = readPhase();

      if (current !== "acquired") return current;

      const status = acquired!.view.status();
      const result = displayedResult();

      if (result?.kind === "failed") return "failed";
      if (result?.kind === "validating") return "validating";

      return status;
    },
    ...(actualData?.readOnlyOutput
      ? {}
      : {
          set: (next: T) => requireView().set(next),
          update: (next: (current: T | undefined) => T) => requireView().update(next),
        }),
    revalidate: (options) => requireView().revalidate(options),
    project,

    // Hesperia query views intentionally implement PromiseLike for direct await syntax.
    // oxlint-disable-next-line unicorn/no-thenable
    then(onfulfilled, onrejected) {
      return wait(owner, false).then(onfulfilled, onrejected);
    },
  } as ValidationQueryView<T, P>;

  const frozenView = view;

  Object.freeze(frozenView);
  preparationRecord.view = frozenView;
  actualQueryPreparations.set(frozenView, preparationRecord);

  registerFrameworkAwaitable(
    frozenView,
    owner,
    "query",
    (awaitingOwner) => {
      owner.assertReadable();

      return wait(awaitingOwner, true);
    },
    (awaitingOwner) => {
      owner.assertReadable();

      if (acquired)
        awaitingOwner.asyncBoundary?.consumeQuery(awaitingOwner, graph, acquired.store, "value");
    },
  );

  owner.signal.addEventListener("abort", onOwnerAbort, { once: true });
  callerSignal?.addEventListener("abort", onCallerAbort, { once: true });

  if (finished) {
    stop();

    return frozenView;
  }

  try {
    const unsubscribe = subscribe(graph.resetVersion, (current) => {
      if (current !== version)
        fail(new RenderFault("query-reset-expired", "Query input validation was superseded"));
    });

    if (finished) stopPreparedQueryListener(owner, () => preparationDelivered, unsubscribe);
    else stopReset = unsubscribe;

    assertCurrent();

    physicalPreparation = acquirePhysicalOwnerQueryPreparation(owner);
    preparationRecord.physicalPreparation = physicalPreparation;

    prepareInvoked = true;
    const prepared = prepare((original) => {
      // A physical server Owner already tracks preparation delivery separately.
      // An ordinary Owner must wait for both, even if the validator overrides then.
      if (!physicalPreparation) validationDelivery = Promise.withResolvers<void>();

      owner.onRelease(() => original.finally(() => validationDelivery?.promise));
    });

    preparationRecord.hasOriginalPreparation = true;
    preparationRecord.originalPreparation = prepared;

    retainPhysicalOwnerQueryPreparation(physicalPreparation, prepared);

    if (isPreparedPromise(prepared)) {
      if (physicalPreparation === undefined) {
        void Promise.resolve(prepared).then(
          (input) => {
            try {
              accept(input);
            } finally {
              preparationRecord.deliveryCompleted = true;
              validationDelivery?.resolve();
            }
          },
          (reason: unknown) => {
            deliveryStarted = true;
            preparationRecord.deliveryStarted = true;
            preparationRecord.deliveryCompleted = true;
            validationDelivery?.resolve();
            fail(reason);
          },
        );
      } else {
        const completion = nativeApply(nativePromiseResolve, NativePromise, [
          prepared,
        ]) as Promise<Input>;

        const deliver = (handler: () => void, rejected: boolean): void => {
          const completesDelivery = !deliveryStarted;

          deliveryStarted = true;
          preparationRecord.deliveryStarted = true;

          try {
            handler();
          } finally {
            if (completesDelivery) {
              preparationRecord.deliveryCompleted = true;
              completePhysicalOwnerQueryPreparationDelivery(physicalPreparation, rejected);
            }
          }
        };

        registerPhysicalOwnerQueryDelivery(
          physicalPreparation,
          prepared,
          completion,
          (input) => deliver(() => accept(input), false),
          (reason) => deliver(() => fail(reason), true),
        );
      }
    } else {
      accept(prepared);
      preparationRecord.deliveryCompleted = true;
      validationDelivery?.resolve();
    }
  } catch (error) {
    if (physicalPreparation === undefined) {
      validationDelivery?.resolve();

      if (prepareInvoked) {
        deliveryStarted = true;
        preparationRecord.deliveryStarted = true;
        preparationRecord.deliveryCompleted = true;
      }

      fail(error);
    } else {
      deliveryStarted = true;
      preparationRecord.deliveryStarted = true;

      try {
        fail(error);
      } finally {
        failPhysicalOwnerQueryDelivery(physicalPreparation, error);
        preparationRecord.deliveryCompleted = true;
      }
    }
  } finally {
    completePhysicalOwnerQueryPreparation(physicalPreparation);
  }

  return frozenView;
}

function stopPreparedQueryListener(
  owner: Owner,
  settled: () => Promise<unknown>,
  stop: () => void,
): void {
  try {
    stop();
  } catch (reason) {
    // A synchronous abort can run before the waiting consumer's promise is assigned.
    queueMicrotask(() => {
      const report = () => {
        try {
          reportFault(owner, reason);
        } catch (reportingFailure) {
          console.error(
            new AggregateError(
              [reason, reportingFailure],
              "Query listener cleanup reporting failed",
              {
                cause: reason,
              },
            ),
          );
        }
      };

      void settled().then(report, report);
    });
  }
}

function isPreparedPromise<T>(value: T | PromiseLike<T>): value is PromiseLike<T> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof Reflect.get(value, "then") === "function"
  );
}

/** Admit data reads to the actual render owner without enrolling callback-only reads. */
function admitQueryRead<T, P = never>(
  owner: Owner,
  graph: Graph,
  store: QueryStore<T, P>,
  kind: QueryReadKind,
): boolean {
  owner.assertReadable();

  if (isExecutingCleanup()) return true;

  const renderingOwner = currentRenderOwner();
  const consumer = renderingOwner ?? owner;

  consumer.assertReadable();

  const boundary = renderingOwner ? renderingOwner.asyncBoundary : owner.asyncBoundary;

  if (renderingOwner) boundary?.consumeQuery(renderingOwner, graph, store, kind);

  boundary?.assertQueryReadable(consumer, graph, store);

  return false;
}

/** Guard a progress read without enrolling it as ordinary query-value consumption. */
function admitQueryProgressRead<T, P>(
  owner: Owner,
  graph: Graph,
  store: QueryStore<T, P>,
  capture: () => unknown,
): void {
  owner.assertReadable();

  if (isExecutingCleanup()) {
    capture();

    return;
  }

  const renderingOwner = currentRenderOwner();
  const consumer = renderingOwner ?? owner;

  consumer.assertReadable();

  const boundary = renderingOwner ? renderingOwner.asyncBoundary : owner.asyncBoundary;

  boundary?.assertQueryReadable(consumer, graph, store);
  capture();
}

/** Build an owner-bound projection after its public caller validates the policy. */
function createQueryProgressForStore<T, P>(
  owner: Owner,
  graph: Graph,
  store: QueryStore<T, P>,
  policy: PreparedQueryProgressPolicy<P, any>,
  assertSourceCurrent?: () => void,
): QueryProgressView<unknown> {
  const observation = observeQueryProgress(store);
  const guard = (): void => {
    assertSourceCurrent?.();
    admitQueryProgressRead(owner, graph, store, () => observation.capture());
  };

  if (policy === undefined) return createQueryProgressView(owner, observation, undefined, guard);

  if (policy.kind === "accumulate")
    return createQueryProgressView(owner, observation, policy, guard);

  return createQueryProgressView(owner, observation, policy, guard);
}

/**
 * Record an actual raw Data query call without inventing a preparation phase.
 * @internal
 */
export function createActualRawQueryView<T, P = never>(
  owner: Owner,
  graph: Graph,
  callFacts: ActualQueryCallFacts,
  checkedUse: object | undefined,
  acquire: (preparationReceipt: object) => PreparedQuerySource<T, P>,
): QueryView<T, P> {
  owner.assertActive();

  if (
    callFacts.kind !== "raw" ||
    callFacts.sourceRole !== "raw" ||
    callFacts.owner !== owner ||
    callFacts.registration !== undefined ||
    typeof callFacts.member !== "function"
  )
    throw new TypeError("A raw Data query requires its exact unregistered graph call");

  const preparationReceipt = Object.freeze(Object.create(null)) as object;
  const record: ActualQueryPreparationRecord = {
    kind: "raw",
    sourceRole: "raw",
    view: undefined,
    owner,
    graph,
    definition: callFacts.definition,
    registration: undefined,
    checkedUse,
    environment: undefined,
    options: callFacts.args.length > 1 ? callFacts.args[1] : undefined,
    preparedInputReceipt: undefined,
    phase: undefined,
    phaseConstruction: undefined,
    phaseState: undefined,
    adoptedOutcome: undefined,
    callFacts,
    preparationDelivered: undefined,
    nextAwaitAliasId: 1,
    resumeAwaiters: new Map(),
    passivePreparation: undefined,
    hasOriginalPreparation: false,
    originalPreparation: undefined,
    hasSuccessfulInput: false,
    successfulInput: undefined,
    hasFailure: false,
    failure: undefined,
    physicalPreparation: undefined,
    deliveryStarted: false,
    deliveryCompleted: false,
    acquiredSource: undefined,
    sourcePaths: [],
  };

  actualQueryPreparations.set(preparationReceipt, record);

  let source: PreparedQuerySource<T, P>;

  try {
    source = acquire(preparationReceipt);
    if (source.passivePreparation !== undefined) source.passivePreparation.recheck();

    for (const resumeAwaiter of record.resumeAwaiters.values())
      bindPreparedQueryAwaiter(resumeAwaiter.waiter, source);

    source = {
      ...source,
      onAwaitedAccessor: (consumer, accessor) =>
        recordActualQueryAwaitAlias(record, consumer, accessor),
    };

    const view = source.view ?? createQueryView(owner, graph, source.store, source.recover, source);
    const acquired = { ...source, view };

    record.view = view;
    record.passivePreparation = acquired.passivePreparation;
    record.acquiredSource = retainActualAcquiredQuerySource(acquired);
    actualQueryPreparations.set(view as object, record);
    registerActualQueryStoreSource(source.store, record);

    return view;
  } catch (error) {
    record.hasFailure = true;
    record.failure = error;
    throw error;
  }
}

/** Adapt an Aeolia query store to Hesperia's owner-bound callable view. */
export function createQueryView<T, P = never>(
  owner: Owner,
  graph: Graph,
  store: QueryStore<T, P>,
  recover: RecoverQuery,
  source?: Pick<
    PreparedQuerySource<T, P>,
    "assertCurrent" | "observationIssue" | "onAwaitedAccessor"
  >,
): QueryView<T, P> {
  owner.assertActive();

  const read = <V>(kind: QueryReadKind, run: () => V): V => {
    source?.assertCurrent?.();
    admitQueryRead(owner, graph, store, kind);

    return run();
  };

  const liveStore = () => watchRefresh.get(recover)?.current() ?? store;
  const value: Accessor<T | undefined> = () => read("value", () => store.value.get());

  const pending: Accessor<boolean> = () => read("metadata", () => liveStore().pending.get());

  const error: Accessor<unknown> = () => read("metadata", () => liveStore().error.get());

  const status: Accessor<StoreStatus> = () => read("metadata", () => liveStore().status.get());

  const project = ((policy?: AccumulatePolicy | ReducePolicy<P, any>) => {
    owner.assertActive();
    source?.assertCurrent?.();
    const preparedPolicy = prepareQueryProgressPolicy<P, any>(policy);

    return createQueryProgressForStore(owner, graph, store, preparedPolicy, source?.assertCurrent);
  }) as QueryProgressProject<P>;

  const view = {
    key: store.key,
    graph: store.graph,
    value,
    pending,
    error,
    status,
    observationIssue: () => read("metadata", () => source?.observationIssue?.()),

    get source() {
      owner.assertReadable();
      source?.assertCurrent?.();

      return store;
    },

    get ready() {
      owner.assertReadable();
      source?.assertCurrent?.();

      return store.ready;
    },

    set(next) {
      owner.assertActive();
      source?.assertCurrent?.();

      store.set(next);
    },

    update(next) {
      owner.assertActive();
      source?.assertCurrent?.();

      store.update(next);
    },

    revalidate(options) {
      owner.assertActive();
      source?.assertCurrent?.();

      const refresh = watchRefresh.get(recover);

      if (!refresh) return store.revalidate(options);

      if (refresh.owner !== owner || refresh.graph !== graph || refresh.store !== store)
        throw new TypeError("An explicit Watch refresh lost its original caller");

      return refresh.run(options);
    },
    project,

    // Hesperia query views intentionally implement PromiseLike for direct `await query` syntax.
    // oxlint-disable-next-line unicorn/no-thenable
    then(onfulfilled, onrejected) {
      source?.assertCurrent?.();

      const waiting = waitForCommitted(
        owner,
        graph,
        store,
        recover,
        source?.assertCurrent,
        (accessor) => source?.onAwaitedAccessor?.(owner, accessor),
      );

      return waiting.then(onfulfilled, onrejected);
    },
  } as QueryView<T, P>;

  Object.freeze(view);

  return registerFrameworkAwaitable(
    view,
    owner,
    "query",
    (awaitingOwner) => {
      owner.assertReadable();
      source?.assertCurrent?.();

      return waitForCommitted(
        awaitingOwner,
        graph,
        store,
        recover,
        source?.assertCurrent,
        (accessor) => source?.onAwaitedAccessor?.(awaitingOwner, accessor),
      );
    },
    (awaitingOwner) => {
      owner.assertReadable();
      source?.assertCurrent?.();

      awaitingOwner.asyncBoundary?.consumeQuery(awaitingOwner, graph, store, "value");
    },
  );
}

function waitForCommitted<T, P = never>(
  owner: Owner,
  graph: Graph,
  store: QueryStore<T, P>,
  recover: RecoverQuery,
  assertAuthority: () => void = () => {},
  onAccessor?: (accessor: Accessor<T>) => void,
  result?: PreparedQueryResult<T>,
): Promise<Accessor<T>> {
  const prepared = prepareActualQueryWait<T, P>(owner, graph);

  prepared.bind(store, recover, assertAuthority, result);

  return prepared.wait(onAccessor);
}

/** Prepare the genuine awaited accessor without starting reads or subscriptions. @internal */
export function prepareActualQueryWait<T, P = never>(
  owner: Owner,
  graph: Graph,
  resumedAccessor = false,
): PreparedCommittedQueryWait<T, P> {
  let started = false;
  let settled = false;
  let resolved = false;
  let resetVersion = 0;
  let accessorVersion = 0;
  let stopStatus: (() => void) | undefined;
  let stopReset: (() => void) | undefined;
  let unregisterLifecycle: (() => void) | undefined;
  let hasCachedValue = false;
  let hasFreshCommittedValue = false;
  let cachedValue!: T;
  let port: PreparedQueryWaitReadPort<T> | undefined;
  let recover: RecoverQuery | undefined;
  let assertAuthority: () => void = () => {};
  let resolvePromise!: (value: Accessor<T>) => void;
  let rejectPromise!: (reason?: unknown) => void;
  let observer: ((accessor: Accessor<T>) => void) | undefined;
  const promise = new Promise<Accessor<T>>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });

  void promise.catch(() => undefined);

  const accessor: Accessor<T> = () => {
    assertAuthority();

    if (!started) void start();

    const currentPort = port;

    if (!started || !resolved || currentPort === undefined)
      throw new TypeError("An awaited query accessor is not committed yet");

    if (currentPort.admitValueRead() && !currentPort.projected) return currentPort.readValue() as T;

    const serverStatus =
      owner.context.target === "server" && !currentPort.projected
        ? currentPort.readStatus()
        : undefined;
    const currentVersion =
      serverStatus === "ready" ? graph.resetVersion.peek() : graph.resetVersion.get();

    if (currentVersion !== accessorVersion) {
      accessorVersion = currentVersion;
      hasCachedValue = false;
      hasFreshCommittedValue = false;
    }

    const currentStatus = serverStatus ?? currentPort.readStatus();
    const rawValue = currentPort.projected ? undefined : currentPort.readValue();

    if (currentVersion !== resetVersion && !hasFreshCommittedValue) {
      if (currentStatus === "failed") throw currentPort.readError();

      if (currentStatus === "ready") hasFreshCommittedValue = true;
      else {
        throw new RenderFault(
          "query-reset-unavailable",
          "The awaited query has no fresh committed value for its current graph reset",
        );
      }
    }

    const readValue = (): T => (currentPort.projected ? currentPort.readValue() : rawValue) as T;

    if (currentStatus === "failed" || currentStatus === "empty" || currentStatus === "fetching")
      return hasCachedValue ? cachedValue : readValue();

    const currentValue = readValue();

    if (
      resumedAccessor &&
      currentPort.projected &&
      currentPort.passive &&
      actualQueryResumeAwaitAliases.get(accessor)?.owner === owner &&
      actualQueryPreparations.get(accessor)?.acquiredSource?.store === currentPort.source
    )
      recordResumedQueryRead(owner);

    cachedValue = currentValue;
    hasCachedValue = true;
    return currentValue;
  };

  const finish = (complete: () => void): void => {
    if (settled) return;

    settled = true;
    unregisterLifecycle?.();
    unregisterLifecycle = undefined;
    stopStatus?.();
    stopReset?.();
    owner.signal.removeEventListener("abort", abort);
    complete();
  };

  const abort = (): void => {
    finish(() =>
      rejectPromise(owner.signal.reason ?? new RenderFault("cancelled", "Owner disposed")),
    );
  };

  const resolveWithAccessor = (): void => {
    resolved = true;
    observer?.(accessor);
    observer = undefined;
    finish(() => resolvePromise(accessor));
  };

  const start = (): Promise<Accessor<T>> => {
    if (started) return promise;

    started = true;
    const currentPort = port;
    const currentRecover = recover;

    if (currentPort === undefined || currentRecover === undefined) {
      settled = true;
      rejectPromise(new TypeError("The actual query source is not available yet"));

      return promise;
    }

    if (owner.state === "cleaning" || owner.state === "destroyed") {
      settled = true;
      rejectPromise(owner.signal.reason ?? new RenderFault("cancelled", "Owner disposed"));

      return promise;
    }

    try {
      assertAuthority();
      resetVersion = graph.resetVersion.get();
      accessorVersion = resetVersion;
      const initialStatus = currentPort.readStatus();
      const initialRawStatus = currentPort.readRawStatus();
      const initialPending = currentPort.readPending();
      const waitingForInitialRequest = initialStatus === "empty" || initialStatus === "fetching";

      const observeStatus = (current: StoreStatus): void => {
        if (settled) return;

        if (
          (current === "ready" ||
            (currentPort.projected && (current === "stale" || current === "revalidating"))) &&
          waitingForInitialRequest
        ) {
          cachedValue = currentPort.readValue() as T;
          hasCachedValue = true;
          resolveWithAccessor();
        } else if (current === "failed" && waitingForInitialRequest) {
          finish(() => rejectPromise(currentPort.readError()));
        }
      };

      const attachStatus = (): void => {
        if (settled || stopStatus) return;

        const subscription = currentPort.subscribeStatus(observeStatus);

        if (settled) subscription();
        else stopStatus = subscription;

        observeStatus(currentPort.readStatus());
      };

      const detachStatus = (): void => {
        const stop = stopStatus;

        stopStatus = undefined;
        stop?.();
      };

      const onResetVersion = (current: number): void => {
        if (current === resetVersion) return;

        finish(() =>
          rejectPromise(
            new RenderFault(
              "query-reset-expired",
              "The awaited query was superseded by a graph reset",
            ),
          ),
        );
      };

      owner.signal.addEventListener("abort", abort, { once: true });

      const resetSubscription = subscribe(graph.resetVersion, onResetVersion);

      if (settled) resetSubscription();
      else stopReset = resetSubscription;

      attachStatus();

      const unregister = registerOwnerResourceLifecycle(owner, {
        suspended: detachStatus,
        resumed: attachStatus,
      });

      if (settled) unregister();
      else unregisterLifecycle = unregister;

      if (!settled && initialStatus === "failed") {
        const failure = currentPort.readError();
        const rawFailure = initialRawStatus === "failed";
        const freshFailure = rawFailure && currentPort.consumeFresh();

        finish(() =>
          rejectPromise(
            !rawFailure || freshFailure ? failure : { status: "failed", error: failure },
          ),
        );

        if (!freshFailure && initialRawStatus === "failed") {
          try {
            currentRecover();
          } catch (error) {
            reportFault(owner, error);
          }
        }
      } else if (
        !settled &&
        (initialStatus === "ready" || initialStatus === "stale" || initialStatus === "revalidating")
      ) {
        cachedValue = currentPort.readValue() as T;
        hasCachedValue = true;
        resolveWithAccessor();

        if (!initialPending && !currentPort.consumeFresh()) currentPort.refresh();
      } else if (
        !settled &&
        initialStatus === "fetching" &&
        !initialPending &&
        (initialRawStatus === "ready" ||
          initialRawStatus === "stale" ||
          initialRawStatus === "revalidating")
      ) {
        if (!currentPort.consumeFresh()) currentPort.refresh();
      } else if (!settled && initialStatus === "empty" && !initialPending) {
        if (owner.state === "suspended") return promise;

        try {
          void currentPort.revalidate().catch((error: unknown) => reportFault(owner, error));
        } catch (error) {
          finish(() => rejectPromise(error));
        }
      }
    } catch (error) {
      finish(() => rejectPromise(error));
    }

    return promise;
  };

  const bind = <SourceValue extends T, SourceProgress extends P>(
    sourceStore: QueryStore<SourceValue, SourceProgress>,
    sourceRecover: RecoverQuery,
    sourceAuthority: () => void,
    result?: PreparedQueryResult<T>,
    passiveSource = false,
  ): void => {
    if (port !== undefined) {
      if (port.source !== sourceStore)
        throw new TypeError("The awaited query accessor is already bound to another source");

      return;
    }

    const watch = watchRefresh.get(sourceRecover);
    const currentStore = () => watch?.current() ?? sourceStore;
    const status =
      result === undefined
        ? watch
          ? computed(() => currentStore().status.get())
          : sourceStore.status
        : computed<StoreStatus>(() => {
            const raw = currentStore().status.get();

            if (raw === "failed" || raw === "empty" || raw === "fetching") return raw;

            const projected = result.read();

            if (projected.kind === "failed") return "failed";
            if (projected.kind !== "value") return "fetching";

            return raw;
          });

    port = {
      source: sourceStore,
      projected: result !== undefined,
      passive: passiveSource,
      readValue: () => {
        if (!result) return sourceStore.value.get();

        const projected = result.read();

        if (projected.kind === "failed") throw projected.reason;

        if (projected.kind !== "value")
          throw new RenderFault("query-unavailable", "The current Query result is not validated");

        return projected.value;
      },
      readStatus: () => status.get(),
      readRawStatus: () => currentStore().status.get(),
      readPending: () => currentStore().pending.get(),
      readError: () => {
        if (!result || currentStore().status.get() === "failed") return currentStore().error.get();

        const projected = result.read();

        return projected.kind === "failed" ? projected.reason : currentStore().error.get();
      },
      subscribeStatus: (observer) => subscribe(status, observer),
      admitValueRead: () => admitQueryRead(owner, graph, sourceStore, "value"),
      consumeFresh: () => consumeFrameworkQueryFresh(owner, sourceStore.value),
      refresh: () => {
        // A fresh adopted result can be read without replacing the Store's activation policy.
        if (
          resumedAccessor &&
          passiveSource &&
          result !== undefined &&
          currentStore().status.get() === "ready"
        )
          return;

        startRefresh(owner, sourceStore);
      },
      revalidate: () => sourceStore.revalidate(),
    };
    recover = sourceRecover;
    assertAuthority = sourceAuthority;
  };

  const wait = (onAccessor?: (accessor: Accessor<T>) => void): Promise<Accessor<T>> => {
    if (onAccessor !== undefined) {
      if (resolved) onAccessor(accessor);
      else if (!settled) observer = onAccessor;
    }

    return start();
  };

  const prepareAdoption = (store: object, value: unknown): (() => void) | undefined => {
    if (
      started ||
      settled ||
      observer !== undefined ||
      !resumedAccessor ||
      !port?.passive ||
      port.projected ||
      port.source !== store
    )
      return;

    assertAuthority();
    owner.assertActive();

    if (port.readStatus() !== "ready" || port.readPending()) return;

    const current = port.readValue();

    if (!Object.is(current, value)) return;

    const version = graph.resetVersion.peek();

    return () => {
      resetVersion = version;
      accessorVersion = version;
      cachedValue = current as T;
      hasCachedValue = true;
      started = true;
      resolveWithAccessor();
    };
  };

  return Object.freeze({ accessor, bind, wait, prepareAdoption });
}

function startRefresh<T, P = never>(owner: Owner, store: QueryStore<T, P>): void {
  try {
    void store.revalidate().catch((error: unknown) => reportFault(owner, error));
  } catch (error) {
    reportFault(owner, error);
  }
}

export type { Accessor, QueryView } from "./types.ts";
