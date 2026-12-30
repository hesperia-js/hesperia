import {
  Fault,
  acknowledgePositionedFold,
  capturePositionedStore,
  positionedFoldReceipt,
  project,
  Signal,
  signal,
  subscribe,
  type Projection,
  type Readable,
} from "aeolia";
import { observePositionedStoreCaptureState } from "aeolia/contract";
import type {
  AccumulatePolicy,
  PositionedStoreRestoreSeed,
  PositionedStoreRestoration,
  PositionedTransferClaim,
  ReducePolicy,
  StreamStore,
  StreamStatus,
} from "aeolia";
import { RenderFault, type Owner, reportFault, type RuntimeServices } from "../runtime/owner.ts";
import { isNonNullObject } from "../utils.ts";
import type { Accessor, Feed, FeedPolicy, FeedProjection } from "./types.ts";

type FeedSource<T> = StreamStore<T> | (() => StreamStore<T>);

interface FeedLifecycle {
  suspend(): void;

  resume(): void;

  release(): void;
}

const lifecycles = new WeakMap<Owner<RuntimeServices>, Set<FeedLifecycle>>();

/** @internal Pause owner-bound stream listeners while an owner is cached. */
export function suspendFeeds(owner: Owner<RuntimeServices>): void {
  for (const lifecycle of lifecycles.get(owner) ?? []) lifecycle.suspend();
}

/** @internal Reattach owner-bound stream listeners when a cached owner returns. */
export function resumeFeeds(owner: Owner<RuntimeServices>): void {
  for (const lifecycle of lifecycles.get(owner) ?? []) lifecycle.resume();
}

/** Create a dormant, owner-bound view over a shared Aeolia stream session. */
export function createFeed<T>(
  owner: Owner,
  source: FeedSource<T>,
  policy?: undefined,
  resetVersion?: Readable<number>,
): Feed<T>;

/** Create a dormant, owner-bound view with an Aeolia-backed projection policy. */
export function createFeed<T, V>(
  owner: Owner,
  source: FeedSource<T>,
  policy: FeedPolicy<T, V>,
  resetVersion?: Readable<number>,
): FeedProjection<T, V>;

export function createFeed<T, V = T>(
  owner: Owner,
  sourceOrFactory: FeedSource<T>,
  policy?: FeedPolicy<T, V>,
  resetVersion?: Readable<number>,
): Feed<T> | FeedProjection<T, V> {
  return createFeedController(owner, sourceOrFactory, policy, resetVersion).view;
}

/** Close control for a genuine owner's existing feed lifecycle. @internal */
export interface FeedController<View> {
  /** The existing public feed shape, without an additional public source capability. */
  readonly view: View;
  /** Existing writable State objects used by this controller's public accessors. */
  readonly mirrors: FeedControllerMirrors;
  /** Release this view's projection/listener ownership once. */
  close(): void;
}

/** Actual writable State mirrors retained by one Feed controller. @internal */
export interface FeedControllerMirrors {
  readonly sourceCell: object;
  readonly projectedValue: object | undefined;
  readonly failure: object;
  readonly projectionFailure: object | undefined;
}

/** @internal Values recorded only when Data reads a projection policy field. */
export type FeedProjectionPolicyReadPhase = "creation" | "connection" | "emission" | "reset";
/** @internal Data-owned policy fields observed during a real Feed projection. */
export type FeedProjectionPolicyReadField = "kind" | "initial" | "step" | "max" | "onOverflow";

/** @internal Bounded receipt of the values Data actually read. */
export interface FeedProjectionPolicyReadSummary {
  readonly phase: FeedProjectionPolicyReadPhase;
  readonly field: FeedProjectionPolicyReadField;
  readonly first: unknown;
  readonly last: unknown;
  readonly count: number;
  readonly changed: boolean;
}

/** @internal Snapshot of a projection policy read summary. */
export interface FeedProjectionPolicyReadSnapshot {
  readonly reads: readonly FeedProjectionPolicyReadSummary[];
  readonly changedFields: readonly FeedProjectionPolicyReadField[];
}

/** @internal One issuer-owned actual Feed.project invocation. */
export interface FeedProjectionCallSnapshot {
  readonly receipt: object;
  readonly owner: Owner;
  readonly use: object;
  readonly baseView: object;
  readonly projectMember: Function;
  readonly receiver: unknown;
  readonly args: readonly unknown[];
  readonly policy: unknown;
  readonly view: object;
  readonly controller: object;
  readonly groupIdentity: object;
  readonly policyReads: FeedProjectionPolicyReadSnapshot;
  readonly backingProjection: object | undefined;
}

/** @internal Live witness for one actual projected controller; release clears retained call data. */
export interface FeedProjectionCallWitness {
  snapshot(): FeedProjectionCallSnapshot | undefined;
  release(): void;
}

/** @internal Call input retained only by the actual projection controller lifecycle. */
export interface FeedProjectionCallInput {
  readonly receipt: object;
  readonly use: object | undefined;
  readonly projectMember: Function | undefined;
  readonly receiver: unknown;
  readonly args: readonly unknown[];
  readonly policy: unknown;
  observePolicyRead(
    phase: FeedProjectionPolicyReadPhase,
    field: FeedProjectionPolicyReadField,
    value: unknown,
  ): void;
  policyReadSnapshot(): FeedProjectionPolicyReadSnapshot;
  release(): void;
}

/** One actual projected controller retained in call order. @internal */
export interface FeedControllerGroupProjection {
  readonly checkedUse: object | undefined;
  readonly view: object;
  readonly controller: object;
  readonly mirrors: FeedControllerMirrors;
  readonly backingProjection: object | undefined;
  readonly policy: object;
  readonly projectCall: FeedProjectionCallWitness | undefined;
}

/** Snapshot of one genuine Feed controller group. @internal */
export interface FeedControllerGroupSnapshot {
  readonly identity: object;
  readonly stageState: "pending" | "staged" | "committed" | "discarded";
  readonly stageIdentity: object;
  readonly baseView: object;
  readonly baseController: object;
  readonly projectMember: Function | undefined;
  readonly mirrors: FeedControllerMirrors;
  readonly backingSource: object | undefined;
  readonly projections: readonly FeedControllerGroupProjection[];
  readonly controllers: readonly object[];
  readonly policies: readonly object[];
  readonly version: number;
  recheckIdentity(): void;
  recheck(): void;
}

/** Whole actual public Native claim attached to this group. @internal */
export interface FeedControllerGroupAttachment {
  readonly claim: PositionedTransferClaim<unknown, readonly unknown[]>;
  readonly restoration: PositionedStoreRestoration<any, readonly any[]>;
  readonly checkpoint: PositionedStoreRestoreSeed<any, any, readonly unknown[]>;
  readonly projectionOrdinals: readonly number[];
  readonly projectionControllers: readonly object[];
}

/** @internal Private Native attachment port on one actual Data Feed group. */
export interface FeedControllerGroup {
  readonly identity: object;
  readonly attachment: FeedControllerGroupAttachment | undefined;
  snapshot(): FeedControllerGroupSnapshot;
  attachNativeRestoration(
    claim: FeedControllerGroupAttachment["claim"],
    checkpoint: PositionedStoreRestoreSeed<any, any, readonly unknown[]>,
    projectionOrdinals?: readonly number[],
    projectionControllers?: readonly object[],
  ): void;
  activateAttached(): StreamStore<any> | undefined;
  reportActivationFailure(): void;
  readonly stageState: FeedControllerGroupSnapshot["stageState"];
  readonly stagedSource: StreamStore<any> | undefined;
  stageSource(source: StreamStore<any>): void;
  commitStage(): void;
  discardStage(): void;
  setStageCurrentness(check: () => boolean): void;
  setStageCommitValidation(validate: () => void): void;
}

