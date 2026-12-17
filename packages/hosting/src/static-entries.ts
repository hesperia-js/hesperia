import { randomUUID } from "node:crypto";
import type { Route } from "hesperia/routing";
import {
  readClosedClosureBindingsV1,
  type ClosedClosureBindingsV1,
  type CompiledProjectPolicy,
  type NativeModuleRuntimeV1,
  type ServerRenderSession,
  type ServerRenderSessionLifetime,
} from "hesperia/runtime";
import { captureStaticRouteSettings, type StaticRouteSettings } from "./static-route-settings.ts";

/** The exact route callback selected by the same-session importer. */
export type FilesystemStaticEntriesCallbackV1 = () => unknown;

/** Original importer namespace retained by the admitted pre-row entry. */
export interface FilesystemStaticEntriesImporterNamespaceV1 {
  /** The exact generated importer binding for the authored route member. */
  readonly entries: FilesystemStaticEntriesCallbackV1;
}

/** Original authored route configuration retained by the pre-row entry. */
export interface FilesystemStaticEntriesRouteConfigurationV1 {
  /** The exact own callback declared on the authored route configuration. */
  readonly entries?: FilesystemStaticEntriesCallbackV1;
  /** Authored page freshness mode, when supplied. */
  readonly freshness?: "revoke" | "retain";
  /** Authored page retention limit in milliseconds, when supplied. */
  readonly staleRetentionMs?: number;
  /** Authored regeneration overrides, when supplied. */
  readonly regeneration?: Route.RegenerationSettings;
}

/** Original route module namespace retained by the admitted pre-row entry. */
export interface FilesystemStaticEntriesRouteNamespaceV1 {
  /** The original module default object, preserving its own callback reference. */
  readonly default: FilesystemStaticEntriesRouteConfigurationV1;
}

/** Inputs supplied by the authenticated bridge constructor callback. */
export interface FilesystemStaticEntriesEntryInputV1 {
  /** Build identity shared with the actual Native bridge and admitted closure. */
  readonly buildIdentity: string;
  /** Exact Runtime view issued by the loaded Native bridge. */
  readonly nativeRuntime: NativeModuleRuntimeV1;
  /** Exact module custody issued by the loaded Native bridge. */
  readonly moduleCustody: object;
  /** Closure pair already admitted by the Native bridge before construction. */
  readonly closureBindings: ClosedClosureBindingsV1;
  /** Actual compiled project policy used to construct the Host session. */
  readonly projectPolicy: CompiledProjectPolicy;
  /** Finite boundary limit used to construct the Host session. */
  readonly maxBoundaryCount: number;
  /** Original generated importer namespace whose entries export is authenticated. */
  readonly routeImporterNamespace: FilesystemStaticEntriesImporterNamespaceV1;
  /** Original authored route module namespace whose default owns entries. */
  readonly routeNamespace: FilesystemStaticEntriesRouteNamespaceV1;
}

/** Entry consumed by Native as the actual static-build association. */
export interface FilesystemStaticEntriesEntryV1 {
  /** Build identity shared with its Native parent. */
  readonly buildIdentity: string;
}

/** Exact five-field companion required by the Native entry association. */
export interface FilesystemStaticEntriesEntryOwnerV1 {
  /** Companion contract version. */
  readonly version: 1;
  /** The exact entry created by this Hosting record. */
  readonly entry: FilesystemStaticEntriesEntryV1;
  /** Build identity shared with the entry and bridge. */
  readonly buildIdentity: string;
  /** Fence new producer starts and begin the entry drain. */
  beginClose(): void;
  /** Join every producer operation admitted by this entry. */
  drain(): Promise<void>;
}

/** Original callback and namespace references retained for the source/session join. */
export interface FilesystemStaticEntriesCallbackSourceV1 {
  /** Original generated importer namespace. */
  readonly routeImporterNamespace: FilesystemStaticEntriesImporterNamespaceV1;
  /** Original authored route module namespace. */
  readonly routeNamespace: FilesystemStaticEntriesRouteNamespaceV1;
  /** Original route module default object. */
  readonly routeConfiguration: FilesystemStaticEntriesRouteConfigurationV1;
  /** Exact function pointer shared by the importer and route configuration. */
  readonly entriesCallback: FilesystemStaticEntriesCallbackV1;
  /** Validated own page settings captured from that original route configuration. */
  readonly routeSettings: StaticRouteSettings;
}

