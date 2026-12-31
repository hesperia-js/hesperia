import {
  callQueryWithProgress,
  capturePositionedStore,
  isPositionedStoreCheckpointCurrent,
  normalizeOperationArguments,
  signal,
  subscribe,
} from "aeolia";
import type {
  Contract,
  ContractApi,
  Graph,
  MemberOf,
  MutationDefinition,
  MutationOptions,
  OperationDefinition,
  PositionedStoreRestoreSeed,
  PositionedStreamDefinition,
  PositionedStreamMember,
  PositionedStreamSource,
  OperationTree,
  QueryDefinition,
  Store,
  StoreDefinition,
  StoreOptions,
  StreamDefinition,
  StreamStore,
  ValueOptions,
  queryOptions,
} from "aeolia";
import {
  observePositionedStoreCaptureState,
  type PositionedStoreCaptureNotice,
} from "aeolia/contract";
import { RenderFault, reportFault, type Owner } from "../runtime/owner.ts";
import {
  prepareNativeQueryOperation,
  prepareProfileQueryInput,
  type NativeOperationPolicy,
  type PreparedProfileQueryInput,
} from "../validation/native-operation.ts";
import { projectPolicyFor } from "../runtime/project-policy.ts";
import { isNonArrayObject, isNonNullObject } from "../utils.ts";
import { createChannelView } from "./channel.ts";
import { isChannelIncoming, registeredChannel } from "./channel-registry.ts";
import { createFeed, createFeedController, createFeedControllerGroup } from "./feed.ts";
import type {
  FeedControllerGroupAttachment,
  FeedControllerGroupProjection,
  FeedControllerGroupSnapshot,
  FeedControllerGroupInternal,
  FeedProjectionCallSnapshot,
  FeedProjectionCallWitness,
} from "./feed.ts";
import {
  createActualRawQueryView,
  createPreparedQueryView,
  createQueryView,
  readActualQueryPreparation,
} from "./query.ts";
import type { ActualQueryCallFacts } from "./query.ts";
import { assertPassiveQueryObservationCohort } from "./observation.ts";
import type { PassiveQueryObservationCohort } from "./observation.ts";
import { createTask } from "./task.ts";
import { currentDataBindingEnvironment, type DataBindingEnvironment } from "./environment.ts";
import { nativeQueryRegistration, type NativeQueryProfile } from "./native-observation.ts";
import {
  acceptActualProfileInput,
  assertQueryEnvironment,
  prepareRegisteredRawQuery,
  preparePassiveRawQuery,
} from "./query-binding.ts";
import type { ChannelDeclaration, ChannelView } from "./channel-types.ts";
import type {
  Accessor,
  Cell,
  Feed,
  QueryView,
  Task,
  TaskRun,
  ValidationQueryView,
  DerivedQueryView,
} from "./types.ts";

type FiniteOperation = QueryDefinition<any, any, any, any> | MutationDefinition<any, any>;
type OperationPolicies = ReadonlyMap<FiniteOperation, NativeOperationPolicy>;
type ContractQueryView<T, Validating extends boolean, P = never> = Validating extends true
  ? ValidationQueryView<T, P>
  : QueryView<T, P>;

type BrandedOperationOptions<Options extends StoreOptions<any> | MutationOptions> = ReturnType<
  typeof queryOptions<Options>
>;

type QueryProgressOf<D> = D extends {
  readonly fetch: (input: any, options: infer Options) => any;
}
  ? Options extends { readonly reportProgress: (value: infer P) => void }
    ? P
    : never
  : never;

interface ResumeQueryCallScope {
  readonly checkedUse: object;
  readonly passive: boolean;
  readonly observationCohort?: PassiveQueryObservationCohort;
  awaitingCall: boolean;
  kind?: "profiled" | "raw";
  calls: number;
  definition?: object;
  registration?: object;
  actualView?: unknown;
}

const resumeQueryCallScopes = new WeakMap<Owner, ResumeQueryCallScope>();

function beginResumeQueryCall(
  owner: Owner,
  definition: object,
  registration: object | undefined,
  kind: "profiled" | "raw",
): ResumeQueryCallScope | undefined {
  const scope = resumeQueryCallScopes.get(owner);

  if (scope === undefined) return undefined;

  if (
    !scope.awaitingCall ||
    scope.calls !== 0 ||
    (kind === "profiled" && registration === undefined) ||
    (kind === "raw" && registration !== undefined)
  )
    throw new TypeError("A checked Data source must make one query call of its actual kind");

  scope.awaitingCall = false;
  scope.calls = 1;
  scope.definition = definition;
  scope.registration = registration;
  scope.kind = kind;

  return scope;
}

function completeResumeQueryCall(owner: Owner, checkedUse: object, actualView: object): void {
  const scope = resumeQueryCallScopes.get(owner);

  if (
    scope === undefined ||
    scope.checkedUse !== checkedUse ||
    scope.calls !== 1 ||
    scope.actualView !== undefined
  )
    throw new TypeError("The Data query call does not match its checked use");

  scope.actualView = actualView;
}

function recordCheckedQueryCall<T>(
  owner: Owner,
  checkedUse: object,
  constructActualCall: () => T,
  passive: boolean,
  observationCohort?: PassiveQueryObservationCohort,
): T {
  owner.assertActive();

  if (observationCohort !== undefined) {
    if (!passive)
      throw new TypeError("A Data observation cohort is only valid for a passive query call");

    assertPassiveQueryObservationCohort(observationCohort, owner);
  }

  if (resumeQueryCallScopes.has(owner))
    throw new TypeError("A checked Data query call is already being prepared for this Owner");

  const scope: ResumeQueryCallScope = {
    checkedUse,
    passive,
    ...(observationCohort === undefined ? {} : { observationCohort }),
    awaitingCall: true,
    calls: 0,
  };

  resumeQueryCallScopes.set(owner, scope);

  try {
    const actualView = constructActualCall();

    if (scope.calls !== 1 || scope.actualView !== actualView)
      throw new TypeError("The generated closure did not make its exact query call");

    const preparation = readActualQueryPreparation(owner, actualView);

    if (
      preparation === undefined ||
      preparation.owner !== owner ||
      preparation.checkedUse !== checkedUse ||
      preparation.kind !== scope.kind ||
      preparation.definition !== scope.definition ||
      preparation.registration !== scope.registration
    )
      throw new TypeError("The returned query view does not match its checked Data use");

    return actualView;
  } finally {
    resumeQueryCallScopes.delete(owner);
  }
}

/**
 * Retain the actual server query call for one compiler checked use.
 * @param owner - Actual server Owner.
 * @param checkedUse - Opaque checked use identity from the compiler.
 * @param constructActualCall - Original generated closure that makes the query call.
 * @returns The identical Hesperia query view returned by that call.
 * @internal
 */
export function recordActualQueryCall<T>(
  owner: Owner,
  checkedUse: object,
  constructActualCall: () => T,
): T {
  return recordCheckedQueryCall(owner, checkedUse, constructActualCall, false);
}

/**
 * Construct the actual new profiled query call for one compiler checked use.
 * @param owner - Actual receiver Owner.
 * @param checkedUse - Opaque checked use identity from the compiler.
 * @param constructActualCall - Original generated closure that makes the query call.
 * @returns The identical Hesperia query view returned by that call.
 * @internal
 */
export function prepareResumeQuery<T>(
  owner: Owner,
  checkedUse: object,
  constructActualCall: () => T,
  observationCohort?: PassiveQueryObservationCohort,
): T {
  return recordCheckedQueryCall(owner, checkedUse, constructActualCall, true, observationCohort);
}

/** One actual Query wrapper issued by a frozen Owner-bound contract API. @internal */
export interface OwnerBoundQueryApiMember {
  readonly owner: Owner;
  readonly graph: Graph;
  readonly definition: object;
  readonly registration: object | undefined;
  readonly apiMember: Function;
  readonly receiver: object;
  readonly nativeMember: ActualQueryCallFacts["member"];
}

const ownerBoundQueryApiMembers = new WeakMap<
  object,
  ReadonlyMap<string, OwnerBoundQueryApiMember>
>();

/** Resolve a direct own-data Query member from its actual frozen Owner-bound API. @internal */
export function resolveOwnerBoundQueryApiMember(
  owner: Owner,
  boundApi: unknown,
  memberName: string,
): OwnerBoundQueryApiMember | undefined {
  if (boundApi === null || typeof boundApi !== "object" || typeof memberName !== "string")
    return undefined;

  const members = ownerBoundQueryApiMembers.get(boundApi);
  const member = members?.get(memberName);

  if (
    member === undefined ||
    member.owner !== owner ||
    member.receiver !== boundApi ||
    !Object.isFrozen(boundApi)
  )
    return undefined;

  const descriptor = Object.getOwnPropertyDescriptor(boundApi, memberName);

  if (
    !descriptor ||
    !("value" in descriptor) ||
    descriptor.value !== member.apiMember ||
    typeof descriptor.value !== "function" ||
    member.registration !==
      nativeQueryRegistration(member.definition as QueryDefinition<any, any, string, any>)
  )
    return undefined;

  return member;
}

export interface OwnerBoundChannelApiMember {
  readonly owner: Owner;
  readonly receiver: object;
  readonly memberName: string;
  readonly apiMember: Function;
  readonly graph: Graph;
  readonly definition: object;
  readonly nativeMember: object;
}

const ownerBoundChannelApiMembers = new WeakMap<
  object,
  ReadonlyMap<string, OwnerBoundChannelApiMember>
>();

export function resolveOwnerBoundChannelApiMember(
  owner: Owner,
  receiver: unknown,
  memberName: string,
): OwnerBoundChannelApiMember | undefined {
  if (!isNonNullObject(receiver) || typeof memberName !== "string") return undefined;
  const member = ownerBoundChannelApiMembers.get(receiver)?.get(memberName);
  const descriptor = Object.getOwnPropertyDescriptor(receiver, memberName);

  if (
    !member ||
    member.owner !== owner ||
    member.receiver !== receiver ||
    !Object.isFrozen(receiver) ||
    !descriptor ||
    !("value" in descriptor) ||
    descriptor.value !== member.apiMember ||
    !registeredChannel(member.definition)
  )
    return undefined;

  return member;
}

export interface ExpectedPassiveChannelCall {
  readonly graph: Graph;
  readonly receiver: object;
  readonly memberName: string;
  readonly nativeMember: object;
  readonly key: string;
  readonly opening: unknown;
}

type PreparedChannel = ReturnType<typeof createChannelView<any, any, any, any>>;

/** A real member result retained by one original checked call. @internal */
export interface ActualChannelPreparation extends PreparedChannel {
  readonly owner: Owner;
  readonly checkedUse: object;
  readonly graph: Graph;
  readonly receiver: object;
  readonly memberName: string;
  readonly nativeMember: object;
}