export interface FeedControllerGroupHooks {
  readonly currentUse: () => object | undefined;
  readonly onProjection: (entry: FeedControllerGroupProjection) => void;
}

interface FeedControllerInternal<View> extends FeedController<View> {
  readonly backingSource: StreamStore<any> | undefined;
  readonly backingProjection: object | undefined;
  readonly stageError: { readonly error: unknown } | undefined;
  stageSource(source: StreamStore<any>, stageToken: object): void;
  commitStage(source: StreamStore<any>): void;
  discardStage(): void;
  validateNativeRestoration(
    restoration: PositionedStoreRestoration<any, readonly any[]>,
    projection: object | undefined,
  ): void;
  attachNativeRestoration(
    restoration: PositionedStoreRestoration<any, readonly any[]>,
    projection: object | undefined,
    seed: unknown,
  ): void;
  activateNativeSource(source: StreamStore<any>): void;
  failActivation(error: unknown): void;
}

export interface FeedControllerGroupInternal extends FeedControllerGroup {
  readonly owner: Owner;
  readonly stageOpening: boolean;
  beginStage(): void;
  finishStageOpening(): void;
  beginMetadataRead(token: object, candidate: StreamStore<any>): () => void;
  isMetadataRead(token: object | undefined, candidate: StreamStore<any>): boolean;
  readonly activeSource: StreamStore<any> | undefined;
  currentUse(): object | undefined;
  register(
    controller: FeedControllerInternal<any>,
    policy: FeedPolicy<any, any> | undefined,
    projectMember?: Function,
    projectCall?: FeedProjectionCallInput,
  ): void;
  controllerClosed(controller: FeedControllerInternal<any>): Promise<void> | void;
  failActivation(error: unknown): void;
}

interface FeedNativeRestorationGroup {
  readonly claim: FeedControllerGroupAttachment["claim"];
  readonly restoration: PositionedStoreRestoration<any, readonly any[]>;
  readonly checkpoint: PositionedStoreRestoreSeed<any, any, readonly unknown[]>;
  readonly groups: Set<FeedControllerGroupInternal>;
  activeSource?: StreamStore<any>;
  stopReceipts?: () => void;
  activationFailure?: { readonly error: unknown };
  discarded: boolean;
}

// Shared by exact Native restoration identity, never by stream key or copied metadata.
const feedNativeRestorationGroups = new WeakMap<object, FeedNativeRestorationGroup>();

function collectFeedFailure(failures: unknown[], operation: () => void): void {
  try {
    operation();
  } catch (error) {
    failures.push(error);
  }
}

function throwFeedFailures(failures: unknown[]): void {
  if (failures.length === 1) throw failures[0];

  if (failures.length > 1)
    throw new AggregateError(failures, "Positioned Feed notification or cleanup failed");
}

function discardSharedFeed(shared: FeedNativeRestorationGroup, failures: unknown[]): void {
  if (shared.discarded) return;

  shared.discarded = true;
  const stop = shared.stopReceipts;

  delete shared.stopReceipts;

  if (stop) collectFeedFailure(failures, stop);

  collectFeedFailure(failures, () => shared.restoration.discard());
}

function failSharedFeed(shared: FeedNativeRestorationGroup, error: unknown): void {
  shared.activationFailure = { error };
  const participants = [...shared.groups];
  const failures: unknown[] = [];

  for (const group of participants) collectFeedFailure(failures, () => group.failActivation(error));

  discardSharedFeed(shared, failures);
  const notified = new Set<Owner>();

  for (const group of participants) {
    if (notified.has(group.owner)) continue;

    notified.add(group.owner);
    collectFeedFailure(failures, () => group.reportActivationFailure());
  }

  throwFeedFailures(failures);
}

function finishFeedRelease(
  failures: unknown[],
  retirement: Promise<void> | void,
): Promise<void> | void {
  if (!failures.length) return retirement;

  if (retirement === undefined) return throwFeedFailures(failures);

  return retirement
    .catch((error) => {
      failures.push(error);
    })
    .then(() => throwFeedFailures(failures));
}

function observeSharedFeed(shared: FeedNativeRestorationGroup, source: StreamStore<any>): void {
  const projections = shared.restoration.projections;
  const representative = projections[0];

  if (representative === undefined) return;

  const changes = observePositionedStoreCaptureState(capturePositionedStore(source, projections));
  const stop = subscribe(changes, (notice) => {
    if (
      shared.discarded ||
      shared.activeSource !== source ||
      shared.activationFailure !== undefined ||
      notice.kind !== "changed"
    )
      return;

    try {
      const receipt = positionedFoldReceipt(representative);

      if (receipt !== undefined) acknowledgePositionedFold(representative, receipt);
    } catch (error) {
      failSharedFeed(shared, error);
    }
  });

  if (shared.discarded || shared.activationFailure !== undefined) stop();
  else shared.stopReceipts = stop;
}

interface FeedControllerGroupProjectionEntry extends FeedControllerGroupProjection {
  readonly internal: FeedControllerInternal<unknown>;
}

function createFeedProjectionCallInput(
  use: object,
  projectMember: Function,
  receiver: unknown,
  args: readonly unknown[],
  policy: unknown,
): FeedProjectionCallInput {
  const receipt = Object.freeze(Object.create(null)) as object;
  let active = true;
  let retainedUse: object | undefined = use;
  let retainedMember: Function | undefined = projectMember;
  let retainedReceiver: unknown = receiver;
  let retainedArgs: readonly unknown[] = args;
  let retainedPolicy: unknown = policy;
  const summaries = new Map<
    FeedProjectionPolicyReadPhase,
    Map<
      FeedProjectionPolicyReadField,
      { first: unknown; last: unknown; count: number; changed: boolean }
    >
  >();
  const firstByField = new Map<FeedProjectionPolicyReadField, unknown>();
  const changedFields = new Set<FeedProjectionPolicyReadField>();

  const policyReadSnapshot = (): FeedProjectionPolicyReadSnapshot => {
    if (!active)
      return Object.freeze({ reads: Object.freeze([]), changedFields: Object.freeze([]) });

    const phases: readonly FeedProjectionPolicyReadPhase[] = [
      "creation",
      "connection",
      "emission",
      "reset",
    ];
    const fields: readonly FeedProjectionPolicyReadField[] = [
      "kind",
      "initial",
      "step",
      "max",
      "onOverflow",
    ];
    const reads: FeedProjectionPolicyReadSummary[] = [];

    for (const phase of phases) {
      const phaseReads = summaries.get(phase);

      if (!phaseReads) continue;

      for (const field of fields) {
        const value = phaseReads.get(field);

        if (!value) continue;
        reads.push(
          Object.freeze({
            phase,
            field,
            first: value.first,
            last: value.last,
            count: value.count,
            changed: value.changed || changedFields.has(field),
          }),
        );
      }
    }

    return Object.freeze({
      reads: Object.freeze(reads),
      changedFields: Object.freeze(fields.filter((field) => changedFields.has(field))),
    });
  };

  return Object.freeze({
    receipt,
    get use() {
      return retainedUse;
    },
    get projectMember() {
      return retainedMember;
    },
    get receiver() {
      return retainedReceiver;
    },
    get args() {
      return retainedArgs;
    },
    get policy() {
      return retainedPolicy;
    },
    observePolicyRead(phase, field, value) {
      if (!active) return;
      let phaseReads = summaries.get(phase);

      if (!phaseReads) {
        phaseReads = new Map();
        summaries.set(phase, phaseReads);
      }

      const previous = phaseReads.get(field);

      if (previous) {
        previous.last = value;
        previous.count = Math.min(Number.MAX_SAFE_INTEGER, previous.count + 1);
        previous.changed ||= !Object.is(previous.first, value);
      } else phaseReads.set(field, { first: value, last: value, count: 1, changed: false });

      if (firstByField.has(field)) {
        if (!Object.is(firstByField.get(field), value)) changedFields.add(field);
      } else firstByField.set(field, value);
    },
    policyReadSnapshot,
    release() {
      if (!active) return;
      active = false;
      retainedUse = undefined;
      retainedMember = undefined;
      retainedReceiver = undefined;
      retainedArgs = Object.freeze([]);
      retainedPolicy = undefined;
      summaries.clear();
      firstByField.clear();
      changedFields.clear();
    },
  });
}