/** Fulfillment or rejection retained without replacing its original Promise. */
export type FilesystemStaticEntriesPromiseOutcomeV1 =
  | { readonly kind: "fulfilled" }
  | { readonly kind: "rejected"; readonly reason: unknown };

/** Callback and synchronous Host-disposal outcomes observed by the operation. */
export interface FilesystemStaticEntriesSettlementV1 {
  /** Outcome of the exact Promise returned by entries(). */
  readonly callback: FilesystemStaticEntriesPromiseOutcomeV1;
  /** Outcome of the synchronous lifetime disposal call after callback settlement. */
  readonly disposal: FilesystemStaticEntriesPromiseOutcomeV1;
}

/** Exact three original Promise channels consumed by Native. */
export interface FilesystemStaticEntriesOperationV1 {
  /** Exact Promise returned by the retained entries callback. */
  readonly result: Promise<unknown>;
  /** Callback outcome and synchronous disposal outcome; never waits for retirement. */
  readonly settled: Promise<FilesystemStaticEntriesSettlementV1>;
  /** Joins the exact cached Host lifetime retirement and disposal failures. */
  readonly retired: Promise<void>;
}

interface FilesystemStaticEntriesEntryRecord {
  readonly entry: FilesystemStaticEntriesEntryV1;
  readonly owner: FilesystemStaticEntriesEntryOwnerV1;
  readonly input: FilesystemStaticEntriesEntryInputV1;
  readonly callbackSource: FilesystemStaticEntriesCallbackSourceV1;
  readonly activeOperations: Set<Promise<void>>;
  readonly drainPromise: Promise<void>;
  readonly resolveDrain: () => void;
  closed: boolean;
  drainSettled: boolean;
  operationStarted: boolean;
}

type StaticEntriesWorkOutcome = FilesystemStaticEntriesPromiseOutcomeV1;

const staticEntriesRecords = new WeakMap<
  FilesystemStaticEntriesEntryV1,
  FilesystemStaticEntriesEntryRecord
>();

function ownEnumerableDataValue(value: object, field: string, label: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, field);

  if (!descriptor || !("value" in descriptor) || !descriptor.enumerable)
    throw new TypeError(label + " must be an own enumerable data property");

  return descriptor.value;
}

function fulfilledStaticEntriesOutcome(): StaticEntriesWorkOutcome {
  const outcome: StaticEntriesWorkOutcome = { kind: "fulfilled" };

  return Object.freeze(outcome);
}

function rejectedStaticEntriesOutcome(reason: unknown): StaticEntriesWorkOutcome {
  const outcome: StaticEntriesWorkOutcome = { kind: "rejected", reason };

  return Object.freeze(outcome);
}

const StaticEntriesPromise = Promise;
const staticEntriesPromiseThen = StaticEntriesPromise.prototype.then;

function observeStaticEntriesWork(promise: Promise<unknown>): Promise<StaticEntriesWorkOutcome> {
  return new StaticEntriesPromise<StaticEntriesWorkOutcome>((resolve) => {
    void staticEntriesPromiseThen.call(
      promise,
      (): void => resolve(fulfilledStaticEntriesOutcome()),
      (reason: unknown): void => resolve(rejectedStaticEntriesOutcome(reason)),
    );
  });
}

function suppressStaticEntriesRejection(promise: Promise<unknown>): void {
  void staticEntriesPromiseThen.call(
    promise,
    (): void => undefined,
    (): void => undefined,
  );
}

function addStaticEntriesFailure(failures: unknown[], reason: unknown): void {
  if (!failures.some((failure) => Object.is(failure, reason))) failures.push(reason);
}

function throwStaticEntriesRetirementFailures(failures: readonly unknown[]): void {
  if (failures.length === 1) throw failures[0];

  if (failures.length > 1)
    throw new AggregateError(failures, "Static entries Host retirement failed");
}

function finishStaticEntriesDrain(record: FilesystemStaticEntriesEntryRecord): void {
  if (record.drainSettled || !record.closed || record.activeOperations.size > 0) return;

  record.drainSettled = true;
  record.resolveDrain();
}

function staticEntriesRecordFor(
  entry: FilesystemStaticEntriesEntryV1,
): FilesystemStaticEntriesEntryRecord {
  const record = staticEntriesRecords.get(entry);

  if (!record || record.entry !== entry)
    throw new TypeError("A static entries operation requires its exact generated entry");

  return record;
}