interface ChannelCallFrame {
  readonly checkedUse: object;
  calls: number;
  result?: ActualChannelPreparation;
  readonly expected?: ExpectedPassiveChannelCall;
}

const currentChannelCalls = new WeakMap<Owner, ChannelCallFrame>();
const actualChannelViews = new WeakMap<object, ActualChannelPreparation>();

/** Record one synchronous member invocation for a checked Channel expression. @internal */
export function recordActualChannelCall<T>(
  owner: Owner,
  checkedUse: object,
  construct: () => T,
  expected?: ExpectedPassiveChannelCall,
): T {
  owner.assertActive();
  const parent = currentChannelCalls.get(owner);
  const frame: ChannelCallFrame = {
    checkedUse,
    calls: 0,
    ...(expected ? { expected: Object.freeze({ ...expected }) } : {}),
  };

  currentChannelCalls.set(owner, frame);

  try {
    const value = construct();

    if (frame.calls !== 1 || frame.result === undefined || frame.result.view !== value)
      throw new TypeError("A checked Channel call must return its own newly issued view");

    actualChannelViews.set(frame.result.view, frame.result);

    return value;
  } finally {
    if (parent === undefined) currentChannelCalls.delete(owner);
    else currentChannelCalls.set(owner, parent);
  }
}

/** Recover the exact Data call for this Owner and declaration use. @internal */
export function readActualChannelPreparation(
  owner: Owner,
  value: unknown,
  checkedUse: object,
): ActualChannelPreparation | undefined {
  if (!isNonNullObject(value)) return undefined;
  const result = actualChannelViews.get(value);

  if (result?.owner !== owner || result.checkedUse !== checkedUse) return undefined;

  return result;
}

type PositionedFeedDefinition = PositionedStreamDefinition<any, any, string, any, any>;
type PositionedFeedSource = PositionedStreamSource<any, any, any, any>;
type PositionedFeedMember = PositionedStreamMember<unknown, unknown, unknown, unknown>;

/** One actual positioned Feed wrapper issued by a frozen Owner-bound contract API. @internal */
export interface OwnerBoundPositionedFeedApiMember {
  readonly owner: Owner;
  readonly graph: Graph;
  readonly definition: PositionedFeedDefinition;
  readonly source: PositionedFeedSource;
  readonly apiMember: Function;
  readonly receiver: object;
  readonly nativeMember: PositionedFeedMember;
}

const ownerBoundPositionedFeedApiMembers = new WeakMap<
  object,
  ReadonlyMap<string, OwnerBoundPositionedFeedApiMember>
>();

/** Resolve one direct own-data positioned Feed member from its actual frozen Owner-bound API. @internal */
export function resolveOwnerBoundPositionedFeedApiMember(
  owner: Owner,
  boundApi: unknown,
  memberName: string,
): OwnerBoundPositionedFeedApiMember | undefined {
  if (boundApi === null || typeof boundApi !== "object" || typeof memberName !== "string")
    return undefined;

  const members = ownerBoundPositionedFeedApiMembers.get(boundApi);
  const member = members?.get(memberName);

  if (
    member === undefined ||
    member.owner !== owner ||
    member.receiver !== boundApi ||
    !Object.isFrozen(boundApi)
  )
    return undefined;

  const descriptor = Object.getOwnPropertyDescriptor(boundApi, memberName);

  if (
    !descriptor ||
    !("value" in descriptor) ||
    descriptor.value !== member.apiMember ||
    typeof descriptor.value !== "function" ||
    typeof member.nativeMember !== "function"
  )
    return undefined;

  return member;
}

export interface ActualFeedCallFacts {
  readonly owner: Owner;
  readonly checkedUse: object;
  readonly graph: Graph;
  readonly declaration: PositionedFeedDefinition;
  readonly member: PositionedFeedMember;
  readonly binding: object | undefined;
  readonly memberOwner: object;
  readonly memberKey: string;
  readonly receiver: unknown;
  readonly args: readonly unknown[];
  readonly input: unknown;
  readonly options: ValueOptions<any> | undefined;
  readonly inputSupplied: boolean;
  readonly optionsSupplied: boolean;
  readonly source: PositionedFeedSource;
  readonly acquireReader: PositionedFeedSource["acquireReader"];
  readonly releaseReader: PositionedFeedSource["releaseReader"];
  readonly resolveEnvironment: () => DataBindingEnvironment;
  readonly environment: DataBindingEnvironment | undefined;
}

export type ActualPositionedFeedClaim = FeedControllerGroupAttachment["claim"];

export interface ActualFeedProjectionController extends FeedControllerGroupProjection {
  readonly checkedUse: object;
}

/** @internal One actual projected Feed call joined to its base use. */
export interface ActualFeedProjectionCallEvidence extends FeedProjectionCallSnapshot {
  readonly baseUse: object;
}

/** @internal Retains the witness only while its actual Owner/controller is live. */
interface ActualFeedProjectionCallRecord {
  readonly baseUse: object;
  readonly use: object;
  readonly receipt: object;
  readonly witness: FeedProjectionCallWitness;
}

export type ActualFeedControllerGroupSnapshot = Omit<
  FeedControllerGroupSnapshot,
  "projections" | "controllers" | "policies"
> & {
  readonly projections: readonly ActualFeedProjectionController[];
  readonly controllers: readonly object[];
  readonly policies: readonly object[];
};

export interface ActualPositionedFeedStage {
  readonly owner: Owner;
  readonly checkedUse: object;
  readonly receipt: object;
  readonly graph: Graph;
  readonly environment: DataBindingEnvironment;
  readonly snapshot: ActualFeedControllerGroupSnapshot;
  readonly source: StreamStore<any>;
  readonly projections: readonly object[];
  readonly checkpoint: ReturnType<typeof capturePositionedStore>;
  readonly resumable: boolean;
  isSuperseded(): boolean;
  isCheckpointCurrent(): boolean;
  recheck(): void;
  beginMetadataRead(): () => void;
  waitForResumable(): Promise<ActualPositionedFeedStage>;
}

export interface ActualFeedPreparation {
  readonly receipt: object;
  readonly view: object;
  readonly checkedUse: object;
  readonly facts: ActualFeedCallFacts & { readonly environment: DataBindingEnvironment };
  readonly baseGroup: ActualFeedControllerGroupSnapshot;
  readonly projectionCalls: readonly ActualFeedProjectionCallEvidence[];
  readonly attachment: FeedControllerGroupAttachment | undefined;
  /** Resolve the retained real member call once and capture its exact Native checkpoint. */
  stage(): ActualPositionedFeedStage;
  /** Invalidate an uncommitted stage and close only its owned projections. */
  discardStage(): void;
  /** Callout-bearing check; invoke before canonical Host population snapshots. */
  recheck(): void;
  attachNativeRestoration(
    claim: ActualPositionedFeedClaim,
    checkpoint: PositionedStoreRestoreSeed<any, any, readonly unknown[]>,
    projectionOrdinals?: readonly number[],
    selectedProjections?: readonly ActualFeedProjectionController[],
  ): void;
}

interface ActualFeedStageWaiter {
  readonly promise: Promise<ActualPositionedFeedStage>;
  cancel(cause: unknown): void;
}

interface ActualFeedPreparationRecord {
  readonly receipt: object;
  readonly owner: Owner;
  readonly view: object;
  readonly facts: ActualFeedCallFacts;
  readonly group: FeedControllerGroupInternal;
  readonly environmentFailure: { readonly cause: unknown } | undefined;
  readonly constructMemberCall: () => unknown;
  readonly projectionCalls: ActualFeedProjectionCallRecord[];
  stageFailure?: unknown;
  stageCheckpoint?: ReturnType<typeof capturePositionedStore>;
  stageResult?: ActualPositionedFeedStage;
  stageWait?: ActualFeedStageWaiter;
  stageWaitReleaseRegistered?: boolean;
  stageState: "unopened" | "preparing" | "staged" | "discarded" | "failed";
}

function actualFeedPreparationWasDiscarded(record: ActualFeedPreparationRecord): boolean {
  return record.stageState === "discarded";
}
interface ActualFeedViewReceipt {
  readonly record: ActualFeedPreparationRecord;
  readonly checkedUse: object | undefined;
}

interface ActualFeedCallFrame {
  readonly checkedUse: object;
  calls: number;
  actualView?: object;
  record?: ActualFeedPreparationRecord;
  readonly projectionCalls: ActualFeedProjectionCallEvidence[];
}

const actualFeedCallFrames = new WeakMap<Owner, ActualFeedCallFrame[]>();
const actualFeedViews = new WeakMap<object, ActualFeedViewReceipt>();

function currentActualFeedCallFrame(owner: Owner): ActualFeedCallFrame | undefined {
  const frames = actualFeedCallFrames.get(owner);

  return frames?.[frames.length - 1];
}

function recordActualFeedBaseCall(owner: Owner, record: ActualFeedPreparationRecord): void {
  const frame = currentActualFeedCallFrame(owner);

  if (frame === undefined || frame.checkedUse !== record.facts.checkedUse || frame.calls !== 0)
    throw new TypeError("The Data positioned Feed call does not match its checked use");

  frame.calls = 1;
  frame.actualView = record.view;
  frame.record = record;
  actualFeedViews.set(record.view, { record, checkedUse: frame.checkedUse });
}

function recordActualFeedProjectionCall(
  owner: Owner,
  record: ActualFeedPreparationRecord,
  projection: FeedControllerGroupProjection,
): void {
  const frame = currentActualFeedCallFrame(owner);
  const use = projection.checkedUse;

  actualFeedViews.set(projection.view, { record, checkedUse: use });

  if (frame === undefined) return;

  if (use !== frame.checkedUse || frame.calls !== 0)
    throw new TypeError("The Data Feed projection does not match its checked use");

  const snapshot = projection.projectCall?.snapshot();

  if (
    snapshot &&
    snapshot.owner === owner &&
    snapshot.use === use &&
    snapshot.baseView === record.view &&
    snapshot.view === projection.view &&
    snapshot.controller === projection.controller &&
    snapshot.groupIdentity === record.group.identity &&
    snapshot.policy === projection.policy &&
    snapshot.args.length > 0 &&
    snapshot.args[0] === snapshot.policy
  ) {
    const evidence: ActualFeedProjectionCallEvidence = Object.freeze({
      ...snapshot,
      baseUse: record.facts.checkedUse,
    });

    frame.projectionCalls.push(evidence);
    record.projectionCalls.push({
      baseUse: record.facts.checkedUse,
      use,
      receipt: snapshot.receipt,
      witness: projection.projectCall!,
    });
  }

  frame.calls = 1;
  frame.actualView = projection.view;
  frame.record = record;
}