function createFeedProjectionCallWitness(
  owner: Owner,
  groupIdentity: object,
  baseView: object,
  projectMember: Function,
  controller: FeedControllerInternal<unknown>,
  call: FeedProjectionCallInput,
): FeedProjectionCallWitness {
  let active = true;
  let retainedOwner: Owner | undefined = owner;
  let retainedGroup: object | undefined = groupIdentity;
  let retainedBaseView: object | undefined = baseView;
  let retainedMember: Function | undefined = projectMember;
  let retainedController: FeedControllerInternal<unknown> | undefined = controller;

  return Object.freeze({
    snapshot(): FeedProjectionCallSnapshot | undefined {
      if (
        !active ||
        retainedOwner === undefined ||
        retainedGroup === undefined ||
        retainedBaseView === undefined ||
        retainedMember === undefined ||
        retainedController === undefined ||
        call.use === undefined ||
        call.projectMember === undefined
      )
        return;

      const policyReads = call.policyReadSnapshot();

      return Object.freeze({
        receipt: call.receipt,
        owner: retainedOwner,
        use: call.use,
        baseView: retainedBaseView,
        projectMember: retainedMember,
        receiver: call.receiver,
        args: Object.freeze([...call.args]),
        policy: call.policy,
        view: retainedController.view as object,
        controller: retainedController as object,
        groupIdentity: retainedGroup,
        policyReads,
        backingProjection: retainedController.backingProjection,
      });
    },
    release(): void {
      if (!active) return;
      active = false;
      call.release();
      retainedOwner = undefined;
      retainedGroup = undefined;
      retainedBaseView = undefined;
      retainedMember = undefined;
      retainedController = undefined;
    },
  });
}