/**
 * Construct one pre-row entries entry inside the admitted Native bridge constructor callback.
 *
 * The Native bridge owns capability consumption, completion, and failed-construction reporting.
 * This function validates the bridge-provided runtime, custody, closure pair, and original
 * namespace references, then records the entry and its exact five-field companion.
 *
 * @param input - Actual captured identity, Native ownership, policy, and original namespaces.
 * @returns The entry paired with its private owner and callback-source record.
 * @throws TypeError when identities, admitted closure evidence, or namespace bindings disagree.
 */
export function createFilesystemStaticEntriesEntry(
  input: FilesystemStaticEntriesEntryInputV1,
): FilesystemStaticEntriesEntryV1 {
  if (
    typeof input.buildIdentity !== "string" ||
    input.buildIdentity.length === 0 ||
    input.nativeRuntime.buildIdentity !== input.buildIdentity ||
    input.moduleCustody === null ||
    typeof input.moduleCustody !== "object" ||
    !Object.isFrozen(input.moduleCustody) ||
    !Object.isFrozen(input.nativeRuntime) ||
    input.projectPolicy === null ||
    typeof input.projectPolicy !== "object" ||
    !Object.isFrozen(input.projectPolicy) ||
    !Number.isSafeInteger(input.maxBoundaryCount) ||
    input.maxBoundaryCount <= 0
  )
    throw new TypeError("The static entries entry requires its actual bridge and Host inputs");

  const runtimeIdentity = Object.getOwnPropertyDescriptor(input.nativeRuntime, "buildIdentity");

  if (
    !runtimeIdentity ||
    !("value" in runtimeIdentity) ||
    runtimeIdentity.value !== input.buildIdentity
  )
    throw new TypeError("The static entries Runtime has a different build identity");

  const closureBindings = readClosedClosureBindingsV1(input.closureBindings);

  if (!closureBindings || closureBindings.buildIdentity !== input.buildIdentity)
    throw new TypeError("The static entries entry requires its admitted closure pair");

  for (const name of [
    "beginStaticBuildExecution",
    "acquireExecutionServerRenderSessionLifetime",
    "runServerExecution",
  ] as const)
    if (typeof input.nativeRuntime[name] !== "function")
      throw new TypeError("The native Runtime omits " + name + " for static entries");

  const routeImporterNamespace = input.routeImporterNamespace;
  const routeNamespace = input.routeNamespace;
  const importedEntriesValue = ownEnumerableDataValue(
    routeImporterNamespace,
    "entries",
    "The route importer namespace",
  );
  const routeConfigurationValue = ownEnumerableDataValue(
    routeNamespace,
    "default",
    "The authored route namespace",
  );
  const routeConfiguration = routeNamespace.default;

  if (
    routeConfigurationValue !== routeConfiguration ||
    routeConfiguration === null ||
    typeof routeConfiguration !== "object" ||
    Array.isArray(routeConfiguration)
  )
    throw new TypeError("The authored route namespace has no original default configuration");

  const routeEntriesValue = ownEnumerableDataValue(
    routeConfiguration,
    "entries",
    "The authored route configuration",
  );
  const entriesCallback = routeImporterNamespace.entries;
  const routeCallback = routeConfiguration.entries;

  if (
    typeof entriesCallback !== "function" ||
    typeof routeCallback !== "function" ||
    importedEntriesValue !== entriesCallback ||
    routeEntriesValue !== routeCallback ||
    routeCallback !== entriesCallback
  )
    throw new TypeError("The route importer does not retain the authored own entries callback");

  const callbackSource: FilesystemStaticEntriesCallbackSourceV1 = Object.freeze({
    routeImporterNamespace,
    routeNamespace,
    routeConfiguration,
    entriesCallback,
    routeSettings: captureStaticRouteSettings(routeConfiguration),
  });
  const entry: FilesystemStaticEntriesEntryV1 = { buildIdentity: input.buildIdentity };

  Object.freeze(entry);

  let resolveDrain: () => void = () => undefined;
  const drainPromise = new StaticEntriesPromise<void>((resolve) => {
    resolveDrain = resolve;
  });
  let record: FilesystemStaticEntriesEntryRecord | undefined;
  const beginClose = (): void => {
    const current = record;

    if (!current || current.closed) return;

    current.closed = true;
    finishStaticEntriesDrain(current);
  };
  const owner: FilesystemStaticEntriesEntryOwnerV1 = {
    version: 1,
    entry,
    buildIdentity: input.buildIdentity,
    beginClose,
    drain: () => drainPromise,
  };

  Object.freeze(owner);

  const createdRecord: FilesystemStaticEntriesEntryRecord = {
    entry,
    owner,
    input: Object.freeze({ ...input }),
    callbackSource,
    activeOperations: new Set(),
    drainPromise,
    resolveDrain,
    closed: false,
    drainSettled: false,
    operationStarted: false,
  };

  record = createdRecord;
  staticEntriesRecords.set(entry, createdRecord);

  return entry;
}