/**
 * Retain one actual positioned Data member or Feed.project call while its
 * compiler-authored thunk runs. Nested calls keep their own use identities.
 * @param owner - Actual Owner constructing the Data Feed.
 * @param use - Exact compiler checked use for this Data member or projection.
 * @param construct - Original call expression, evaluated once.
 * @returns The identical Feed or projection returned by the original call.
 * @internal
 */
export function recordActualFeedCall<T>(owner: Owner, use: object, construct: () => T): T {
  owner.assertActive();

  if (use === null || (typeof use !== "object" && typeof use !== "function"))
    throw new TypeError("A positioned Data Feed call requires its compiler use identity");

  const frames = actualFeedCallFrames.get(owner) ?? [];
  const frame: ActualFeedCallFrame = { checkedUse: use, calls: 0, projectionCalls: [] };

  frames.push(frame);
  actualFeedCallFrames.set(owner, frames);

  try {
    const actualView = construct();
    const receipt =
      frame.actualView === undefined ? undefined : actualFeedViews.get(frame.actualView);

    if (
      frame.calls !== 1 ||
      frame.actualView !== actualView ||
      frame.record === undefined ||
      receipt === undefined ||
      receipt.record !== frame.record ||
      receipt.checkedUse !== use
    )
      throw new TypeError("The generated closure did not make its exact positioned Feed call");

    return actualView;
  } finally {
    frames.pop();

    if (frames.length === 0) actualFeedCallFrames.delete(owner);
  }
}

/**
 * Read a non-callout snapshot from private Feed receipts and current controller fields.
 * This does not invoke the environment resolver, acquire a reader, or open a source.
 * @param owner - Actual Data Owner.
 * @param value - Exact Feed or FeedProjection returned by the captured call.
 * @param use - Optional compiler checked-use identity.
 * @returns The source and controller group for this actual call, or undefined.
 * @internal
 */