function createInternalFeedControllerGroup(
  owner: Owner,
  hooks: FeedControllerGroupHooks,
): FeedControllerGroupInternal {
  const identity = Object.freeze(Object.create(null)) as object;
  const stageIdentity = Object.freeze(Object.create(null)) as object;
  let stageState: FeedControllerGroupSnapshot["stageState"] = "pending";
  let metadataRead: object | undefined;
  let stageOpening = false;
  let stagedSource: StreamStore<any> | undefined;
  let stageCurrentness: (() => boolean) | undefined;
  let stageCommitValidation: (() => void) | undefined;
  let groupReference: FeedControllerGroupInternal | undefined;
  let base: FeedControllerInternal<any> | undefined;
  let baseView: object | undefined;
  let baseProjectMember: Function | undefined;
  const projections: FeedControllerGroupProjectionEntry[] = [];
  const closedControllers = new Set<FeedControllerInternal<any>>();
  let version = 0;
  let attachment: FeedControllerGroupAttachment | undefined;
  let sharedRestorationGroup: FeedNativeRestorationGroup | undefined;
  let attaching = false;
  let activationFailureReported = false;

  const controllers = (): FeedControllerInternal<any>[] => {
    if (base === undefined) return [];

    return [base, ...projections.map((entry) => entry.internal)];
  };

  const currentBackingSource = (): StreamStore<any> | undefined => {
    if (attachment !== undefined) return attachment.restoration.source;

    if (sharedRestorationGroup?.activeSource !== undefined)
      return sharedRestorationGroup.activeSource;

    if (stageState === "staged" && stagedSource !== undefined) return stagedSource;
    if (base?.backingSource !== undefined) return base.backingSource;

    return projections.find((entry) => entry.internal.backingSource !== undefined)?.internal
      .backingSource;
  };

  const snapshot = (): FeedControllerGroupSnapshot => {
    if (attaching) throw new TypeError("A Native Feed controller group is being attached");

    if (base === undefined || baseView === undefined)
      throw new TypeError("A Data Feed group requires its actual base controller");

    const expectedBase = base;
    const expectedBaseView = baseView;
    const expectedProjectMember = baseProjectMember;
    const expectedVersion = version;
    const expectedProjections = projections.slice();
    const expectedProjectionBackings = Object.freeze(
      expectedProjections.map((entry) => entry.internal.backingProjection),
    );
    const expectedAttachment = attachment;
    const expectedSource = currentBackingSource();
    const expectedStageState = stageState;
    const expectedStagedSource = stagedSource;
    const projectionViews = Object.freeze(
      expectedProjections.map((entry, index) =>
        Object.freeze({
          checkedUse: entry.checkedUse,
          view: entry.view,
          controller: entry.controller,
          mirrors: entry.mirrors,
          backingProjection: expectedProjectionBackings[index],
          policy: entry.policy,
          projectCall: entry.projectCall,
        }),
      ),
    );
    const controllerViews = Object.freeze([
      expectedBase,
      ...expectedProjections.map((entry) => entry.internal),
    ]);
    const policyViews = Object.freeze(expectedProjections.map((entry) => entry.policy));

    const recheckIdentity = (): void => {
      owner.assertActive();

      if (
        attaching ||
        stageState !== expectedStageState ||
        stagedSource !== expectedStagedSource ||
        base !== expectedBase ||
        baseView !== expectedBaseView ||
        baseProjectMember !== expectedProjectMember ||
        version !== expectedVersion ||
        projections.length !== expectedProjections.length
      )
        throw new RenderFault("feed-source-expired", "The actual Feed controller group changed");

      for (let index = 0; index < expectedProjections.length; index += 1) {
        const expected = expectedProjections[index];
        const current = projections[index];

        if (
          expected === undefined ||
          current !== expected ||
          current.checkedUse !== expected.checkedUse ||
          current.view !== expected.view ||
          current.internal !== expected.internal ||
          current.policy !== expected.policy ||
          current.projectCall !== expected.projectCall ||
          current.mirrors !== expected.mirrors
        )
          throw new RenderFault("feed-source-expired", "The actual Feed projection tuple changed");

        const stageError = current.internal.stageError;

        if (stageError !== undefined) throw stageError.error;

        const backingProjection = current.internal.backingProjection;

        if (backingProjection !== expectedProjectionBackings[index]) {
          const attachedIndex = attachment?.projectionControllers.indexOf(current.controller) ?? -1;
          const ordinal =
            attachedIndex < 0 ? undefined : attachment?.projectionOrdinals[attachedIndex];
          const attachedProjection =
            ordinal === undefined
              ? undefined
              : (attachment?.restoration.projections[ordinal] as object | undefined);

          if (
            expectedAttachment !== undefined ||
            attachment === undefined ||
            attachedIndex < 0 ||
            backingProjection !== attachedProjection
          )
            throw new RenderFault(
              "feed-source-expired",
              "The actual Feed projection attachment changed",
            );
        }
      }

      if (expectedAttachment !== undefined && attachment !== expectedAttachment)
        throw new RenderFault("feed-source-expired", "The actual Native Feed claim changed");

      const actualSource = currentBackingSource();

      if (actualSource !== expectedSource) {
        if (
          expectedSource !== undefined ||
          attachment === undefined ||
          actualSource !== attachment.restoration.source
        )
          throw new RenderFault("feed-source-expired", "The actual Feed Store changed");
      }
    };

    const recheck = (): void => {
      owner.assertActive();

      if (expectedStageState === "staged" && stageCurrentness !== undefined && !stageCurrentness())
        throw new RenderFault("feed-source-expired", "The positioned Feed checkpoint changed");

      recheckIdentity();
    };

    return Object.freeze({
      identity,
      stageState: expectedStageState,
      stageIdentity,
      baseView: expectedBaseView,
      baseController: expectedBase,
      projectMember: expectedProjectMember,
      mirrors: expectedBase.mirrors,
      backingSource: expectedSource,
      projections: projectionViews,
      controllers: controllerViews,
      policies: policyViews,
      version: expectedVersion,
      recheckIdentity,
      recheck,
    });
  };

  const register = (
    controller: FeedControllerInternal<any>,
    policy: FeedPolicy<any, any> | undefined,
    baseMember?: Function,
    projectCall?: FeedProjectionCallInput,
  ): void => {
    owner.assertActive();

    if (attaching || sharedRestorationGroup?.discarded === true)
      throw new TypeError("The Native Feed controller group is no longer available");

    if (base === undefined && policy === undefined) {
      base = controller;
      baseView = controller.view as object;
      baseProjectMember = baseMember;

      if (stageState === "staged" && stagedSource !== undefined)
        controller.stageSource(stagedSource, stageIdentity);

      return;
    }

    if (policy === undefined)
      throw new TypeError("A Feed controller group has one actual base Feed");

    const checkedUse = projectCall?.use ?? hooks.currentUse();
    const callWitness =
      projectCall !== undefined &&
      checkedUse === projectCall.use &&
      projectCall.projectMember === baseProjectMember &&
      projectCall.policy === policy &&
      baseProjectMember !== undefined &&
      baseView !== undefined
        ? createFeedProjectionCallWitness(
            owner,
            identity,
            baseView,
            baseProjectMember,
            controller,
            projectCall,
          )
        : undefined;
    const entry: FeedControllerGroupProjectionEntry = Object.freeze({
      checkedUse,
      view: controller.view as object,
      controller,
      internal: controller,
      mirrors: controller.mirrors,
      get backingProjection() {
        return controller.backingProjection;
      },
      policy: policy as object,
      projectCall: callWitness,
    });

    projections.push(entry);
    version += 1;

    if (stageState === "staged" && stagedSource !== undefined)
      controller.stageSource(stagedSource, stageIdentity);

    hooks.onProjection(entry);
  };

  const beginStage = (): void => {
    owner.assertActive();

    if (
      stageOpening ||
      stageState !== "pending" ||
      owner.isCommitted() ||
      attachment !== undefined ||
      sharedRestorationGroup !== undefined ||
      currentBackingSource() !== undefined
    )
      throw new RenderFault("feed-source-expired", "The positioned Feed stage cannot be opened");

    stageOpening = true;
  };

  const finishStageOpening = (): void => {
    owner.assertActive();

    if (
      !stageOpening ||
      stageState !== "staged" ||
      stagedSource === undefined ||
      owner.isCommitted()
    )
      throw new RenderFault(
        "feed-source-expired",
        "The positioned Feed stage cannot finish opening",
      );

    stageOpening = false;
  };

  const stageSource = (source: StreamStore<any>): void => {
    owner.assertActive();

    if (
      !stageOpening ||
      stageState !== "pending" ||
      owner.isCommitted() ||
      attachment !== undefined ||
      sharedRestorationGroup !== undefined ||
      currentBackingSource() !== undefined ||
      !isNonNullObject(source)
    )
      throw new TypeError("The positioned Feed stage is no longer available");

    stageState = "staged";
    stagedSource = source;

    try {
      for (const controller of controllers()) {
        if (stageState !== "staged" || stagedSource !== source)
          throw new RenderFault(
            "feed-source-expired",
            "The positioned Feed stage was discarded during projection setup",
          );

        try {
          controller.stageSource(source, stageIdentity);
        } catch (error) {
          try {
            controller.discardStage();
          } catch (cleanup) {
            throw new AggregateError(
              [error, cleanup],
              "Positioned Feed controller setup failed during cleanup",
              {
                cause: error,
              },
            );
          }

          throw error;
        }

        if (stageState !== "staged" || stagedSource !== source) {
          const error = new RenderFault(
            "feed-source-expired",
            "The positioned Feed stage was discarded during projection setup",
          );

          try {
            controller.discardStage();
          } catch (cleanup) {
            throw new AggregateError(
              [error, cleanup],
              "Positioned Feed controller setup failed during cleanup",
              {
                cause: error,
              },
            );
          }

          throw error;
        }
      }
    } catch (error) {
      try {
        discardStage();
      } catch (cleanup) {
        throw new AggregateError([error, cleanup], "Positioned Feed stage failed during cleanup", {
          cause: error,
        });
      }

      throw error;
    }
  };

  const commitStage = (): void => {
    owner.assertActive();

    if (stageOpening)
      throw new RenderFault("feed-source-expired", "The positioned Feed stage is still opening");

    if (!owner.isCommitted())
      throw new RenderFault(
        "feed-source-expired",
        "The positioned Feed stage requires Owner commit",
      );

    if (stageState === "committed") return;

    if (stageState !== "staged" || stagedSource === undefined) {
      discardStage();
      throw new RenderFault("feed-source-expired", "The positioned Feed stage was not consumed");
    }

    try {
      stageCommitValidation?.();
    } catch (error) {
      discardStage();
      throw error;
    }

    try {
      if (stageCurrentness !== undefined && !stageCurrentness())
        throw new RenderFault(
          "feed-source-expired",
          "The positioned Feed checkpoint changed before commit",
        );
    } catch (error) {
      discardStage();
      throw error;
    }

    const failedController = controllers().find(
      (controller) => controller.stageError !== undefined,
    );

    if (failedController?.stageError !== undefined) {
      const error = failedController.stageError.error;

      discardStage();
      throw error;
    }

    owner.assertActive();

    if (!owner.isCommitted())
      throw new RenderFault(
        "feed-source-expired",
        "The positioned Feed stage lost Owner admission",
      );

    stageState = "committed";
    stageCurrentness = undefined;
    stageCommitValidation = undefined;
    const source = stagedSource;

    for (const controller of controllers()) controller.commitStage(source);
  };

  const discardStage = (): void => {
    if (stageState === "committed" || stageState === "discarded") {
      stageOpening = false;

      return;
    }

    stageOpening = false;
    stageState = "discarded";
    stagedSource = undefined;
    stageCurrentness = undefined;
    stageCommitValidation = undefined;
    const errors: unknown[] = [];

    for (const controller of controllers()) {
      try {
        controller.discardStage();
      } catch (error) {
        errors.push(error);
      }
    }

    if (errors.length > 0) throw new AggregateError(errors, "Positioned Feed stage cleanup failed");
  };

  const setStageCurrentness = (check: () => boolean): void => {
    owner.assertActive();

    if (stageState !== "staged" || stageCurrentness !== undefined)
      throw new TypeError("The positioned Feed checkpoint cannot replace its stage guard");

    stageCurrentness = check;
  };

  const setStageCommitValidation = (validate: () => void): void => {
    owner.assertActive();

    if (stageState !== "staged" || stageCommitValidation !== undefined)
      throw new TypeError("The positioned Feed stage validation cannot be replaced");

    stageCommitValidation = validate;
  };

  const attachNativeRestoration = (
    claim: FeedControllerGroupAttachment["claim"],
    checkpoint: PositionedStoreRestoreSeed<any, any, readonly unknown[]>,
    projectionOrdinals?: readonly number[],
    projectionControllers?: readonly object[],
  ): void => {
    owner.assertActive();

    const activeSource = sharedRestorationGroup?.activeSource;

    if (
      owner.isCommitted() ||
      attachment !== undefined ||
      sharedRestorationGroup !== undefined ||
      activeSource !== undefined ||
      currentBackingSource() !== undefined
    )
      throw new TypeError("A Native Feed restoration requires a dormant controller group");

    const restoration = claim.restoration;
    const nativeProjections = restoration.projections as readonly object[];
    const values = checkpoint.values as readonly unknown[];
    const current = snapshot();

    current.recheck();

    if (
      claim.store !== restoration.source ||
      !Array.isArray(nativeProjections) ||
      !Array.isArray(values) ||
      values.length !== nativeProjections.length
    )
      throw new TypeError("The Native Feed claim does not match its actual restoration");

    let selectedProjectionEntries: FeedControllerGroupProjectionEntry[];

    if (projectionControllers === undefined) {
      selectedProjectionEntries = projections.slice();
    } else {
      const selectedControllerSet = new Set(projectionControllers);

      selectedProjectionEntries = projections.filter((entry) =>
        selectedControllerSet.has(entry.controller),
      );

      if (
        selectedProjectionEntries.length !== projectionControllers.length ||
        selectedProjectionEntries.some(
          (entry, index) => entry.controller !== projectionControllers[index],
        )
      )
        throw new TypeError("The Native Feed projection selection is not an ordered actual subset");
    }

    let selectedOrdinals: readonly number[];

    if (projectionOrdinals === undefined) {
      if (nativeProjections.length !== selectedProjectionEntries.length)
        throw new TypeError("A shared Native Feed restoration requires exact projection ordinals");

      selectedOrdinals = Object.freeze(selectedProjectionEntries.map((_entry, index) => index));
    } else {
      if (
        !Array.isArray(projectionOrdinals) ||
        projectionOrdinals.length !== selectedProjectionEntries.length
      )
        throw new TypeError("The Native Feed projection ordinal tuple has the wrong length");

      const selected = [...projectionOrdinals];
      const seenOrdinals = new Set<number>();

      for (const ordinal of selected) {
        if (
          !Number.isInteger(ordinal) ||
          ordinal < 0 ||
          ordinal >= nativeProjections.length ||
          seenOrdinals.has(ordinal)
        )
          throw new TypeError("The Native Feed projection ordinal is invalid");

        seenOrdinals.add(ordinal);
      }

      selectedOrdinals = Object.freeze(selected);
    }

    if (base === undefined) throw new TypeError("The actual Feed controller group is incomplete");

    const controllersInOrder = [base, ...selectedProjectionEntries.map((entry) => entry.internal)];

    for (let index = 0; index < controllersInOrder.length; index += 1) {
      const controller = controllersInOrder[index];

      if (controller === undefined) throw new TypeError("The Feed controller group is incomplete");

      const ordinal = index === 0 ? undefined : selectedOrdinals[index - 1];
      const projection = ordinal === undefined ? undefined : nativeProjections[ordinal];

      controller.validateNativeRestoration(restoration, projection);
    }

    let shared = feedNativeRestorationGroups.get(restoration as object);

    if (shared === undefined) {
      shared = {
        claim,
        restoration,
        checkpoint,
        groups: new Set<FeedControllerGroupInternal>(),
        discarded: false,
      };
    } else if (
      shared.discarded ||
      shared.claim !== claim ||
      shared.restoration !== restoration ||
      shared.checkpoint !== checkpoint
    ) {
      throw new TypeError("The Native restoration identity is already owned by another claim");
    }

    if (groupReference === undefined)
      throw new TypeError("The actual Feed controller group is not complete");

    const attached: FeedControllerGroupAttachment = Object.freeze({
      claim,
      restoration,
      checkpoint,
      projectionOrdinals: selectedOrdinals,
      projectionControllers: Object.freeze(
        selectedProjectionEntries.map((entry) => entry.controller),
      ),
    });

    attachment = attached;
    sharedRestorationGroup = shared;
    shared.groups.add(groupReference);
    feedNativeRestorationGroups.set(restoration as object, shared);

    attaching = true;

    try {
      for (let index = 0; index < controllersInOrder.length; index += 1) {
        const controller = controllersInOrder[index];

        if (controller === undefined) continue;

        const ordinal = index === 0 ? undefined : selectedOrdinals[index - 1];
        const projection = ordinal === undefined ? undefined : nativeProjections[ordinal];
        const seed = ordinal === undefined ? undefined : values[ordinal];

        controller.attachNativeRestoration(restoration, projection, seed);
      }
    } finally {
      attaching = false;
    }
  };

  const activateAttached = (): StreamStore<any> | undefined => {
    if (attachment === undefined || sharedRestorationGroup === undefined || !owner.isCommitted())
      return undefined;

    const shared = sharedRestorationGroup;

    if (shared.activationFailure !== undefined) return undefined;
    if (shared.activeSource !== undefined) return shared.activeSource;

    try {
      const source = shared.restoration.activate();

      if (source !== shared.restoration.source || source !== shared.claim.store)
        throw new TypeError("Native Feed activation changed its actual source Store");

      shared.activeSource = source;
      observeSharedFeed(shared, source);

      return source;
    } catch (error) {
      if (shared.activationFailure !== undefined) throw error;

      failSharedFeed(shared, error);
      return undefined;
    }
  };

  const reportActivationFailure = (): void => {
    const failure = sharedRestorationGroup?.activationFailure;

    if (failure === undefined || activationFailureReported) return;

    activationFailureReported = true;

    reportFault(owner, failure.error);
  };

  const failActivation = (error: unknown): void => {
    const failures: unknown[] = [];

    for (const controller of controllers())
      collectFeedFailure(failures, () => controller.failActivation(error));

    throwFeedFailures(failures);
  };

  const controllerClosed = (controller: FeedControllerInternal<any>): Promise<void> | void => {
    if (!controllers().includes(controller)) return;

    const failures: unknown[] = [];

    collectFeedFailure(failures, () => {
      projections.find((entry) => entry.internal === controller)?.projectCall?.release();
    });

    closedControllers.add(controller);

    if (closedControllers.size !== controllers().length) return throwFeedFailures(failures);

    baseProjectMember = undefined;
    const shared = sharedRestorationGroup;

    if (
      shared === undefined ||
      groupReference === undefined ||
      !shared.groups.delete(groupReference) ||
      shared.groups.size !== 0
    )
      return throwFeedFailures(failures);

    discardSharedFeed(shared, failures);
    return finishFeedRelease(failures, shared.restoration.retired);
  };

  const group: FeedControllerGroupInternal = {
    owner,
    identity,
    get stageOpening() {
      return stageOpening;
    },
    beginStage,
    finishStageOpening,
    beginMetadataRead(token, candidate) {
      if (
        stageOpening ||
        stageState !== "staged" ||
        token !== stageIdentity ||
        candidate !== stagedSource ||
        candidate === undefined ||
        metadataRead !== undefined
      )
        throw new RenderFault("feed-source-expired", "Invalid Feed stage for metadata");

      const active = {};

      metadataRead = active;

      return () => {
        if (metadataRead === active) metadataRead = undefined;
      };
    },
    isMetadataRead(token, candidate) {
      return (
        metadataRead !== undefined &&
        !stageOpening &&
        stageState === "staged" &&
        token === stageIdentity &&
        candidate === stagedSource
      );
    },
    get activeSource() {
      return sharedRestorationGroup?.activeSource;
    },
    get attachment() {
      return attachment;
    },
    snapshot,
    currentUse: () => hooks.currentUse(),
    attachNativeRestoration,
    activateAttached,
    reportActivationFailure,
    get stageState() {
      return stageState;
    },
    get stagedSource() {
      return stagedSource;
    },
    stageSource,
    commitStage,
    discardStage,
    setStageCurrentness,
    setStageCommitValidation,
    register,
    controllerClosed,
    failActivation,
  };

  groupReference = group;

  return group;
}