/**
 * Return the exact Native companion recorded with a generated static entries entry.
 *
 * @param entry - Entry returned by createFilesystemStaticEntriesEntry.
 * @returns Its frozen five-field Native companion.
 * @throws TypeError when the entry has no record created by this module.
 */
export function filesystemStaticEntriesEntryOwner(
  entry: FilesystemStaticEntriesEntryV1,
): FilesystemStaticEntriesEntryOwnerV1 {
  return staticEntriesRecordFor(entry).owner;
}

/**
 * Return original namespace and callback references for the same-session source join.
 *
 * These live values are evidence inputs for the coordinator prepared-emission check. They do not
 * make a label, DTO, or matching build identity authoritative for Compiler state.
 *
 * @param entry - Entry returned by createFilesystemStaticEntriesEntry.
 * @returns The frozen reference view recorded with the actual entry.
 * @throws TypeError when the entry has no record created by this module.
 */
export function filesystemStaticEntriesCallbackSource(
  entry: FilesystemStaticEntriesEntryV1,
): FilesystemStaticEntriesCallbackSourceV1 {
  return staticEntriesRecordFor(entry).callbackSource;
}

/**
 * Create the original Promise channels for one authenticated entries callback and actual Host session.
 *
 * The production start function supplies the real session created from the acquired lifetime and
 * invokes this function inside the corresponding Native runServerExecution producer. Synchronous
 * callback throws escape unchanged so Native can use its failed-start retirement path.
 *
 * @param entry - The associated entry whose original callback was authenticated before invocation.
 * @param expectedEntriesCallback - Exact callback pointer already joined to the prepared emission.
 * @param session - Actual Host session created for this execution.
 * @param lifetime - Actual lifetime acquired for this Native execution.
 * @returns The original callback Promise and independently owned settlement and retirement Promises.
 * @throws TypeError when the entry is closed, reused, or supplied a different callback.
 * @throws The original value when entries() throws synchronously.
 */
export function createFilesystemStaticEntriesOperation(
  entry: FilesystemStaticEntriesEntryV1,
  expectedEntriesCallback: FilesystemStaticEntriesCallbackV1,
  session: ServerRenderSession,
  lifetime: ServerRenderSessionLifetime,
): FilesystemStaticEntriesOperationV1 {
  const record = staticEntriesRecordFor(entry);

  if (record.closed || record.operationStarted)
    throw new TypeError(
      "The generated static entries entry is closed or its operation already started",
    );

  if (expectedEntriesCallback !== record.callbackSource.entriesCallback)
    throw new TypeError(
      "The expected entries callback differs from the retained original callback",
    );

  record.operationStarted = true;
  session.owner.assertActive();

  const result = expectedEntriesCallback();

  if (!(result instanceof StaticEntriesPromise))
    throw new TypeError("A static entries callback must return its original Promise");

  const callbackOutcome = observeStaticEntriesWork(result);
  const settled = new StaticEntriesPromise<FilesystemStaticEntriesSettlementV1>(
    (resolve, reject) => {
      void staticEntriesPromiseThen.call(
        callbackOutcome,
        (callback: StaticEntriesWorkOutcome) => {
          let disposal: StaticEntriesWorkOutcome;

          try {
            lifetime.dispose(callback.kind === "rejected" ? callback.reason : undefined);
            disposal = fulfilledStaticEntriesOutcome();
          } catch (reason) {
            disposal = rejectedStaticEntriesOutcome(reason);
          }

          const settlement: FilesystemStaticEntriesSettlementV1 = { callback, disposal };

          resolve(Object.freeze(settlement));
        },
        reject,
      );
    },
  );
  const retired = new StaticEntriesPromise<void>((resolve, reject) => {
    const beginRetirement = (
      settlement: FilesystemStaticEntriesSettlementV1 | undefined,
      settlementFailure?: { readonly reason: unknown },
    ): void => {
      const completeRetirement = (retirement: StaticEntriesWorkOutcome): void => {
        const failures: unknown[] = [];

        if (settlementFailure) addStaticEntriesFailure(failures, settlementFailure.reason);

        if (settlement?.disposal.kind === "rejected")
          addStaticEntriesFailure(failures, settlement.disposal.reason);

        if (retirement.kind === "rejected") addStaticEntriesFailure(failures, retirement.reason);

        try {
          throwStaticEntriesRetirementFailures(failures);
          resolve();
        } catch (reason) {
          reject(reason);
        }
      };
      const retirementReason = settlementFailure
        ? settlementFailure.reason
        : settlement?.callback.kind === "rejected"
          ? settlement.callback.reason
          : settlement?.disposal.kind === "rejected"
            ? settlement.disposal.reason
            : undefined;
      let retirementPromise: Promise<void>;

      try {
        retirementPromise = lifetime.retire(retirementReason);
      } catch (reason) {
        completeRetirement(rejectedStaticEntriesOutcome(reason));
        return;
      }

      const retirementOutcome = observeStaticEntriesWork(retirementPromise);

      void staticEntriesPromiseThen.call(
        retirementOutcome,
        completeRetirement,
        (reason: unknown): void => completeRetirement(rejectedStaticEntriesOutcome(reason)),
      );
    };

    void staticEntriesPromiseThen.call(
      settled,
      (settlement: FilesystemStaticEntriesSettlementV1): void => beginRetirement(settlement),
      (reason: unknown): void => beginRetirement(undefined, { reason }),
    );
  });

  suppressStaticEntriesRejection(retired);

  const operation: FilesystemStaticEntriesOperationV1 = { result, settled, retired };

  Object.freeze(operation);

  record.activeOperations.add(operation.retired);

  void staticEntriesPromiseThen.call(
    operation.retired,
    (): void => {
      record.activeOperations.delete(operation.retired);
      finishStaticEntriesDrain(record);
    },
    (): void => {
      record.activeOperations.delete(operation.retired);
      finishStaticEntriesDrain(record);
    },
  );

  return operation;
}