export function readActualFeedPreparation(
  owner: Owner,
  value: unknown,
  use?: object,
): ActualFeedPreparation | undefined {
  if (value === null || (typeof value !== "object" && typeof value !== "function"))
    return undefined;

  const view = value as object;
  const viewReceipt = actualFeedViews.get(view);

  if (
    viewReceipt === undefined ||
    viewReceipt.record.owner !== owner ||
    viewReceipt.checkedUse === undefined ||
    (use !== undefined && viewReceipt.checkedUse !== use)
  )
    return undefined;

  const record = viewReceipt.record;

  if (record.environmentFailure !== undefined) throw record.environmentFailure.cause;
  if (record.facts.environment === undefined) return undefined;

  const projectionCalls = (): readonly ActualFeedProjectionCallEvidence[] => {
    const currentGroup = snapshotGroup();
    const evidence: ActualFeedProjectionCallEvidence[] = [];

    for (const call of record.projectionCalls) {
      const snapshot = call.witness.snapshot();

      if (
        !snapshot ||
        snapshot.receipt !== call.receipt ||
        snapshot.use !== call.use ||
        snapshot.owner !== owner ||
        snapshot.baseView !== currentGroup.baseView ||
        snapshot.projectMember !== currentGroup.projectMember ||
        snapshot.groupIdentity !== currentGroup.identity
      )
        continue;

      const projection = currentGroup.projections.find(
        (entry) => entry.checkedUse === call.use && entry.view === snapshot.view,
      );

      if (
        !projection ||
        projection.controller !== snapshot.controller ||
        projection.projectCall !== call.witness ||
        projection.policy !== snapshot.policy ||
        projection.backingProjection !== snapshot.backingProjection
      )
        continue;

      evidence.push(Object.freeze({ ...snapshot, baseUse: call.baseUse }));
    }

    return Object.freeze(evidence);
  };

  const snapshotGroup = (): ActualFeedControllerGroupSnapshot => {
    const groupSnapshot = record.group.snapshot();
    const requiredProjections = Object.freeze(
      groupSnapshot.projections.filter(
        (projection): projection is ActualFeedProjectionController =>
          projection.checkedUse !== undefined,
      ),
    );

    return Object.freeze({
      ...groupSnapshot,
      projections: requiredProjections,
      controllers: Object.freeze([
        groupSnapshot.baseController,
        ...requiredProjections.map((projection) => projection.controller),
      ]),
      policies: Object.freeze(requiredProjections.map((projection) => projection.policy)),
      recheck: groupSnapshot.recheck,
    });
  };
  let baseGroup = snapshotGroup();

  let expectedAttachment = record.group.attachment;
  const expectedUse = viewReceipt.checkedUse;
  const facts = record.facts as ActualFeedCallFacts & {
    readonly environment: DataBindingEnvironment;
  };

  const assertCurrent = (allowStaleStageCheckpoint = false): void => {
    owner.assertActive();

    if (
      actualFeedViews.get(view) !== viewReceipt ||
      viewReceipt.record !== record ||
      viewReceipt.checkedUse !== expectedUse
    )
      throw new RenderFault("feed-source-expired", "The actual Data Feed receipt changed");

    if (facts.resolveEnvironment() !== facts.environment)
      throw new RenderFault("feed-source-expired", "The actual Data environment changed");

    const memberDescriptor = Object.getOwnPropertyDescriptor(facts.memberOwner, facts.memberKey);

    if (
      !memberDescriptor ||
      !("value" in memberDescriptor) ||
      memberDescriptor.value !== facts.member ||
      facts.declaration.source !== facts.source ||
      facts.source.acquireReader !== facts.acquireReader ||
      facts.source.releaseReader !== facts.releaseReader
    )
      throw new RenderFault(
        "feed-source-expired",
        "The actual positioned Feed declaration changed",
      );

    if (allowStaleStageCheckpoint) baseGroup.recheckIdentity();
    else baseGroup.recheck();

    const attachment = record.group.attachment;

    if (attachment !== expectedAttachment)
      throw new RenderFault("feed-source-expired", "The actual Native Feed attachment changed");

    if (attachment !== undefined) {
      const attachedGroup = record.group.snapshot();

      attachedGroup.recheck();

      if (
        attachment.claim.restoration !== attachment.restoration ||
        attachment.claim.store !== attachment.restoration.source ||
        attachment.checkpoint !== expectedAttachment?.checkpoint ||
        attachedGroup.backingSource !== attachment.restoration.source ||
        attachment.restoration.projections.length < attachment.projectionOrdinals.length ||
        attachment.projectionControllers.length !== attachment.projectionOrdinals.length
      )
        throw new RenderFault("feed-source-expired", "The actual Native Feed restoration changed");

      for (let index = 0; index < attachment.projectionControllers.length; index += 1) {
        const controller = attachment.projectionControllers[index];
        const projection = attachedGroup.projections.find(
          (candidate) => candidate.controller === controller,
        );
        const ordinal = attachment.projectionOrdinals[index];

        if (
          controller === undefined ||
          projection === undefined ||
          ordinal === undefined ||
          attachment.restoration.projections[ordinal] !== projection.backingProjection
        )
          throw new RenderFault("feed-source-expired", "The actual Native Feed projection changed");
      }
    }
  };

  const assertStageIdentity = (
    stageResult: ActualPositionedFeedStage,
    allowStaleStageCheckpoint = false,
  ): void => {
    const currentStage = record.stageResult;

    if (
      record.stageState !== "staged" ||
      currentStage !== stageResult ||
      currentStage.owner !== owner ||
      currentStage.checkedUse !== expectedUse ||
      currentStage.receipt !== record.receipt ||
      currentStage.graph !== facts.graph ||
      currentStage.environment !== facts.environment ||
      currentStage.checkpoint !== record.stageCheckpoint ||
      currentStage.snapshot !== baseGroup ||
      currentStage.snapshot.backingSource !== currentStage.source ||
      currentStage.snapshot.projections.length !== currentStage.projections.length ||
      currentStage.snapshot.projections.some(
        (projection, index) => projection.backingProjection !== currentStage.projections[index],
      )
    )
      throw new RenderFault("feed-source-expired", "The positioned Feed stage receipt changed");

    if (record.group.stageState !== "staged")
      throw new RenderFault("feed-source-expired", "The positioned Feed stage is no longer active");

    assertCurrent(allowStaleStageCheckpoint);

    if (
      record.stageState !== "staged" ||
      record.stageResult !== stageResult ||
      record.stageCheckpoint !== stageResult.checkpoint ||
      record.group.stageState !== "staged"
    )
      throw new RenderFault(
        "feed-source-expired",
        "The positioned Feed stage changed during recheck",
      );
  };

  const assertStageCurrent = (stageResult: ActualPositionedFeedStage): void => {
    assertStageIdentity(stageResult);

    if (!isPositionedStoreCheckpointCurrent(stageResult.checkpoint))
      throw new RenderFault("feed-source-expired", "The actual positioned Feed checkpoint changed");
  };

  const assertStageWaitOpen = (stageResult: ActualPositionedFeedStage): void => {
    assertStageIdentity(stageResult, true);

    if (owner.isCommitted())
      throw new RenderFault(
        "feed-source-expired",
        "The positioned Feed Owner committed before readiness",
      );
  };

  const makeStageResult = (
    checkpoint: ReturnType<typeof capturePositionedStore>,
    source: StreamStore<any>,
    projections: readonly object[],
  ): ActualPositionedFeedStage => {
    record.stageCheckpoint = checkpoint;
    let issuedStage: ActualPositionedFeedStage | undefined;
    const stageResult = Object.freeze({
      snapshot: baseGroup,
      source,
      projections,
      checkpoint,
      owner,
      checkedUse: expectedUse,
      receipt: record.receipt,
      graph: facts.graph,
      environment: facts.environment,
      resumable: checkpoint.resumable,
      isSuperseded: () => issuedStage === undefined || record.stageResult !== issuedStage,
      isCheckpointCurrent: () =>
        issuedStage !== undefined &&
        record.stageResult === issuedStage &&
        record.stageCheckpoint === checkpoint &&
        isPositionedStoreCheckpointCurrent(checkpoint),
      recheck: () => {
        if (issuedStage === undefined)
          throw new RenderFault("feed-source-expired", "The positioned Feed stage receipt changed");

        assertStageCurrent(issuedStage);
      },
      beginMetadataRead: () => {
        if (issuedStage === undefined)
          throw new RenderFault("feed-source-expired", "The positioned Feed stage receipt changed");

        assertStageCurrent(issuedStage);
        return record.group.beginMetadataRead(baseGroup.stageIdentity, source);
      },
      waitForResumable: () => waitForResumableStage(),
    });

    issuedStage = stageResult;
    record.stageResult = stageResult;

    return stageResult;
  };

  const refreshStage = (stageResult: ActualPositionedFeedStage): ActualPositionedFeedStage => {
    assertStageWaitOpen(stageResult);
    const prior = stageResult.checkpoint;
    const refreshed = capturePositionedStore(
      stageResult.source as Parameters<typeof capturePositionedStore>[0],
      stageResult.projections as Parameters<typeof capturePositionedStore>[1],
    );

    if (
      refreshed.sourceIdentity !== prior.sourceIdentity ||
      refreshed.sessionIdentity !== prior.sessionIdentity
    )
      throw new RenderFault("feed-source-expired", "The actual positioned Feed session changed");

    return makeStageResult(refreshed, stageResult.source, stageResult.projections);
  };

  function waitForResumableStage(): Promise<ActualPositionedFeedStage> {
    if (record.stageWait !== undefined) return record.stageWait.promise;
    if (record.stageState === "failed") return Promise.reject(record.stageFailure);

    const initialStage = record.stageResult;

    if (record.stageState !== "staged" || initialStage === undefined)
      return Promise.reject(
        new RenderFault("feed-source-expired", "The actual positioned Feed stage is not active"),
      );

    let resolveWait!: (stage: ActualPositionedFeedStage) => void;
    let rejectWait!: (cause: unknown) => void;
    const promise = new Promise<ActualPositionedFeedStage>((resolve, reject) => {
      resolveWait = resolve;
      rejectWait = reject;
    });

    type Outcome =
      | { readonly kind: "resolved"; readonly stage: ActualPositionedFeedStage }
      | { readonly kind: "rejected"; readonly cause: unknown };
    type NoticeSlot = {
      registering: boolean;
      stopRequested: boolean;
      stopped: boolean;
      unsubscribe?: () => void;
      readonly notices: PositionedStoreCaptureNotice[];
      stop(): void;
    };
    let settled = false;
    let pendingOutcome: Outcome | undefined;
    let hasPendingOutcome = false;
    let activeSubscription: NoticeSlot | undefined;
    let waiter: ActualFeedStageWaiter | undefined;

    const complete = (outcome: Outcome): void => {
      if (settled) return;
      const slot = activeSubscription;

      activeSubscription = undefined;
      let cleanupFailure: { readonly cause: unknown } | undefined;

      try {
        slot?.stop();
      } catch (cause) {
        cleanupFailure = { cause };
      }

      settled = true;

      if (record.stageWait === waiter) record.stageWait = undefined;

      if (cleanupFailure !== undefined) {
        const cause =
          outcome.kind === "rejected"
            ? new AggregateError(
                [outcome.cause, cleanupFailure.cause],
                "Positioned Feed readiness failed during unsubscribe",
                { cause: outcome.cause },
              )
            : cleanupFailure.cause;

        rejectWait(cause);
      } else if (outcome.kind === "resolved") resolveWait(outcome.stage);
      else rejectWait(outcome.cause);
    };

    const finish = (outcome: Outcome): void => {
      if (settled) return;

      if (activeSubscription?.registering === true) {
        if (!hasPendingOutcome) {
          pendingOutcome = outcome;
          hasPendingOutcome = true;
        }

        activeSubscription.stop();

        return;
      }

      complete(outcome);
    };

    waiter = Object.freeze({
      promise,
      cancel: (cause: unknown): void => finish({ kind: "rejected", cause }),
    });
    record.stageWait = waiter;

    if (!record.stageWaitReleaseRegistered) {
      record.stageWaitReleaseRegistered = true;

      try {
        owner.onRelease(discardStage);
      } catch (cause) {
        finish({ kind: "rejected", cause });

        return promise;
      }
    }

    const processNotice = (
      stageResult: ActualPositionedFeedStage,
      notice: PositionedStoreCaptureNotice,
      slot: NoticeSlot,
    ): void => {
      if (settled || activeSubscription !== slot || slot.stopped) return;

      if (notice.kind === "failed") {
        finish({ kind: "rejected", cause: notice.cause });

        return;
      }

      if (notice.kind === "closed" || notice.kind === "invalidated") {
        finish({
          kind: "rejected",
          cause: new RenderFault(
            "feed-source-expired",
            notice.kind === "closed"
              ? "The actual positioned Feed source closed before readiness"
              : "The actual positioned Feed checkpoint was invalidated",
          ),
        });

        return;
      }

      try {
        assertStageWaitOpen(stageResult);

        if (isPositionedStoreCheckpointCurrent(stageResult.checkpoint)) return;

        const refreshed = refreshStage(stageResult);

        if (
          isPositionedStoreCheckpointCurrent(refreshed.checkpoint) &&
          refreshed.checkpoint.resumable
        ) {
          assertStageCurrent(refreshed);
          assertStageWaitOpen(refreshed);
          finish({ kind: "resolved", stage: refreshed });

          return;
        }

        if (activeSubscription === slot) activeSubscription = undefined;
        slot.stop();
        arm(refreshed);
      } catch (cause) {
        finish({ kind: "rejected", cause });
      }
    };

    const subscribeToStage = (
      stageResult: ActualPositionedFeedStage,
      readable: ReturnType<typeof observePositionedStoreCaptureState>,
    ): void => {
      if (settled) return;
      const slot: NoticeSlot = {
        registering: true,
        stopRequested: false,
        stopped: false,
        notices: [],
        stop(): void {
          if (slot.stopped) return;

          if (slot.unsubscribe === undefined) {
            slot.stopRequested = true;

            return;
          }

          slot.stopped = true;
          const unsubscribe = slot.unsubscribe;

          slot.unsubscribe = undefined;
          unsubscribe();
        },
      };

      activeSubscription = slot;

      try {
        const unsubscribe = subscribe(readable, (notice) => {
          if (settled || activeSubscription !== slot || slot.stopped) return;

          if (slot.registering) {
            slot.notices.push(notice);

            return;
          }

          processNotice(stageResult, notice, slot);
        });

        slot.unsubscribe = unsubscribe;
        slot.registering = false;

        if (hasPendingOutcome) {
          const outcome = pendingOutcome!;

          pendingOutcome = undefined;
          hasPendingOutcome = false;
          complete(outcome);

          return;
        }

        if (slot.stopRequested) {
          if (activeSubscription === slot) activeSubscription = undefined;

          try {
            slot.stop();
          } catch (cause) {
            finish({ kind: "rejected", cause });
          }

          return;
        }

        while (slot.notices.length > 0 && activeSubscription === slot && !settled) {
          const notice = slot.notices.shift()!;

          processNotice(stageResult, notice, slot);
        }
      } catch (cause) {
        slot.registering = false;
        if (activeSubscription === slot) activeSubscription = undefined;

        if (hasPendingOutcome) {
          const outcome = pendingOutcome!;

          pendingOutcome = undefined;
          hasPendingOutcome = false;
          complete(outcome);
        } else finish({ kind: "rejected", cause });
      }
    };

    const arm = (requestedStage: ActualPositionedFeedStage): void => {
      if (settled) return;

      try {
        const stageResult = requestedStage;

        assertStageWaitOpen(stageResult);

        if (
          isPositionedStoreCheckpointCurrent(stageResult.checkpoint) &&
          stageResult.checkpoint.resumable
        ) {
          assertStageCurrent(stageResult);
          assertStageWaitOpen(stageResult);

          if (isPositionedStoreCheckpointCurrent(stageResult.checkpoint)) {
            finish({ kind: "resolved", stage: stageResult });

            return;
          }
        }

        // Register this authenticated cut first so sticky failure survives later graph disposal.
        const readable = observePositionedStoreCaptureState(stageResult.checkpoint);

        if (settled) return;

        subscribeToStage(stageResult, readable);
      } catch (cause) {
        finish({ kind: "rejected", cause });
      }
    };

    arm(initialStage);

    return promise;
  }

  const stage = (): ActualPositionedFeedStage => {
    if (record.stageState === "failed") throw record.stageFailure;

    if (record.stageState === "staged") {
      const stageResult = record.stageResult;

      if (record.group.stageState !== "staged" || stageResult === undefined)
        throw new RenderFault("feed-source-expired", "The actual Feed stage changed");

      assertStageCurrent(stageResult);
      return stageResult;
    }

    if (record.stageState !== "unopened" || record.group.attachment !== undefined)
      throw new RenderFault("feed-source-expired", "The actual Feed stage cannot be opened");

    record.stageState = "preparing";
    let stageOpened = false;

    try {
      record.group.beginStage();
      stageOpened = true;
      assertCurrent();

      if (
        record.stageState !== "preparing" ||
        record.group.stageState !== "pending" ||
        owner.isCommitted() ||
        record.group.attachment !== undefined
      )
        throw new RenderFault(
          "feed-source-expired",
          "The actual Feed stage was discarded before member invocation",
        );

      const candidate = record.constructMemberCall() as StreamStore<any>;

      if (record.stageState !== "preparing" || owner.isCommitted())
        throw new RenderFault(
          "feed-source-expired",
          "The actual Feed stage was discarded or Owner committed while preparing",
        );

      if (!isNonNullObject(candidate))
        throw new TypeError("Positioned Feed member must return an Aeolia StreamStore");

      record.group.stageSource(candidate);
      baseGroup = snapshotGroup();
      baseGroup.recheck();
      const sourceStore = baseGroup.backingSource;
      const projections = Object.freeze(
        baseGroup.projections.map((projection) => projection.backingProjection as object),
      );

      if (sourceStore !== candidate || projections.some((projection) => projection === undefined))
        throw new RenderFault(
          "feed-source-expired",
          "The actual Feed stage is missing its Store or projection",
        );

      const checkpoint = capturePositionedStore(
        sourceStore as Parameters<typeof capturePositionedStore>[0],
        projections as Parameters<typeof capturePositionedStore>[1],
      );

      record.group.setStageCurrentness(() => {
        const currentCheckpoint = record.stageCheckpoint;

        return (
          currentCheckpoint !== undefined && isPositionedStoreCheckpointCurrent(currentCheckpoint)
        );
      });

      if (record.stageState !== "preparing")
        throw new RenderFault(
          "feed-source-expired",
          "The actual Feed stage was discarded while capturing",
        );

      record.stageState = "staged";
      const stageResult = makeStageResult(checkpoint, sourceStore as StreamStore<any>, projections);

      record.group.setStageCommitValidation(() => {
        const currentStage = record.stageResult;

        try {
          if (currentStage === undefined)
            throw new RenderFault(
              "feed-source-expired",
              "The positioned Feed stage receipt changed",
            );

          assertStageCurrent(currentStage);

          if (!currentStage.resumable || !currentStage.checkpoint.resumable)
            throw new RenderFault(
              "feed-source-expired",
              "The positioned Feed checkpoint is not resumable",
            );
        } catch (error) {
          record.stageWait?.cancel(error);
          throw error;
        }
      });
      assertStageIdentity(stageResult, true);
      record.group.finishStageOpening();
      return stageResult;
    } catch (error) {
      let cleanupError: unknown;

      if (stageOpened) {
        try {
          record.group.discardStage();
        } catch (cleanup) {
          cleanupError = cleanup;
        }
      }

      const failure =
        cleanupError === undefined
          ? error
          : new AggregateError(
              [error, cleanupError],
              "Positioned Feed stage failed during cleanup",
              {
                cause: error,
              },
            );

      if (!actualFeedPreparationWasDiscarded(record)) {
        record.stageState = "failed";
        record.stageFailure = failure;
      }

      throw failure;
    }
  };

  const discardStage = (): void => {
    if (["unopened", "preparing", "staged"].includes(record.stageState)) {
      record.stageState = "discarded";
      record.stageWait?.cancel(
        new RenderFault("feed-source-expired", "The positioned Feed stage was discarded"),
      );
      record.group.discardStage();
    }
  };

  return Object.freeze({
    receipt: record.receipt,
    view,
    checkedUse: expectedUse,
    facts,
    get baseGroup() {
      return baseGroup;
    },
    get projectionCalls() {
      return projectionCalls();
    },
    get attachment() {
      return record.group.attachment;
    },
    stage,
    discardStage,
    recheck: () => assertCurrent(),
    attachNativeRestoration(
      claim: ActualPositionedFeedClaim,
      checkpoint: PositionedStoreRestoreSeed<any, any, readonly unknown[]>,
      projectionOrdinals?: readonly number[],
      selectedProjections?: readonly ActualFeedProjectionController[],
    ): void {
      assertCurrent();

      if (expectedAttachment !== undefined)
        throw new TypeError("The actual Feed group already owns a Native claim");

      const requestedProjections = selectedProjections ?? baseGroup.projections;
      const requestedProjectionSet = new Set(requestedProjections);
      const actualProjections = baseGroup.projections.filter((projection) =>
        requestedProjectionSet.has(projection),
      );

      if (
        actualProjections.length !== requestedProjections.length ||
        actualProjections.some((projection, index) => projection !== requestedProjections[index])
      )
        throw new TypeError("The Native Feed projection selection is not an ordered actual subset");

      const projectionControllers = Object.freeze(
        actualProjections.map((projection) => projection.controller),
      );

      record.group.attachNativeRestoration(
        claim,
        checkpoint,
        projectionOrdinals,
        projectionControllers,
      );

      expectedAttachment = record.group.attachment;

      if (
        expectedAttachment === undefined ||
        expectedAttachment.claim !== claim ||
        expectedAttachment.restoration !== claim.restoration ||
        expectedAttachment.checkpoint !== checkpoint ||
        expectedAttachment.projectionControllers.length !== projectionControllers.length ||
        expectedAttachment.projectionControllers.some(
          (controller, index) => controller !== projectionControllers[index],
        )
      )
        throw new TypeError("The actual Native claim was not attached to this Feed group");

      assertCurrent();
    },
  });
}
function isPositionedStreamDefinition(value: unknown): value is PositionedFeedDefinition {
  return isNonNullObject(value) && (value as { kind?: unknown }).kind === "positioned-stream";
}