/** Create a private group that retains actual calls to one Data Feed and its projections. @internal */
export function createFeedControllerGroup(
  owner: Owner,
  hooks: FeedControllerGroupHooks,
): FeedControllerGroupInternal {
  return createInternalFeedControllerGroup(owner, hooks);
}

/** Create the ordinary owner-bound feed with an internal local release control. @internal */
export function createFeedController<T>(
  owner: Owner,
  source: FeedSource<T>,
  policy?: undefined,
  resetVersion?: Readable<number>,
  group?: FeedControllerGroupInternal,
  projectionCall?: FeedProjectionCallInput,
): FeedController<Feed<T>>;

/** Create the ordinary owner-bound projection with an internal local release control. @internal */
export function createFeedController<T, V>(
  owner: Owner,
  source: FeedSource<T>,
  policy: FeedPolicy<T, V>,
  resetVersion?: Readable<number>,
  group?: FeedControllerGroupInternal,
  projectionCall?: FeedProjectionCallInput,
): FeedController<FeedProjection<T, V>>;

/** @internal Preserve the ordinary feed implementation for both callers. */
export function createFeedController<T, V = T>(
  owner: Owner,
  sourceOrFactory: FeedSource<T>,
  policy: FeedPolicy<T, V> | undefined,
  resetVersion?: Readable<number>,
  group?: FeedControllerGroupInternal,
  projectionCall?: FeedProjectionCallInput,
): FeedController<Feed<T> | FeedProjection<T, V>>;