/**
 * Start the one requestless entries producer associated with this actual Native entry.
 *
 * The expected callback is checked against the retained original reference before Native admission.
 * The producer creates its real Host session from the issued policy context and runs the fixed
 * operation inside the same captured Native scope.
 *
 * @param entry - The entry associated by the authenticated Native bridge.
 * @param expectedEntriesCallback - Exact pointer joined to the current prepared emission.
 * @returns The exact three-Promise operation observed by Native.
 * @throws TypeError for a foreign, closed, reused, or callback-mismatched entry.
 * @throws The original value when Native startup or entries() throws synchronously.
 */
export function startFilesystemStaticEntries(
  entry: FilesystemStaticEntriesEntryV1,
  expectedEntriesCallback: FilesystemStaticEntriesCallbackV1,
): FilesystemStaticEntriesOperationV1 {
  const record = staticEntriesRecordFor(entry);

  if (record.closed || record.operationStarted)
    throw new TypeError(
      "The generated static entries entry is closed or its operation already started",
    );

  if (expectedEntriesCallback !== record.callbackSource.entriesCallback)
    throw new TypeError(
      "The expected entries callback differs from the retained original callback",
    );

  const runtime = record.input.nativeRuntime;
  let execution: ReturnType<NativeModuleRuntimeV1["beginStaticBuildExecution"]>;

  try {
    execution = runtime.beginStaticBuildExecution(entry);
  } catch (reason) {
    record.operationStarted = true;

    throw reason;
  }

  let lifetime: ServerRenderSessionLifetime;

  try {
    lifetime = runtime.acquireExecutionServerRenderSessionLifetime(execution);
  } catch (reason) {
    record.operationStarted = true;

    try {
      runtime.closeExecutionAdmission(execution);
      runtime.beginExecutionClose(execution);
      suppressStaticEntriesRejection(runtime.finishExecutionAdmission(execution));
    } catch (cleanupFailure) {
      throw new AggregateError(
        [reason, cleanupFailure],
        "Static entries Host lifetime acquisition and cleanup failed",
      );
    }

    throw reason;
  }

  let operation: FilesystemStaticEntriesOperationV1;

  try {
    operation = runtime.runServerExecution(execution, (executionContext) => {
      const session = lifetime.create(randomUUID(), {
        executionContext: executionContext.policyContext,
        projectPolicy: record.input.projectPolicy,
        maxBoundaryCount: record.input.maxBoundaryCount,
      });

      return createFilesystemStaticEntriesOperation(
        entry,
        expectedEntriesCallback,
        session,
        lifetime,
      );
    });
  } catch (reason) {
    record.operationStarted = true;

    throw reason;
  }

  return operation;
}