function actualPositionedStreamSource(
  declaration: PositionedFeedDefinition,
  property: string,
): PositionedFeedSource {
  const sourceDescriptor: TypedPropertyDescriptor<PositionedFeedSource> | undefined =
    Object.getOwnPropertyDescriptor(declaration, "source");

  if (
    sourceDescriptor === undefined ||
    !("value" in sourceDescriptor) ||
    !isNonNullObject(sourceDescriptor.value)
  )
    throw malformedMember(property);

  return sourceDescriptor.value;
}

/**
 * Owner-bound mutation controller returned by an adapted contract member.
 *
 * Construction is dormant. The mutation payload and optional Aeolia
 * cancellation/optimistic options are supplied to each invocation, so one
 * controller can be reused for multiple independent submissions.
 */
export type MutationTask<Input, Output> = Omit<Task<Input, Output>, "run"> & {
  /**
   * Start a mutation, immediately cancelling this controller's previous run.
   * @param input - Payload for this invocation, passed to the Aeolia mutation.
   * @param options - Per-invocation Aeolia cancellation and optimistic options.
   * @returns A cancellable handle that resolves this invocation's result or rejects
   * its failure/cancellation. Superseded results cannot replace controller state.
   * A graph reset cancels a pending invocation and keeps the last successful
   * value visible until this controller starts another run.
   * @throws A rendering fault if called in a component body or after teardown starts.
   */
  readonly run: ((input: Input, options?: MutationOptions) => TaskRun<Output>) &
    ([Input] extends [void | undefined]
      ? (() => TaskRun<Output>) &
          ((
            options: BrandedOperationOptions<MutationOptions>,
            overrides?: MutationOptions,
          ) => TaskRun<Output>)
      : {});
};

interface MutationInvocation {
  readonly sequence: number;
  readonly version: number;
  readonly context: Owner["context"];
  handle?: TaskRun<unknown>;
  resetReason?: unknown;
  finished?: boolean;
}

type NativeProfileQueryView<Raw, Completed, Progress, Mode> = Mode extends "derived"
  ? DerivedQueryView<Raw, Completed, Progress>
  : ValidationQueryView<Completed, Progress>;

/** Map an Aeolia contract declaration to Hesperia's owner-bound member shape. */
export type HesperiaMember<D, Validating extends boolean = false> =
  D extends QueryDefinition<infer I, infer T, any, any>
    ? D extends NativeQueryProfile<infer Raw, infer Completed, any, infer Mode>
      ? ((
          input: Raw,
          options?: StoreOptions<Mode extends "derived" ? T : Completed>,
        ) => NativeProfileQueryView<T, Completed, QueryProgressOf<D>, Mode>) &
          ([Raw] extends [void | undefined]
            ? (() => NativeProfileQueryView<T, Completed, QueryProgressOf<D>, Mode>) &
                ((
                  options: BrandedOperationOptions<
                    StoreOptions<Mode extends "derived" ? T : Completed>
                  >,
                  overrides?: StoreOptions<Mode extends "derived" ? T : Completed>,
                ) => NativeProfileQueryView<T, Completed, QueryProgressOf<D>, Mode>)
            : {})
      : ((
          input: I,
          options?: StoreOptions<T>,
        ) => ContractQueryView<T, Validating, QueryProgressOf<D>>) &
          ([I] extends [void | undefined]
            ? (() => ContractQueryView<T, Validating, QueryProgressOf<D>>) &
                ((
                  options: BrandedOperationOptions<StoreOptions<T>>,
                  overrides?: StoreOptions<T>,
                ) => ContractQueryView<T, Validating, QueryProgressOf<D>>)
            : {})
    : D extends MutationDefinition<infer I, infer R>
      ? () => MutationTask<I, R>
      : D extends ChannelDeclaration<infer Opening, infer Incoming, infer Message, infer Result>
        ? ((opening: Opening) => ChannelView<Incoming, Message, Result>) &
            ([Opening] extends [void | undefined]
              ? () => ChannelView<Incoming, Message, Result>
              : {})
        : D extends
              | StreamDefinition<infer I, infer T, any>
              | PositionedStreamDefinition<infer I, infer T, any, any, any>
          ? (input: I, options?: ValueOptions<T>) => Feed<T>
          : D extends StoreDefinition<infer T, any>
            ? () => Cell<T>
            : D extends OperationTree
              ? { readonly [K in keyof D]: HesperiaMember<D[K], Validating> }
              : never;

/** Hesperia's owner-bound projection of an Aeolia contract tree. */
export type HesperiaContractApi<C extends Contract, Validating extends boolean = false> =
  C extends Contract<infer T>
    ? { readonly [K in keyof T]: HesperiaMember<T[K], Validating> }
    : never;

function snapshotQueryOptions(
  options: unknown,
  assertAuthority: () => void,
): StoreOptions<unknown> | undefined {
  if (options === undefined) return undefined;
  if (!isNonArrayObject(options)) throw new TypeError("Invalid query options.");

  const snapshot: StoreOptions<unknown> = Object.create(null);
  const keys = ["abortSignal", "initial", "equals", "snapshot", "revalidateAfterMs"] as const;

  for (const key of keys) {
    if (key === "initial") {
      // Only an own initial value, including undefined, seeds the Store.
      const supplied = Object.hasOwn(options, key);

      assertAuthority();
      if (!supplied) continue;
    }

    const value: unknown = Reflect.get(options, key);

    assertAuthority();

    if (key === "initial" || value !== undefined)
      Object.defineProperty(snapshot, key, { value, enumerable: true });
  }

  return snapshot;
}

/**
 * Adapt the public Aeolia graph API to Hesperia's owner-bound data handles.
 *
 * The contract is passed explicitly because Aeolia's public `Graph` deliberately
 * exposes no declaration-tree introspection. Query members are materialized when
 * called, stream and channel members remain dormant until owner commit, and
 * mutation members return task controllers whose invocation is the first point
 * that dispatches the underlying Aeolia mutation.
 */
export function createContractApi<C extends Contract>(
  owner: Owner,
  graph: Graph<C>,
  contract: C,
): HesperiaContractApi<C>;

export function createContractApi<C extends Contract>(
  owner: Owner,
  graph: Graph<C>,
  contract: C,
  policies: OperationPolicies,
): HesperiaContractApi<C, true>;

export function createContractApi<C extends Contract>(
  owner: Owner,
  graph: Graph<C>,
  contract: C,
  policies: OperationPolicies | undefined,
  resolveEnvironment: () => DataBindingEnvironment,
): HesperiaContractApi<C>;

export function createContractApi<C extends Contract>(
  owner: Owner,
  graph: Graph<C>,
  contract: C,
  policies?: OperationPolicies,
  resolveEnvironment: () => DataBindingEnvironment = () =>
    currentDataBindingEnvironment(owner.context),
): HesperiaContractApi<C> {
  owner.assertActive();

  const rawApi = graph.api as ContractApi<C>;

  return buildTree(
    owner,
    graph,
    rawApi,
    contract.operations,
    policies,
    resolveEnvironment,
  ) as HesperiaContractApi<C>;
}

type InputProjection = (input: unknown) => unknown;
type CallProjection = {
  readonly projectCall: (
    input: unknown,
    options: unknown,
    assertCurrent: () => void,
  ) => { readonly input: unknown; readonly options: unknown };
};
type OperationProjection = InputProjection | CallProjection;
type OperationBindings = Map<string, (projection: OperationProjection) => unknown>;
type QueryArguments = [input?: unknown, options?: StoreOptions<unknown>];

export type BindOperation = (operation: string, mapInput: InputProjection) => unknown;
export type BindPolicyOperation = (operation: string, projection: OperationProjection) => unknown;