export function createFeedController<T, V = T>(
  owner: Owner,
  sourceOrFactory: FeedSource<T>,
  policy?: FeedPolicy<T, V>,
  resetVersion?: Readable<number>,
  group?: FeedControllerGroupInternal,
  projectionCall?: FeedProjectionCallInput,
): FeedController<Feed<T> | FeedProjection<T, V>> {
  owner.assertActive();

  if (group !== undefined && group.owner !== owner)
    throw new TypeError("A Feed controller group belongs to another Owner");

  const observePolicyRead = <Value>(
    phase: FeedProjectionPolicyReadPhase,
    field: FeedProjectionPolicyReadField,
    value: Value,
  ): Value => {
    projectionCall?.observePolicyRead(phase, field, value);
    return value;
  };

  const projectionSeedAtPhase = (
    activePolicy: ReducePolicy<T, V> | AccumulatePolicy,
    phase: "creation" | "reset",
  ): V => {
    const kind = activePolicy.kind;

    observePolicyRead(phase, "kind", kind);

    return kind === "reduce"
      ? observePolicyRead(phase, "initial", activePolicy.initial)
      : ([] as unknown as V);
  };

  const failure = signal<{ readonly error: unknown } | undefined>(undefined, {
    label: "feed:failure",
  });
  const sourceCell = signal<StreamStore<T> | undefined>(undefined, { label: "feed:source" });
  let source: StreamStore<T> | undefined;
  let stagedSource: StreamStore<T> | undefined;
  let stagedValue: V | undefined;
  let hasStagedValue = false;
  let stagedFailure: { readonly error: unknown } | undefined;
  let stagedProjectionFailure: { readonly error: unknown } | undefined;
  let stageCommitted = false;
  let controllerStageToken: object | undefined;
  let attachedSource: StreamStore<T> | undefined;
  let attachedProjection: Projection<V> | undefined;
  let ownsProjection = false;
  let snapshots: WeakSet<object> | undefined;
  let historyTracked = false;
  const projectedValue =
    policy === undefined
      ? undefined
      : signal<V>(projectionSeedAtPhase(policy, "creation"), {
          label: "feed:value",
          [Signal.subtle.watched]() {
            historyTracked = true;
          },
        });
  const projectionFailure =
    policy === undefined
      ? undefined
      : signal<{ readonly error: unknown } | undefined>(undefined, { label: "feed:error" });
  let projection: Projection<V> | undefined;
  let stopProjection: (() => void) | undefined;
  let projectionClosed = false;
  let released = false;

  const setSource = (candidate: StreamStore<T>): void => {
    if (released) return;

    source = candidate;

    sourceCell.set(candidate);
  };

  const prepareStage = (candidate: StreamStore<T>, stageToken: object): void => {
    owner.assertActive();

    if (
      released ||
      source !== undefined ||
      attachedSource !== undefined ||
      stagedSource !== undefined
    )
      throw new TypeError("A positioned Feed controller cannot accept another staged Store");

    stagedSource = candidate;
    controllerStageToken = stageToken;

    if (policy !== undefined) connectProjection();

    if (controllerStageToken !== stageToken)
      throw new RenderFault(
        "feed-source-expired",
        "The positioned Feed stage was discarded during projection setup",
      );

    if (stagedFailure !== undefined || stagedProjectionFailure !== undefined)
      throw (stagedFailure ?? stagedProjectionFailure)!.error;
  };

  const promoteStage = (candidate: StreamStore<T>): void => {
    if (stagedSource !== candidate || released)
      throw new TypeError("The positioned Feed controller stage changed before commit");

    stageCommitted = true;
    source = candidate;
    sourceCell.set(candidate);

    if (policy !== undefined) {
      if (stagedProjectionFailure !== undefined) projectionFailure!.set(stagedProjectionFailure);
      else if (hasStagedValue) projectedValue!.set(stagedValue as V);
    }

    if (stagedFailure !== undefined) {
      failure.set(stagedFailure);
      reportFault(owner, stagedFailure.error);
    }
  };

  const discardStage = (): void => {
    if (stageCommitted) return;

    controllerStageToken = undefined;
    const stop = stopProjection;

    stopProjection = undefined;

    try {
      stop?.();
    } finally {
      stagedSource = undefined;
      stagedValue = undefined;
      hasStagedValue = false;
      stagedFailure = undefined;
      stagedProjectionFailure = undefined;
    }
  };

  const lifecycle: FeedLifecycle = {
    suspend() {
      stopProjection?.();

      stopProjection = undefined;
    },

    resume() {
      if (
        released ||
        projectionClosed ||
        failure.peek() !== undefined ||
        projectionFailure?.get() !== undefined ||
        group?.stageOpening === true
      )
        return;

      if (group?.attachment !== undefined) {
        const candidate = group.activateAttached();

        if (candidate === undefined) {
          group.reportActivationFailure();

          return;
        }

        try {
          activateNativeSource(candidate as StreamStore<T>);
        } catch (error) {
          failure.set({ error });

          reportFault(owner, error);
        }

        return;
      }

      try {
        if (group?.stageState === "staged" && group.stagedSource !== undefined) {
          connectProjection();
          return;
        }

        if (group?.stageState === "committed" && group.stagedSource !== undefined) {
          activateNativeSource(group.stagedSource as StreamStore<T>);
          return;
        }

        if (group?.stageState === "discarded") return;

        const candidate =
          typeof sourceOrFactory === "function" ? sourceOrFactory() : sourceOrFactory;

        if (!isNonNullObject(candidate))
          throw new TypeError("Feed source must be an Aeolia StreamStore");

        setSource(candidate);

        connectProjection();
      } catch (error) {
        failure.set({ error });

        reportFault(owner, error);
      }
    },

    release() {
      if (released) return;

      released = true;
      controllerStageToken = undefined;

      stopProjection?.();

      stopProjection = undefined;
      source = undefined;
      stagedSource = undefined;
      stagedValue = undefined;
      hasStagedValue = false;
      stagedFailure = undefined;
      stagedProjectionFailure = undefined;
      sourceCell.set(undefined);
    },
  };

  // Reading a policy's initial value can synchronously dispose the Owner.
  owner.assertActive();

  const ownerLifecycles = lifecycles.get(owner) ?? new Set<FeedLifecycle>();

  ownerLifecycles.add(lifecycle);

  lifecycles.set(owner, ownerLifecycles);

  const failProjection = (error: unknown, stageToken?: object): void => {
    if (stageToken !== undefined && controllerStageToken !== stageToken) return;
    const keepPrivate = !stageCommitted && (stageToken !== undefined || stagedSource !== undefined);

    if ((keepPrivate ? stagedProjectionFailure : projectionFailure?.get()) !== undefined) return;

    if (keepPrivate) stagedProjectionFailure = { error };
    else projectionFailure?.set({ error });

    const stop = stopProjection;

    stopProjection = undefined;
    stop?.();
  };

  function connectProjection(): void {
    const currentSource = source ?? stagedSource;
    const stageToken = controllerStageToken;

    if (
      released ||
      currentSource === undefined ||
      policy === undefined ||
      stopProjection !== undefined
    )
      return;

    let currentProjection: Projection<V> | undefined;

    try {
      if (attachedProjection !== undefined) {
        projection = attachedProjection;
        ownsProjection = false;
      } else if (projection === undefined) {
        const resumeValue =
          !stageCommitted && stagedSource !== undefined && hasStagedValue
            ? (stagedValue as V)
            : (projectedValue!.peek() as V);

        const connectionPolicy = policy;
        const connectionKind = connectionPolicy.kind;

        observePolicyRead("connection", "kind", connectionKind);

        if (connectionKind === "reduce") {
          projection = project(currentSource, {
            kind: "reduce",
            initial: resumeValue,
            step: observePolicyRead("connection", "step", connectionPolicy.step),
          }) as Projection<V>;
        } else {
          if (
            !(
              Number.isFinite(observePolicyRead("connection", "max", connectionPolicy.max)) &&
              observePolicyRead("connection", "max", connectionPolicy.max) >= 1 &&
              Number.isInteger(observePolicyRead("connection", "max", connectionPolicy.max))
            )
          )
            throw new Fault("contract", ["max"]);

          const initial = resumeValue as unknown as readonly T[];

          projection = project(currentSource, {
            kind: "reduce",
            initial,
            step: (current: readonly T[], item: T): readonly T[] => {
              const active = projection;
              const full =
                current.length >= observePolicyRead("emission", "max", connectionPolicy.max);

              if (full) {
                if (
                  (observePolicyRead("emission", "onOverflow", connectionPolicy.onOverflow) ??
                    "fail") === "fail"
                )
                  throw new Error("Aeolia projection accumulation exceeded max");
              }

              if (
                group === undefined &&
                stagedSource === undefined &&
                attachedProjection === undefined &&
                attachedSource === undefined &&
                ownsProjection &&
                !historyTracked &&
                !snapshots?.has(current) &&
                current !== initial &&
                active !== undefined &&
                active === projection &&
                active.status.peek() === "open" &&
                active.value.peek() === current &&
                projectedValue!.peek() === current
              ) {
                const mutable = current as T[];

                if (full) mutable.shift();

                mutable.push(item);

                return mutable;
              }

              return full ? [...current.slice(1), item] : [...current, item];
            },
          }) as unknown as Projection<V>;
        }

        ownsProjection = true;
      }

      currentProjection = projection!;

      const stageExpired = stageToken !== undefined && controllerStageToken !== stageToken;

      if (released || stageExpired) {
        if (ownsProjection) {
          projection = undefined;
          ownsProjection = false;
          currentProjection.close();
        }

        if (stageExpired)
          throw new RenderFault(
            "feed-source-expired",
            "The positioned Feed stage was discarded during projection setup",
          );

        return;
      }

      let stopValue: (() => void) | undefined;
      let stopStatus: (() => void) | undefined;
      let valueStopped = false;
      let statusStopped = false;
      let projectionClosedByStop = false;
      let stopRequested = false;

      const stopCurrentProjection = (): void => {
        stopRequested = true;
        const errors: unknown[] = [];

        if (stopValue !== undefined && !valueStopped) {
          valueStopped = true;

          try {
            stopValue();
          } catch (error) {
            errors.push(error);
          }
        }

        if (stopStatus !== undefined && !statusStopped) {
          statusStopped = true;

          try {
            stopStatus();
          } catch (error) {
            errors.push(error);
          }
        }

        if (ownsProjection && !projectionClosedByStop) {
          projectionClosedByStop = true;
          const ownedProjection = projection;

          projection = undefined;
          ownsProjection = false;

          try {
            ownedProjection?.close();
          } catch (error) {
            errors.push(error);
          }
        }

        if (errors.length > 0) throw new AggregateError(errors, "Feed projection cleanup failed");
      };

      stopProjection = stopCurrentProjection;
      stopValue = subscribe(currentProjection, (value) => {
        if (stageToken !== undefined) {
          if (controllerStageToken !== stageToken) return;

          if (!stageCommitted) {
            stagedValue = value;
            hasStagedValue = true;
            return;
          }
        }

        projectedValue!.set(value);
      });

      if (stopRequested || (stageToken !== undefined && controllerStageToken !== stageToken)) {
        stopCurrentProjection();

        if (stageToken !== undefined && controllerStageToken !== stageToken)
          throw new RenderFault(
            "feed-source-expired",
            "The positioned Feed stage was discarded during projection setup",
          );

        return;
      }

      stopStatus = subscribe(currentProjection.status, (status) => {
        if (stageToken !== undefined && controllerStageToken !== stageToken) return;

        if (status === "failed") failProjection(currentProjection!.error.get(), stageToken);
        else if (status === "closed") projectionClosed = true;
      });

      if (stopRequested || (stageToken !== undefined && controllerStageToken !== stageToken)) {
        stopCurrentProjection();

        if (stageToken !== undefined && controllerStageToken !== stageToken)
          throw new RenderFault(
            "feed-source-expired",
            "The positioned Feed stage was discarded during projection setup",
          );
      }
    } catch (error) {
      let cleanupError: unknown;

      try {
        failProjection(error, stageToken);
      } catch (cleanup) {
        cleanupError = cleanup;
      }

      if (stageToken !== undefined && !stageCommitted) {
        stagedFailure = { error };

        if (cleanupError !== undefined)
          throw new AggregateError(
            [error, cleanupError],
            "Feed stage projection setup failed during cleanup",
            {
              cause: error,
            },
          );

        throw error;
      }

      if (cleanupError !== undefined)
        throw new AggregateError(
          [error, cleanupError],
          "Feed projection setup failed during cleanup",
          {
            cause: error,
          },
        );

      reportFault(owner, error);
    }
  }

  const activateNativeSource = (candidate: StreamStore<T>): void => {
    if (released || failure.peek() !== undefined) return;

    if (attachedSource !== undefined && candidate !== attachedSource)
      throw new TypeError("The Native Feed source changed before Owner activation");

    setSource(candidate);

    connectProjection();
  };

  const activate = (): void => {
    if (released || failure.peek() !== undefined || source !== undefined) return;
    if (group?.stageOpening === true) return;

    if (group?.attachment !== undefined) {
      const candidate = group.activateAttached();

      if (candidate === undefined) {
        group.reportActivationFailure();

        return;
      }

      try {
        activateNativeSource(candidate as StreamStore<T>);
      } catch (error) {
        failure.set({ error });

        reportFault(owner, error);
      }

      return;
    }

    try {
      if (group?.stageState === "staged") {
        group.commitStage();
        return;
      }

      if (group?.stageState === "committed" && group.stagedSource !== undefined) {
        activateNativeSource(group.stagedSource as StreamStore<T>);
        return;
      }

      if (group !== undefined && group.stageState !== "pending")
        throw new RenderFault("feed-source-expired", "The positioned Feed stage was discarded");

      const candidate = typeof sourceOrFactory === "function" ? sourceOrFactory() : sourceOrFactory;

      if (!isNonNullObject(candidate))
        throw new TypeError("Feed source must be an Aeolia StreamStore");

      setSource(candidate);

      connectProjection();
    } catch (error) {
      failure.set({ error });

      reportFault(owner, error);
    }
  };

  let controllerReference: FeedControllerInternal<any> | undefined;
  let controllerClosed = false;

  const close = (): Promise<void> | void => {
    const failures: unknown[] = [];

    collectFeedFailure(failures, () => lifecycle.release());
    ownerLifecycles.delete(lifecycle);

    if (controllerClosed || controllerReference === undefined) return throwFeedFailures(failures);

    controllerClosed = true;
    let retirement: Promise<void> | void = undefined;

    try {
      retirement = group?.controllerClosed(controllerReference);
    } catch (error) {
      failures.push(error);
    }

    return finishFeedRelease(failures, retirement);
  };

  if (policy !== undefined && resetVersion !== undefined) {
    let observedVersion = resetVersion.get();
    const stopReset = subscribe(resetVersion, (version) => {
      if (version === observedVersion || released) return;

      observedVersion = version;
      const connected = stopProjection !== undefined;

      if (group?.stageOpening === true) {
        group.discardStage();

        return;
      }

      lifecycle.suspend();

      if (stagedSource !== undefined && !stageCommitted) {
        if (stagedSource !== undefined) {
          stagedValue = undefined;
          hasStagedValue = false;
          stagedFailure = undefined;
          stagedProjectionFailure = undefined;
        }

        if (connected) lifecycle.resume();
        return;
      }

      projectedValue!.set(projectionSeedAtPhase(policy, "reset"));

      if (failure.peek() !== undefined) failure.set({ error: undefined });

      if (projectionFailure!.peek() !== undefined) projectionFailure!.set({ error: undefined });

      if (connected) lifecycle.resume();
    });

    owner.onRelease(stopReset);
  }

  const read = <R>(run: () => R): R => {
    owner.assertReadable();

    return run();
  };

  const visible = () =>
    !stageCommitted &&
    stagedSource !== undefined &&
    group?.isMetadataRead(controllerStageToken, stagedSource) === true;

  const latestValue: Accessor<T | undefined> = () =>
    read(() => {
      if (attachedSource !== undefined && source === undefined) {
        attachedSource.value.get();

        return undefined;
      }

      const currentSource = visible() ? stagedSource : sourceCell.get();

      return currentSource === undefined ? undefined : currentSource.value.get();
    });

  const projectedRead: Accessor<V> = () =>
    read(() => {
      if (visible() && hasStagedValue) {
        if (!projection)
          throw new RenderFault("feed-source-expired", "The staged projection is missing");

        const actual = projection.value.get();

        if (!Object.is(stagedValue, actual))
          throw new RenderFault("feed-source-expired", "The staged projection value changed");

        return actual;
      }

      const value = projectedValue!.get();

      if (!historyTracked) {
        if (Signal.subtle.currentComputed() !== null) historyTracked = true;
        else if (isNonNullObject(value)) (snapshots ??= new WeakSet()).add(value);
      }

      return value;
    });

  const pending: Accessor<boolean> = () => read(() => sourceCell.get()?.pending.get() ?? false);

  const error: Accessor<unknown> = () =>
    read(() => {
      const activationFailure = failure.get();

      if (activationFailure !== undefined) return activationFailure.error;

      const projectionError = projectionFailure?.get();

      if (projectionError !== undefined) return projectionError.error;

      return sourceCell.get()?.error.get();
    });

  const status: Accessor<StreamStatus> = () =>
    read(() => {
      if (failure.get() !== undefined) return "failed";

      const currentSource = sourceCell.get();

      if (currentSource === undefined) return "empty";

      if (projectionFailure?.get() !== undefined) return "failed";

      return currentSource.status.get();
    });

  const state = {
    pending,
    error,
    status,

    get source() {
      owner.assertReadable();

      if (source === undefined || !owner.isCommitted())
        throw new RenderFault("feed-dormant", "Feed source is not active until owner commit");

      return source;
    },
  };

  const mirrors: FeedControllerMirrors = Object.freeze({
    sourceCell: sourceCell as object,
    projectedValue: projectedValue as object | undefined,
    failure: failure as object,
    projectionFailure: projectionFailure as object | undefined,
  });

  const createController = <View>(
    view: View,
    baseProjectMember?: Function,
  ): FeedControllerInternal<View> => {
    const controller: FeedControllerInternal<View> = Object.freeze({
      view,
      mirrors,
      close,
      get backingSource() {
        return attachedSource ?? stagedSource ?? source;
      },
      stageSource: prepareStage,
      commitStage: promoteStage,
      discardStage,
      get backingProjection() {
        return attachedProjection ?? (projection as object | undefined);
      },
      get stageError() {
        return stagedFailure ?? stagedProjectionFailure;
      },
      validateNativeRestoration(
        restoration: PositionedStoreRestoration<any, readonly any[]>,
        nativeProjection: object | undefined,
      ) {
        if (released || source !== undefined || attachedSource !== undefined)
          throw new TypeError("A Native Feed restoration requires a dormant controller");

        if (policy === undefined) {
          if (nativeProjection !== undefined)
            throw new TypeError("The base Feed cannot receive a Native projection");
        } else if (nativeProjection === undefined || projectedValue === undefined) {
          throw new TypeError("A projected Feed requires its exact Native projection");
        }

        if (restoration.source === undefined)
          throw new TypeError("A Native Feed restoration requires its actual Store");
      },
      attachNativeRestoration(
        restoration: PositionedStoreRestoration<any, readonly any[]>,
        nativeProjection: object | undefined,
        seed: unknown,
      ) {
        this.validateNativeRestoration(restoration, nativeProjection);

        attachedSource = restoration.source as StreamStore<T>;

        if (policy !== undefined) {
          attachedProjection = nativeProjection as Projection<V>;
          projectedValue!.set(seed as V);
        }
      },
      activateNativeSource,
      failActivation(error: unknown) {
        if (failure.peek() === undefined) failure.set({ error });
      },
    });

    controllerReference = controller;
    group?.register(
      controller,
      policy as FeedPolicy<any, any> | undefined,
      baseProjectMember,
      projectionCall,
    );
    owner.onRelease(close);
    owner.onCommit(activate);

    return controller;
  };

  if (policy === undefined) {
    function projectFeed(nextPolicy: AccumulatePolicy): FeedProjection<T, readonly T[]>;

    function projectFeed<Next>(nextPolicy: ReducePolicy<T, Next>): FeedProjection<T, Next>;

    function projectFeed<Next>(
      this: unknown,
      nextPolicy: FeedPolicy<T, Next>,
    ): FeedProjection<T, Next> {
      if (group === undefined)
        return createFeed(owner, sourceOrFactory, nextPolicy, resetVersion) as FeedProjection<
          T,
          Next
        >;

      const use = group.currentUse();
      let projectionCall: FeedProjectionCallInput | undefined;

      if (use !== undefined) {
        const args: unknown[] = [];

        for (let index = 0; index < arguments.length; index++) args.push(arguments[index]);
        projectionCall = createFeedProjectionCallInput(use, projectFeed, this, args, nextPolicy);
      }

      return createFeedController(
        owner,
        sourceOrFactory,
        nextPolicy,
        resetVersion,
        group,
        projectionCall,
      ).view as FeedProjection<T, Next>;
    }

    Object.defineProperty(state, "value", {
      configurable: false,
      enumerable: true,
      value: latestValue,
      writable: false,
    });

    Object.defineProperty(state, "project", {
      configurable: false,
      enumerable: true,
      value: projectFeed,
      writable: false,
    });

    return createController(Object.freeze(state) as Feed<T>, projectFeed) as FeedController<
      Feed<T>
    >;
  }

  Object.defineProperty(state, "value", {
    configurable: false,
    enumerable: true,
    value: projectedRead,
    writable: false,
  });

  return createController(Object.freeze(state) as FeedProjection<T, V>) as FeedController<
    FeedProjection<T, V>
  >;
}

export type { Feed, FeedPolicy, FeedProjection } from "./types.ts";