function projectPolicyCall(
  projection: OperationProjection,
  input: unknown,
  options: unknown,
  assertCurrent: () => void,
): { input: unknown; options: unknown } {
  if (typeof projection === "function") {
    const projectedInput = projection(input);

    assertCurrent();

    return { input: projectedInput, options };
  }

  const projected = projection.projectCall(input, options, assertCurrent);

  assertCurrent();

  const projectedOptions = projected.options;

  assertCurrent();

  const projectedInput = projected.input;

  assertCurrent();

  return { input: projectedInput, options: projectedOptions };
}

type ProviderDeclaration =
  | QueryDefinition<unknown, unknown, string, any>
  | MutationDefinition<unknown, unknown>;

interface ProviderOperations {
  readonly source: object;
  readonly declarations: ReadonlyMap<string, ProviderDeclaration>;
}

/** Validate the complete flat table before any operation-only projector runs. @internal */
export function captureProviderOperations(
  graph: Graph,
  contract: Contract,
): ProviderOperations | undefined {
  const operations = Object.getOwnPropertyDescriptor(contract, "operations");
  const api = Object.getOwnPropertyDescriptor(graph, "api");
  const declarations: unknown = operations?.value;
  const source: unknown = api?.value;

  if (
    !operations ||
    operations.configurable ||
    operations.writable ||
    !api ||
    !isNonNullObject(source) ||
    !Object.isFrozen(source) ||
    !isNonNullObject(declarations) ||
    Object.getPrototypeOf(declarations) !== null ||
    !Object.isFrozen(declarations)
  )
    return undefined;

  const members = new Map<string, ProviderDeclaration>();

  for (const name of Reflect.ownKeys(declarations)) {
    if (typeof name !== "string") return undefined;

    const entry = Object.getOwnPropertyDescriptor(declarations, name);
    const definition: unknown = entry?.value;

    if (
      !entry?.enumerable ||
      typeof Object.getOwnPropertyDescriptor(source, name)?.value !== "function" ||
      !isNonNullObject(definition) ||
      !Object.isFrozen(definition) ||
      typeof Object.getOwnPropertyDescriptor(definition, "kind")?.value !== "string" ||
      registeredChannel(definition) ||
      (!isMutationDefinition(definition) &&
        !(isQueryDefinition(definition) && !nativeQueryRegistration(definition)))
    )
      return undefined;

    members.set(name, definition);
  }

  if (Object.getOwnPropertyDescriptor(graph, "api")?.value !== source) return undefined;

  return { source, declarations: members };
}

/** Bind a provider's route projection to members captured on this Owner's API. @internal */
export function createProviderBinding(
  owner: Owner,
  graph: Graph,
  contract: Contract,
  resolveEnvironment: () => DataBindingEnvironment,
  admitted?: ProviderOperations,
  requestSignal?: AbortSignal,
  policies?: OperationPolicies,
) {
  owner.assertActive();
  const operations: OperationBindings = new Map();
  const source = admitted?.source ?? graph.api;
  const assertRouteOpen = (): void => {
    if (
      requestSignal?.aborted ||
      !graph.active ||
      Object.getOwnPropertyDescriptor(graph, "api")?.value !== source
    )
      throw new TypeError("Expected a live ordinary route operation");
  };
  const members = createMemberBinder(
    owner,
    graph,
    source,
    policies,
    resolveEnvironment,
    operations,
    admitted ? assertRouteOpen : undefined,
  );
  const bound = admitted ? Object.freeze({}) : members.all(contract.operations);

  if (admitted) owner.onRelease(() => operations.clear());

  const bindOperation: BindPolicyOperation = (name, projection) => {
    owner.assertActive();

    let bind = operations.get(name);

    if (admitted) {
      // Recheck before a hit too. A declaration can acquire a Native profile
      // after capture. Never cache path parameters or a projected factory.
      const declaration = admitted.declarations.get(name);

      assertRouteOpen();

      if (!declaration || typeof projection !== "function" || nativeQueryRegistration(declaration))
        throw new TypeError("Expected a live ordinary route operation");

      if (!bind) {
        members.bind(name, declaration);
        bind = operations.get(name);
      }
    }

    if (bind && typeof projection === "function") return bind(projection);

    if (bind && policies !== undefined && isNonArrayObject(projection)) {
      const projectCall = projection.projectCall;

      owner.assertActive();

      if (typeof projectCall === "function")
        return bind({
          projectCall: (input, options, assertCurrent) =>
            Reflect.apply(projectCall, projection, [input, options, assertCurrent]),
        });
    }

    throw new TypeError("Expected an ordinary bound query or mutation and an input projection");
  };

  return { bound, bindOperation };
}

function buildTree(
  owner: Owner,
  graph: Graph,
  rawApi: unknown,
  declarations: OperationTree,
  policies: OperationPolicies | undefined,
  resolveEnvironment: () => DataBindingEnvironment,
): object {
  return createMemberBinder(owner, graph, rawApi, policies, resolveEnvironment).all(declarations);
}

function createMemberBinder(
  owner: Owner,
  graph: Graph,
  rawApi: unknown,
  policies: OperationPolicies | undefined,
  resolveEnvironment: () => DataBindingEnvironment,
  operations?: OperationBindings,
  assertRouteOpen?: () => void,
) {
  if (rawApi === null || typeof rawApi !== "object")
    throw new TypeError("Aeolia graph API must be an object");

  const source = rawApi as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  const queryMembers = new Map<string, OwnerBoundQueryApiMember>();
  const channelMembers = new Map<string, OwnerBoundChannelApiMember>();
  const positionedFeedMembers = new Map<string, OwnerBoundPositionedFeedApiMember>();

  const bind = (property: string, declaration: OperationTree[string]): void => {
    const memberDescriptor = Object.getOwnPropertyDescriptor(source, property);

    if (!memberDescriptor || !("value" in memberDescriptor)) throw malformedMember(property);

    const member = memberDescriptor.value;
    const channel = registeredChannel(declaration);

    if (channel !== undefined) {
      const incomingDescriptor =
        member !== null && typeof member === "object" && !Array.isArray(member)
          ? Object.getOwnPropertyDescriptor(member, "incoming")
          : undefined;

      if (
        member === null ||
        typeof member !== "object" ||
        Array.isArray(member) ||
        !incomingDescriptor ||
        !("value" in incomingDescriptor) ||
        typeof incomingDescriptor.value !== "function" ||
        Reflect.ownKeys(member).length !== 1
      )
        throw malformedMember(property);

      const incoming = incomingDescriptor.value as MemberOf<
        ChannelDeclaration<any, any, any, any>["incoming"]
      >;
      const apiMember = (opening: unknown) => {
        owner.assertActive();
        const frame = currentChannelCalls.get(owner);

        if (frame) frame.calls++;
        const expected = frame?.expected;

        if (
          expected &&
          (frame?.calls !== 1 ||
            expected.graph !== graph ||
            expected.receiver !== result ||
            expected.memberName !== property ||
            expected.nativeMember !== incoming ||
            !Object.is(expected.opening, opening) ||
            typeof expected.key !== "string" ||
            !expected.key ||
            resolveOwnerBoundChannelApiMember(owner, result, property)?.apiMember !== apiMember)
        )
          throw new TypeError("A passive Channel lost its checked Owner-bound member");

        const prepared = createChannelView(
          owner,
          graph,
          channel.declaration,
          incoming,
          opening,
          resolveEnvironment,
          projectPolicyFor(owner).channelDefaults,
          expected?.key,
        );

        if (frame) {
          const own = Object.getOwnPropertyDescriptor(result, property);

          if (
            frame.calls !== 1 ||
            !Object.isFrozen(result) ||
            !own ||
            !("value" in own) ||
            own.value !== apiMember ||
            registeredChannel(declaration) !== channel
          )
            throw new TypeError("A checked Channel lost its original Owner-bound member");

          frame.result = Object.freeze({
            ...prepared,
            owner,
            checkedUse: frame.checkedUse,
            graph,
            receiver: result,
            memberName: property,
            nativeMember: incoming,
          });
        }

        return prepared.view;
      };

      defineApiMember(result, property, apiMember);
      channelMembers.set(
        property,
        Object.freeze({
          owner,
          receiver: result,
          memberName: property,
          apiMember,
          graph,
          definition: declaration,
          nativeMember: incoming,
        }),
      );

      return;
    }

    if (isStoreDefinition(declaration)) {
      if (typeof member !== "function") throw malformedMember(property);

      defineApiMember(result, property, () => {
        owner.assertActive();

        return createCellView(owner, member() as Store<unknown>);
      });
    } else if (isQueryDefinition(declaration)) {
      if (typeof member !== "function") throw malformedMember(property);
      const queryMember = member as ActualQueryCallFacts["member"];

      const query = (receiver: unknown, args: QueryArguments, projection?: OperationProjection) => {
        owner.assertActive();
        assertRouteOpen?.();

        const registration = nativeQueryRegistration(declaration);

        if (registration) {
          if (projection) throw new TypeError("Registered queries require their authored input");
          const originalArgs = Object.freeze(args);
          const callFacts: ActualQueryCallFacts = Object.freeze({
            owner,
            definition: declaration,
            kind: "profiled",
            sourceRole: "raw",
            registration,
            member: queryMember,
            receiver,
            args: originalArgs,
            inputSupplied: originalArgs.length > 0,
            optionsSupplied: originalArgs.length > 1,
          });
          const environment = resolveEnvironment();
          const assertAuthority = (): void => assertQueryEnvironment(owner, environment);

          const checkInput = queryInputGuard(owner, graph, assertAuthority);

          checkInput();
          const call = normalizeOperationArguments("query", args[0], args[1], checkInput);

          checkInput();
          const options = snapshotQueryOptions(call.options, checkInput);

          checkInput();

          const resumeCall = beginResumeQueryCall(owner, declaration, registration, "profiled");
          const checkedUse = resumeCall?.checkedUse;
          const liveRawProgress =
            registration.profile.output === undefined && resumeCall?.passive !== true;
          const queryView = createPreparedQueryView<
            PreparedProfileQueryInput<unknown>,
            unknown,
            unknown
          >(
            owner,
            graph,
            (track) => prepareProfileQueryInput(call.input, registration.profile, track),
            (preparedValue, preparationReceipt, progress, assertCurrent) => {
              const preparedInput = acceptActualProfileInput(
                owner,
                graph,
                declaration,
                registration,
                environment,
                options,
                preparationReceipt,
                preparedValue,
                resumeCall?.passive ? resumeCall.observationCohort : undefined,
              );

              return prepareRegisteredRawQuery(
                preparedInput,
                resumeCall?.passive === true,
                resumeCall?.observationCohort,
                progress,
                assertCurrent,
              );
            },
            options?.abortSignal,
            assertAuthority,
            {
              definition: declaration,
              registration,
              environment,
              options,
              callFacts,
              readOnlyOutput: registration.profile.output !== undefined,
              liveRawProgress,
              ...(checkedUse === undefined ? {} : { checkedUse }),
            },
          );

          if (checkedUse !== undefined) completeResumeQueryCall(owner, checkedUse, queryView);

          return queryView;
        }

        const policy = policies?.get(declaration);

        if (!policy) {
          // Resolve branded arguments before the provider wraps the request.
          // Retain the actual mapped graph arguments for Native capture and recovery.
          let projectionGuard: (() => void) | undefined;
          const assertProjection = assertRouteOpen
            ? () => {
                assertRouteOpen();

                if (nativeQueryRegistration(declaration))
                  throw new TypeError("Registered queries require their authored input");
              }
            : undefined;

          if (projection !== undefined) {
            if (typeof projection !== "function")
              throw new TypeError("A call projection requires an operation policy");

            projectionGuard = queryInputGuard(owner, graph, assertProjection);
            const call = normalizeOperationArguments("query", args[0], args[1], projectionGuard);

            if (assertProjection) projectionGuard();

            const input = projection(call.input);

            projectionGuard();
            args = [input, call.options as StoreOptions<unknown> | undefined];
          }

          const callFacts: ActualQueryCallFacts = Object.freeze({
            owner,
            definition: declaration,
            kind: "raw",
            sourceRole: "raw",
            registration: undefined,
            member: queryMember,
            receiver,
            args: Object.freeze(args),
            inputSupplied: args.length > 0,
            optionsSupplied: args.length > 1,
          });
          const resumeCall = beginResumeQueryCall(owner, declaration, undefined, "raw");
          const queryView = createActualRawQueryView(
            owner,
            graph,
            callFacts,
            resumeCall?.checkedUse,
            (_preparationReceipt) => {
              if (resumeCall?.passive === true)
                return preparePassiveRawQuery(
                  owner,
                  graph,
                  callFacts,
                  resumeCall?.observationCohort,
                );

              const acquire = (guard?: () => void) =>
                guard
                  ? callQueryWithProgress(queryMember, [args[0], args[1]], [], guard)
                  : queryMember(...args);

              return {
                store: acquire(projectionGuard),
                ...(assertProjection
                  ? {
                      assertCurrent: () => {
                        owner.assertActive();
                        assertProjection();
                      },
                    }
                  : {}),
                recover: () => {
                  acquire(projectionGuard && queryInputGuard(owner, graph, assertProjection));
                },
              };
            },
          );

          if (resumeCall !== undefined)
            completeResumeQueryCall(owner, resumeCall.checkedUse, queryView);

          return queryView;
        }

        if (resumeQueryCallScopes.has(owner))
          throw new TypeError(
            "A checked raw query call cannot use a separate Data preparation policy",
          );

        if (policy) {
          const checkInput = queryInputGuard(owner, graph);
          const call = normalizeOperationArguments("query", args[0], args[1], checkInput);

          checkInput();

          const projected =
            projection === undefined
              ? call
              : projectPolicyCall(projection, call.input, call.options, checkInput);
          const options = snapshotQueryOptions(projected.options, checkInput);

          checkInput();

          return createPreparedQueryView<unknown, unknown, unknown>(
            owner,
            graph,
            (track) => prepareNativeQueryOperation(policy, projected.input, track),
            (input, _receipt, progress, assertCurrent) => {
              const preparedArgs = [input, options] as const;
              const store = callQueryWithProgress(
                queryMember,
                preparedArgs,
                progress,
                assertCurrent,
              );

              return {
                store,
                recover: () => {
                  callQueryWithProgress(
                    queryMember,
                    preparedArgs,
                    [],
                    queryInputGuard(owner, graph),
                  );
                },
              };
            },
            options?.abortSignal,
          );
        }

        const store = queryMember(...args);

        return createQueryView(owner, graph, store, () => {
          queryMember(...args);
        });
      };

      const apiMember = function (this: unknown, ...args: QueryArguments) {
        return query(this, args);
      };

      if (operations && !nativeQueryRegistration(declaration))
        operations.set(
          property,
          (projection) =>
            function (this: unknown, ...args: QueryArguments) {
              return query(this, args, projection);
            },
        );

      // Operation-only facades have no ordinary receiver or native-member receipt.
      if (assertRouteOpen) return;

      defineApiMember(result, property, apiMember);
      queryMembers.set(
        property,
        Object.freeze({
          owner,
          graph,
          definition: declaration,
          registration: nativeQueryRegistration(declaration),
          apiMember,
          receiver: result,
          nativeMember: queryMember,
        }),
      );
    } else if (isMutationDefinition(declaration)) {
      if (typeof member !== "function") throw malformedMember(property);

      const policy = policies?.get(declaration);

      const mutation = (projection?: OperationProjection) => {
        const projectsPolicyCall = policy !== undefined && projection !== undefined;

        if (assertRouteOpen) {
          owner.assertActive();
          assertRouteOpen();
        }

        type Invocation = {
          readonly args: [input?: unknown, options?: MutationOptions];
          readonly record: MutationInvocation;
        };

        type RetainedValue = { readonly sequence: number; readonly value: unknown | undefined };

        const retainedValue = signal<RetainedValue | undefined>(undefined, {
          label: "contract:mutation-retained-value",
        });
        let sequence = 0;
        let latest: MutationInvocation | undefined;
        let lastSettled:
          | { readonly sequence: number; readonly value: unknown | undefined }
          | undefined;

        const task = createTask<Invocation, unknown>(
          owner,
          ({ signal: taskSignal }) =>
            (invocation) => {
              const { record } = invocation;

              const assertAttempt = (): void => {
                owner.assertActive();
                assertRouteOpen?.();
                if (taskSignal.aborted) throw taskSignal.reason ?? cancellationReason();

                if (
                  latest !== record ||
                  owner.context !== record.context ||
                  record.resetReason !== undefined ||
                  (projectsPolicyCall && !graph.active) ||
                  record.version !== graph.resetVersion.get()
                )
                  throw record.resetReason ?? cancellationReason();
              };

              assertAttempt();
              const call = normalizeOperationArguments(
                "mutation",
                invocation.args[0],
                invocation.args[1],
                assertAttempt,
              );
              let options = call.options as MutationOptions | undefined;
              const callerSignal = isNonArrayObject(options) ? options.abortSignal : undefined;

              assertAttempt();

              if (
                callerSignal !== undefined &&
                !acceptsMutationAbortSignal(callerSignal, assertAttempt)
              )
                throw new TypeError("Invalid mutation options.");

              const linked = linkAbortSignals(taskSignal, callerSignal, assertAttempt, (reason) =>
                reportMutationListenerCleanup(owner, record, reason),
              );

              const assertCurrent = (): void => {
                assertAttempt();
                if (linked.signal.aborted) throw linked.signal.reason ?? cancellationReason();
              };

              const dispatch = (input: unknown): Promise<unknown> => {
                assertAttempt();

                // Preserve invalid containers for the native member's own validation.
                const operationOptions =
                  options === undefined || isNonArrayObject(options)
                    ? { optimistic: options?.optimistic, abortSignal: linked.signal }
                    : options;

                if (projectsPolicyCall) assertCurrent();
                else assertAttempt();

                const operation = (
                  member as (value: unknown, callOptions: unknown) => Promise<unknown>
                )(input, operationOptions);

                return rejectOnAbort(operation, linked.caller);
              };

              try {
                if (policy === undefined) {
                  if (!projection) return dispatch(call.input).finally(linked.stop);

                  if (typeof projection !== "function")
                    throw new TypeError("A call projection requires an operation policy");

                  assertCurrent();
                  const input = projection(call.input);

                  assertCurrent();
                  return dispatch(input).finally(linked.stop);
                }

                assertCurrent();

                const projected =
                  projection === undefined
                    ? call
                    : projectPolicyCall(projection, call.input, call.options, assertCurrent);

                options = projected.options as MutationOptions | undefined;

                const prepared = policy.prepare(projected.input);
                const dispatchPrepared = (input: unknown): Promise<unknown> => {
                  assertCurrent();
                  return dispatch(input);
                };
                let operation: Promise<unknown>;

                if (isPreparedPromise(prepared)) {
                  const preparation = Promise.resolve(prepared);

                  void preparation.catch(() => undefined);

                  operation = rejectOnAbort(preparation, linked.signal).then(dispatchPrepared);
                } else {
                  operation = dispatchPrepared(prepared);
                }

                return operation.finally(linked.stop);
              } catch (error) {
                linked.stop();

                throw error;
              }
            },
        );

        let observedVersion = graph.resetVersion.get();
        const stopReset = subscribe(graph.resetVersion, (version) => {
          if (version === observedVersion) return;

          observedVersion = version;

          if (owner.state === "cleaning" || owner.state === "destroyed") return;

          const record = latest;

          if (!record) return;

          if (record.handle && task.status() === "success") {
            const value = task.value();

            if (record.sequence >= (lastSettled?.sequence ?? -1)) {
              lastSettled = { sequence: record.sequence, value };
            }
          }

          if (record.version === version || record.resetReason !== undefined || record.finished)
            return;

          const starting = record.handle === undefined;

          if (!starting && !task.pending()) return;

          const reason = cancellationReason();

          record.resetReason = reason;

          try {
            if (lastSettled) {
              retainedValue.set({ sequence: record.sequence, value: lastSettled.value });
            }
          } finally {
            record.handle?.cancel(reason);
          }
        });

        owner.onRelease(stopReset);

        const value = (): unknown | undefined => {
          const currentValue = task.value();
          const currentStatus = task.status();
          const record = latest;
          const retained = retainedValue.get();

          if (
            record?.resetReason !== undefined &&
            currentStatus === "cancelled" &&
            retained?.sequence === record.sequence
          ) {
            return retained.value;
          }

          return currentValue;
        };

        const run = (...args: [input?: unknown, options?: MutationOptions]) => {
          owner.assertActive();
          assertRouteOpen?.();

          if (owner.executingBody)
            throw new RenderFault("task-body", "Task dispatch is forbidden in a component body");

          const previous = latest;

          if (previous && task.status() === "success") {
            const settledValue = task.value();

            if (previous.sequence >= (lastSettled?.sequence ?? -1)) {
              lastSettled = { sequence: previous.sequence, value: settledValue };
            }
          }

          const record: MutationInvocation = {
            sequence: ++sequence,
            version: graph.resetVersion.get(),
            context: owner.context,
          };

          latest = record;
          const handle = task.run({ args, record });

          record.handle = handle;

          if (record.resetReason !== undefined) handle.cancel(record.resetReason);

          void handle.then(
            (settledValue) => {
              record.finished = true;

              if (
                record.resetReason === undefined &&
                record.sequence >= (lastSettled?.sequence ?? -1)
              ) {
                lastSettled = { sequence: record.sequence, value: settledValue };
              }
            },
            () => {
              record.finished = true;
            },
          );

          return handle;
        };

        return Object.freeze({ ...task, value, run });
      };

      operations?.set(property, (projection) => () => mutation(projection));

      if (!assertRouteOpen) defineApiMember(result, property, () => mutation());
    } else if (isStreamDefinition(declaration)) {
      if (isChannelIncoming(declaration) || typeof member !== "function")
        throw malformedMember(property);

      const positionedDefinition = isPositionedStreamDefinition(declaration)
        ? declaration
        : undefined;
      const positionedSource =
        positionedDefinition === undefined
          ? undefined
          : actualPositionedStreamSource(positionedDefinition, property);
      const apiMember = function (this: unknown, ...args: unknown[]) {
        const input = args[0];
        const options = args[1] as ValueOptions<any> | undefined;

        owner.assertActive();

        if (positionedDefinition !== undefined && positionedSource !== undefined) {
          const frame = currentActualFeedCallFrame(owner);

          if (frame !== undefined) {
            const originalArgs = Object.freeze([...args]);
            let environment: DataBindingEnvironment | undefined;
            let environmentFailure: { readonly cause: unknown } | undefined;

            try {
              environment = resolveEnvironment();
            } catch (cause) {
              environmentFailure = { cause };
            }

            let record: ActualFeedPreparationRecord | undefined;
            const group = createFeedControllerGroup(owner, {
              currentUse: () => currentActualFeedCallFrame(owner)?.checkedUse,
              onProjection: (projection) => {
                if (record === undefined)
                  throw new TypeError("The positioned Feed projection has no actual base call");

                recordActualFeedProjectionCall(owner, record, projection);
              },
            });
            const controller = createFeedController(
              owner,
              () => member(input, options) as StreamStore<unknown>,
              undefined,
              graph.resetVersion,
              group,
            );
            const view = controller.view as object;
            const facts: ActualFeedCallFacts = Object.freeze({
              owner,
              checkedUse: frame.checkedUse,
              graph,
              declaration: positionedDefinition,
              member: member as PositionedFeedMember,
              binding: undefined,
              memberOwner: source,
              memberKey: property,
              receiver: this,
              args: originalArgs,
              input,
              options,
              inputSupplied: originalArgs.length > 0,
              optionsSupplied: originalArgs.length > 1,
              source: positionedSource,
              acquireReader: positionedSource.acquireReader,
              releaseReader: positionedSource.releaseReader,
              resolveEnvironment,
              environment,
            });

            record = {
              receipt: Object.freeze(Object.create(null)) as object,
              owner,
              view,
              facts,
              group,
              environmentFailure,
              constructMemberCall: () => member(input, options),
              projectionCalls: [],
              stageState: "unopened",
            };

            owner.onRelease(() => {
              for (const call of record?.projectionCalls ?? []) call.witness.release();
              if (record) record.projectionCalls.length = 0;
            });
            recordActualFeedBaseCall(owner, record);

            return controller.view;
          }
        }

        return createFeed(
          owner,
          () => member(input, options) as StreamStore<unknown>,
          undefined,
          graph.resetVersion,
        );
      };

      defineApiMember(result, property, apiMember);

      if (positionedDefinition !== undefined && positionedSource !== undefined)
        positionedFeedMembers.set(
          property,
          Object.freeze({
            owner,
            graph,
            definition: positionedDefinition,
            source: positionedSource,
            apiMember,
            receiver: result,
            nativeMember: member as PositionedFeedMember,
          }),
        );
    } else if (isOperationTree(declaration)) {
      defineApiMember(
        result,
        property,
        buildTree(owner, graph, member, declaration, policies, resolveEnvironment),
      );
    } else {
      throw malformedMember(property);
    }
  };

  const all = (declarations: OperationTree) => {
    for (const [name, declaration] of Object.entries(declarations)) bind(name, declaration);

    const frozenResult = Object.freeze(result);

    ownerBoundQueryApiMembers.set(frozenResult, queryMembers);
    ownerBoundChannelApiMembers.set(frozenResult, channelMembers);
    ownerBoundPositionedFeedApiMembers.set(frozenResult, positionedFeedMembers);

    return frozenResult;
  };

  return { bind, all };
}

function queryInputGuard(owner: Owner, graph: Graph, assertAuthority?: () => void): () => void {
  const context = owner.context;
  const version = graph.resetVersion.peek();

  return () => {
    owner.assertActive();
    assertAuthority?.();

    if (owner.context !== context || !graph.active || graph.resetVersion.peek() !== version)
      throw new RenderFault("query-reset-expired", "Query input validation was superseded");
  };
}

function isPreparedPromise<T>(value: T | PromiseLike<T>): value is PromiseLike<T> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof Reflect.get(value, "then") === "function"
  );
}

function createCellView<T>(owner: Owner, store: Store<T>): Cell<T> {
  const read: Accessor<T | undefined> = () => {
    owner.assertReadable();

    return store.value.get();
  };

  const cell = read as Cell<T>;

  Object.defineProperties(cell, {
    source: {
      get() {
        owner.assertReadable();

        return store;
      },
    },
    set: {
      value(value: T) {
        owner.assertActive();

        store.set(value);
      },
    },
    update: {
      value(next: (current: T | undefined) => T) {
        owner.assertActive();

        store.update(next);
      },
    },
  });

  return Object.freeze(cell);
}

function isOperationTree(value: unknown): value is OperationTree {
  return isNonNullObject(value) && !isOperationDefinition(value) && !isStoreDefinition(value);
}

function isOperationDefinition(value: unknown): value is OperationDefinition {
  if (!isNonNullObject(value)) return false;

  const kind = (value as { kind?: unknown }).kind;

  return (
    kind === "query" || kind === "mutation" || kind === "stream" || kind === "positioned-stream"
  );
}

function isStoreDefinition(value: unknown): value is StoreDefinition<unknown> {
  return isNonNullObject(value) && (value as { kind?: unknown }).kind === "store";
}

function isQueryDefinition(
  value: unknown,
): value is QueryDefinition<unknown, unknown, string, any> {
  return isOperationDefinition(value) && value.kind === "query";
}

function isMutationDefinition(value: unknown): value is MutationDefinition<unknown, unknown> {
  return isOperationDefinition(value) && value.kind === "mutation";
}

function isStreamDefinition(
  value: unknown,
): value is StreamDefinition<any, any, string> | PositionedFeedDefinition {
  return (
    isOperationDefinition(value) && (value.kind === "stream" || value.kind === "positioned-stream")
  );
}

function malformedMember(property: string): RenderFault {
  return new RenderFault(
    "contract",
    `Aeolia graph member ${property} does not match its declaration`,
  );
}

function defineApiMember(target: Record<string, unknown>, property: string, value: unknown): void {
  Object.defineProperty(target, property, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function acceptsMutationAbortSignal(
  value: unknown,
  assertCurrent: () => void,
): value is AbortSignal {
  if (!isNonNullObject(value) && typeof value !== "function") return false;

  const read = (field: keyof AbortSignal): unknown => {
    const member: unknown = Reflect.get(value, field);

    assertCurrent();

    return member;
  };

  if (typeof read("aborted") !== "boolean") return false;

  const onabort = read("onabort");

  return (
    (onabort === null || typeof onabort === "function") &&
    typeof read("addEventListener") === "function" &&
    typeof read("removeEventListener") === "function" &&
    typeof read("dispatchEvent") === "function" &&
    typeof read("throwIfAborted") === "function"
  );
}

function linkAbortSignals(
  primary: AbortSignal,
  secondary: AbortSignal | undefined,
  assertCurrent: () => void,
  reportCleanupFailure: (reason: unknown) => void,
): {
  readonly signal: AbortSignal;
  readonly caller?: AbortSignal;
  readonly stop: () => void;
} {
  if (secondary === undefined) return { signal: primary, stop: () => undefined };

  const controller = new AbortController();
  const caller = new AbortController();
  const listeners: Array<() => void> = [];
  let active = true;

  // Task cancellation already settles the public handle. Its physical completion
  // must still follow the original operation when the caller stays live.
  const onPrimary = (): void => {
    if (active && !controller.signal.aborted) controller.abort(primary.reason);
  };
  const onSecondary = (): void => {
    if (!active || caller.signal.aborted) return;

    const reason = secondary.reason;

    if (!controller.signal.aborted) controller.abort(reason);
    caller.abort(reason);
  };
  const stop = (): void => {
    if (!active) return;

    active = false;

    for (const remove of listeners) {
      try {
        remove();
      } catch (reason) {
        reportCleanupFailure(reason);
      }
    }
  };

  try {
    const addSecondary = secondary.addEventListener;

    assertCurrent();

    // Registration can throw after adding the listener.
    listeners.push(() => primary.removeEventListener("abort", onPrimary));
    primary.addEventListener("abort", onPrimary, { once: true });
    assertCurrent();

    listeners.push(() => secondary.removeEventListener("abort", onSecondary));
    Reflect.apply(addSecondary, secondary, ["abort", onSecondary, { once: true }]);
    assertCurrent();

    if (primary.aborted) onPrimary();
    else {
      const aborted = secondary.aborted;

      assertCurrent();

      if (aborted) onSecondary();
    }

    assertCurrent();
    return { signal: controller.signal, caller: caller.signal, stop };
  } catch (reason) {
    stop();

    throw reason;
  }
}

function reportMutationListenerCleanup(
  owner: Owner,
  invocation: MutationInvocation,
  reason: unknown,
): void {
  // The task can finish synchronously before its handle is assigned.
  queueMicrotask(() => {
    const report = () => {
      try {
        reportFault(owner, reason);
      } catch (reportingFailure) {
        console.error(
          new AggregateError(
            [reason, reportingFailure],
            "Mutation listener cleanup reporting failed",
            {
              cause: reason,
            },
          ),
        );
      }
    };

    if (invocation.handle === undefined) report();
    else void invocation.handle.then(report, report);
  });
}

function rejectOnAbort<T>(operation: PromiseLike<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return Promise.resolve(operation);

  if (signal.aborted) {
    // The mutation can abort the caller before returning its original operation.
    void Promise.resolve(operation).catch(() => undefined);

    return Promise.reject(signal.reason ?? cancellationReason());
  }

  return new Promise<T>((resolve, reject) => {
    let active = true;

    const stop = (): void => {
      if (!active) return;

      active = false;

      signal.removeEventListener("abort", abort);
    };

    const abort = (): void => {
      if (!active) return;

      stop();

      reject(signal.reason ?? cancellationReason());
    };

    signal.addEventListener("abort", abort, { once: true });

    Promise.resolve(operation).then(
      (value) => {
        if (!active) return;

        stop();

        resolve(value);
      },
      (error: unknown) => {
        if (!active) return;

        stop();

        reject(error);
      },
    );
  });
}

function cancellationReason(): DOMException {
  return new DOMException("Mutation invocation cancelled", "AbortError");
}

export type { Cell } from "./types.ts";
