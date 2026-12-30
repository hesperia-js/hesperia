import {
  appendDevelopmentControlObservation,
  appendDevelopmentControlObservationBatch,
  canAdmitDevelopmentControlObservation,
  closeDevelopmentControlProducerAdmission,
  readDevelopmentControlAcknowledgedThrough,
  readDevelopmentControlSessionState,
  readDevelopmentControlRoot,
  sealDevelopmentControlSource,
  type DevelopmentControlSession,
} from "./development-control.ts";
import {
  decodeNativeImportSites,
  type DevelopmentControlObservationPayload,
  type DevelopmentMembership,
  type DevelopmentOwnerKind,
  type DevPublicationId,
  type NativeImportSiteRow,
} from "./update-protocol.ts";

const nativePromiseThen = Promise.prototype.then;
const nativePromiseConstructor = Promise;
const nativeFunctionHasInstance: (value: unknown) => boolean =
  Object.getPrototypeOf(observeNativePromise)[Symbol.hasInstance];
const nativeReflectApply = Reflect.apply;
const nativeObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;

declare const retentionRootBrand: unique symbol;
declare const memberRetentionBrand: unique symbol;
declare const attemptRetentionBrand: unique symbol;
declare const acquisitionBrand: unique symbol;
declare const releaseBrand: unique symbol;
declare const useBindingBrand: unique symbol;
declare const importTicketBrand: unique symbol;
declare const executionSpanBrand: unique symbol;
declare const originBindingBrand: unique symbol;
declare const iteratorStepBrand: unique symbol;
declare const startupPermitBrand: unique symbol;
declare const retirementProofBrand: unique symbol;
declare const pendingChildBrand: unique symbol;
declare const rootDisposalBrand: unique symbol;
declare const rootStartupLifecycleBrand: unique symbol;
declare const ownerOriginStageBrand: unique symbol;

/** Opaque source-private association with one actual document-retention graph. */
export interface DevelopmentRetentionRoot {
  readonly [retentionRootBrand]: true;
}

/** Opaque issuer record for one actual managed application disposal wrapper. */
export interface DevelopmentRootDisposal {
  readonly [rootDisposalBrand]: true;
}

/** Opaque issuer record for one actual managed core startup invocation. */
export interface DevelopmentRootStartupLifecycle {
  readonly [rootStartupLifecycleBrand]: true;
}

export type DevelopmentOwnerCleanupDisposition =
  | { readonly state: "not-started" }
  | { readonly state: "pending" }
  | { readonly state: "settled" }
  | { readonly state: "incomplete" };

export type DevelopmentStartupCleanupAttempt =
  | { readonly state: "returned" }
  | { readonly state: "threw"; readonly cause: unknown };

export type DevelopmentStartupResourceKind = "navigation" | "router" | "history" | "connection";

/** Opaque association with an actual Owner or compatible controller object. */
export interface DevelopmentMemberRetention {
  readonly [memberRetentionBrand]: true;
}

/** Opaque record for one actual CompatibleController UpdateAttempt. */
export interface DevelopmentAttemptRetention {
  readonly [attemptRetentionBrand]: true;
}

/** Opaque acquisition record that retains the original call, Promise, and returned object. */
export interface DevelopmentAcquisition {
  readonly [acquisitionBrand]: true;
}

/** Opaque actual resource-release invocation. */
export interface DevelopmentResourceRelease {
  readonly [releaseBrand]: true;
}

/** Opaque use binding issued for one real initial, controller, or Owner origin. */
export interface DevelopmentModuleUseBinding {
  readonly [useBindingBrand]: true;
}

/** Runtime-issued proof accepted only for its exact member and asset attempt. */
export interface DevelopmentMemberRetirementProof {
  readonly [retirementProofBrand]: true;
}

/** Runtime-issued token for a genuine root/startup or loader import boundary. */
export interface DevelopmentStartupOrLoaderPermit {
  readonly [startupPermitBrand]: true;
}

/** Actual ticket returned immediately before the corresponding native import expression. */
export interface DevelopmentImportTicket {
  readonly [importTicketBrand]: true;
}

/** Actual execution span issued for one generated callable invocation. */
export interface DevelopmentExecutionSpan {
  readonly [executionSpanBrand]: true;
}

/** Pending authority for one compiler-qualified child call that has not entered yet. */
export interface DevelopmentPendingChildToken {
  readonly [pendingChildBrand]: true;
}

/** Opaque generated-definition origin captured from its actual factory execution. */
export interface DevelopmentOriginBinding {
  readonly [originBindingBrand]: true;
}

/** Exact callable-creation authority while one registered Definition executes synchronously. */
export interface DevelopmentOwnerFunctionCreationContext {
  readonly definition: object;
  readonly origin: DevelopmentOriginBinding;
  readonly assetAttemptId: string;
  readonly membership: DevelopmentMembership;
}

/** Opaque staged Owner-origin adoption, valid only for its exact controller attempt. */
export interface DevelopmentOwnerOriginStage {
  readonly [ownerOriginStageBrand]: true;
}

/** Opaque witness for one actual native generator-method invocation. */
export interface DevelopmentIteratorStep {
  readonly [iteratorStepBrand]: true;
}

/** Exact five-operation compiler-to-runtime module-use boundary. */
export interface DevelopmentModuleUsePort {
  enter(actualCallable: Function): object;
  enter(parentSpan: object, actualCallee: Function): DevelopmentPendingChildToken;
  leave(actualSpan: object, actualEnd: object): void;
  leave(pendingChild: object): void;
  reserve(actualSpan: object, siteId: string): object;
  observe(ticket: object, original: Promise<unknown>): void;
  threw(ticket: object, originalCause: unknown): void;
}

/** Distinct actual acquisition classes retained across controller terminalization. */
export type DevelopmentAcquisitionKind =
  | "definitions"
  | "code-lease"
  | "style-lease"
  | "route-loader"
  | "route-lease"
  | "capture"
  | "slot"
  | "work"
  | "late-task"
  | "effect-cleanup"
  | "physical-style-group";

export type DevelopmentRetirementDelivery =
  | { readonly state: "live" }
  | { readonly state: "ready-unsent"; readonly proof: DevelopmentMemberRetirementProof }
  | { readonly state: "enqueued"; readonly sequence: number }
  | { readonly state: "acknowledged"; readonly sequence: number };

export type DevelopmentOwnerFinalOutcome =
  | { readonly state: "settled"; readonly failures: readonly unknown[] }
  | { readonly state: "incomplete"; readonly cause: unknown };

interface RootInput {
  readonly root: string;
  readonly initialAssetAttemptId: string;
  readonly initialPublication: DevPublicationId;
  readonly nativeImportSites: readonly NativeImportSiteRow[];
}

interface OriginRecord {
  readonly assetAttemptId: string;
  readonly siteIds: Set<string>;
  memberships: Set<MembershipRecord>;
  readonly obligations: Set<ActualObligation>;
}

interface MembershipRecord {
  readonly member: MemberRecord;
  readonly origin: OriginRecord;
  readonly identity: DevelopmentMembership;
  readonly tupleKey: string;
  readonly obligations: Set<ActualObligation>;
  readonly physicalDebt: Set<PhysicalDebtRecord>;
  readonly observationDebt: Set<unknown>;
  readonly attempts: Set<AttemptRecord>;
  gateClosed: boolean;
  actualJoinObserved: boolean;
  ownerCachedJoinObserved: boolean;
  ownerRetirement?: OwnerRetirementRecord;
  ownerFinalTransition?: {
    readonly operation: object;
    readonly cachedJoin: Promise<unknown>;
    readonly outcome: DevelopmentOwnerFinalOutcome;
  };
  incomplete: boolean;
  retirement?: RetirementRecord;
}

interface OwnerRetirementRecord {
  readonly operation: object;
  readonly cachedJoin: Promise<unknown>;
  readonly obligation: ActualObligation;
}

interface MemberRecord {
  readonly root: RootRecord;
  actualReceiver?: object;
  readonly ownerId?: number;
  readonly ownerKind: DevelopmentOwnerKind;
  memberships: Map<string, MembershipRecord>;
  readonly attempts: Set<AttemptRecord>;
  readonly observationDebt: Set<unknown>;
  admissionClosed: boolean;
  controllerCloseStarted: boolean;
  controllerCloseObserved: boolean;
  controllerCloseMemberships: readonly MembershipRecord[];
  controllerCloseFailures: unknown[];
  controllerDispositionIncomplete: boolean;
  ended: boolean;
}

interface RootRecord {
  readonly handle: DevelopmentRetentionRoot;
  readonly document: Document;
  readonly control: DevelopmentControlSession;
  readonly root: string;
  readonly initialAssetAttemptId: string;
  readonly initialPublication: DevPublicationId;
  readonly origins: Map<string, OriginRecord>;
  readonly nativeSites: Map<string, NativeImportSiteRow>;
  readonly receivers: WeakMap<object, MemberRecord>;
  readonly memberHandles: WeakMap<object, DevelopmentMemberRetention>;
  readonly membersById: Map<number, MemberRecord>;
  readonly attempts: WeakMap<object, AttemptRecord>;
  readonly imports: Map<number, ImportRecord>;
  readonly useBindings: WeakMap<object, UseBindingRecord>;
  readonly startupPermits: WeakMap<object, UseBindingRecord>;
  readonly executionSpans: WeakMap<object, ExecutionSpanRecord>;
  readonly pendingChildren: Map<Function, PendingChildRecord[]>;
  readonly importTickets: WeakMap<object, ImportRecord>;
  readonly acquisitions: WeakMap<object, AcquisitionRecord>;
  readonly releases: WeakMap<object, ReleaseRecord>;
  readonly physicalDebts: WeakMap<object, PhysicalDebtRecord>;
  readonly physicalDebtRecords: Set<PhysicalDebtRecord>;
  readonly slotAcquisitions: WeakMap<object, Set<DevelopmentAcquisition>>;
  readonly rootObligations: Set<ActualObligation>;
  readonly rootObservationDebt: Set<unknown>;
  readonly offers: Map<string, OfferRecord>;
  readonly candidateSites: WeakMap<object, readonly NativeImportSiteRow[]>;
  readonly receiverIds: Set<number>;
  readonly importIds: Set<number>;
  nextReceiverId: number;
  nextImportId: number;
  receiverIdsExhausted: boolean;
  importIdsExhausted: boolean;
  admissionClosed: boolean;
  lifecycleObserved: boolean;
  lifecycleIncomplete: boolean;
  lifecycleFailures: readonly unknown[];
  applicationDisposal?: RootDisposalRecord;
  startupLifecycle?: RootStartupLifecycleRecord;
  everMounted: boolean;
  installedPublication: DevPublicationId | null;
  rootEnded: boolean;
  rootEndProof?: "ready-unsent" | "enqueued";
  rootEndSequence?: number;
}

interface RootDisposalRecord {
  readonly handle: DevelopmentRootDisposal;
  readonly root: RootRecord;
  readonly operation: object;
  readonly cachedJoin: Promise<void>;
  readonly owner: object;
  readonly application: object;
  readonly disconnect: Function;
  readonly obligation: ActualObligation;
  admissionOutcome?: "closed" | "failed";
  disconnectOutcome?: "returned" | "threw";
  applicationJoin?: Promise<void>;
  applicationOutcome?: "fulfilled" | "rejected" | "no-join";
  applicationFailure?: unknown;
  wrapperOutcome?: "fulfilled" | "rejected";
  wrapperFailure?: unknown;
  ownerDisposition?: DevelopmentOwnerCleanupDisposition["state"];
  finalInstalledPublication?: DevPublicationId | null;
  finalTransitionRecorded: boolean;
  settlementObserved: boolean;
}

interface StartupResourceRecord {
  state: "not-attempted" | "created" | "creation-failed" | "released" | "release-failed";
  actual?: object;
  cause?: unknown;
}

interface StartupOwnerRecord {
  state: "not-attempted" | "creation-failed" | "created";
  actualOwner?: object;
  creationFailure?: unknown;
  synchronousDisposal?: DevelopmentStartupCleanupAttempt;
  actualJoin?: Promise<void>;
  joinOutcome?: "fulfilled" | "rejected" | "no-join";
  joinFailure?: unknown;
  disposition?: DevelopmentOwnerCleanupDisposition;
}

interface RootStartupLifecycleRecord {
  readonly handle: DevelopmentRootStartupLifecycle;
  readonly root: RootRecord;
  readonly operation: object;
  readonly closeAdmissions: Function;
  readonly disconnect: Function;
  readonly control: DevelopmentControlSession;
  readonly resources: Record<DevelopmentStartupResourceKind, StartupResourceRecord>;
  readonly owner: StartupOwnerRecord;
  coreEntry: "not-entered" | "entered" | "never-entered";
  corePromise?: Promise<unknown>;
  originalFailureRecorded: boolean;
  originalFailure?: unknown;
  admissionOutcome?: DevelopmentStartupCleanupAttempt;
  disconnectOutcome?: DevelopmentStartupCleanupAttempt;
  state: "active" | "succeeded" | "failed";
}

interface AttemptRecord {
  readonly root: RootRecord;
  readonly member: MemberRecord;
  readonly actualAttempt: object;
  readonly actualCandidate: object;
  readonly signal: AbortSignal;
  readonly membership: MembershipRecord;
  readonly acquisitions: Set<AcquisitionRecord>;
  readonly obligation: ActualObligation;
  terminalization?: object;
  terminalOutcome?: "applied" | "rejected";
  terminalObserved: boolean;
  terminalObservationDebt?: unknown;
}

interface ActualObligation {
  readonly root: RootRecord;
  readonly actual: object;
  readonly kind:
    | DevelopmentAcquisitionKind
    | "execution"
    | "native-import"
    | "owner-cleanup"
    | "controller-close"
    | "pending-child";
  readonly origins: readonly OriginRecord[];
  readonly memberships: Set<MembershipRecord>;
  state: "pending" | "live" | "ended" | "incomplete";
  detached: boolean;
  actualPromise?: Promise<unknown>;
  originalFailures: readonly unknown[];
  physicalDebt: Set<PhysicalDebtRecord>;
  observationDebt: Set<unknown>;
  custodian: object;
  slot?: object;
}

interface AcquisitionRecord extends ActualObligation {
  readonly handle: DevelopmentAcquisition;
  readonly member: MemberRecord;
  readonly attempt?: AttemptRecord;
  readonly acquisitionKind: DevelopmentAcquisitionKind;
  readonly actualCall: object;
  actualResource?: object;
  releaseInFlight?: ReleaseRecord;
  iteratorStepInFlight?: DevelopmentIteratorStep;
}

interface IteratorStepRecord {
  readonly acquisition: AcquisitionRecord;
  readonly iterator: object;
  readonly actualCall: Function;
}

interface ReleaseRecord {
  readonly acquisition: AcquisitionRecord;
  readonly actualCall: object;
  readonly obligation: ActualObligation;
  observed: boolean;
}

interface ImportRecord extends ActualObligation {
  readonly importId: number;
  readonly site: NativeImportSiteRow;
  readonly sourceMembership?: MembershipRecord;
  readonly sourceAttempt?: AttemptRecord;
  readonly sourceSpan?: ExecutionSpanRecord;
  readonly startup: boolean;
  observed: boolean;
  observerInstalled: boolean;
  outcome?: "fulfilled" | "rejected";
  originalCause?: unknown;
}

interface ExecutionSpanRecord extends ActualObligation {
  readonly binding: UseBindingRecord;
  readonly originBinding: DevelopmentOriginBinding;
  readonly callable: Function;
  readonly sourceMembership?: MembershipRecord;
  readonly sourceAttempt?: AttemptRecord;
  readonly startup: boolean;
  definitionFactoryScope?: DevelopmentDefinitionFactoryScopeRecord;
  ended: boolean;
  readonly childImports: Set<ImportRecord>;
  actualEnd?: object;
}

interface OriginBindingRecord {
  readonly root: RootRecord;
  readonly binding?: UseBindingRecord;
  readonly origins: readonly OriginRecord[];
  readonly sourceMembership?: MembershipRecord;
  readonly sourceAttempt?: AttemptRecord;
  readonly originBinding: DevelopmentOriginBinding;
  readonly definitionFactoryScope?: DevelopmentDefinitionFactoryScopeRecord;
}

interface PendingChildRecord {
  readonly root: RootRecord;
  readonly token: DevelopmentPendingChildToken;
  readonly parent: ExecutionSpanRecord;
  readonly actualCallee: Function;
  readonly issuedBy: UseBindingRecord;
  readonly obligation: ActualObligation;
  state: "pending" | "consumed" | "cancelled";
  leaveObserved: boolean;
}

interface UseBindingRecord {
  readonly root: RootRecord;
  readonly actualProducer: object;
  readonly sourceAssetAttemptId: string;
  readonly membership?: MembershipRecord;
  readonly attempt?: AttemptRecord;
  readonly sites: Map<string, NativeImportSiteRow>;
  readonly startup: boolean;
}

interface DevelopmentDefinitionFactoryScopeRecord {
  readonly port: DevelopmentModuleUsePort;
  readonly binding: UseBindingRecord;
  readonly actualFactory: Function;
  readonly originBinding: DevelopmentOriginBinding;
  readonly activeSpans: ExecutionSpanRecord[];
  closed: boolean;
}

interface DevelopmentDefinitionFactoryOriginRecord extends OriginBindingRecord {
  readonly actualFactory: Function;
  readonly definitionFactoryScope: DevelopmentDefinitionFactoryScopeRecord;
}

interface DevelopmentOwnerExecutionScopeRecord {
  readonly actualOwner: object;
  readonly memberHandle: DevelopmentMemberRetention;
  readonly member: MemberRecord;
  readonly membership?: MembershipRecord;
  readonly assetAttemptId?: string;
  readonly actualCallable: Function;
  readonly definition?: object;
  readonly originBinding?: DevelopmentOriginBinding;
  readonly creationContext: boolean;
  readonly sourceSuppressed: boolean;
  closed: boolean;
}

interface OwnerOriginStageRecord {
  readonly root: RootRecord;
  readonly actualOwner: object;
  readonly actualCandidate: object;
  readonly memberHandle: DevelopmentMemberRetention;
  readonly member: MemberRecord;
  readonly attempt: AttemptRecord;
  readonly identity: DevelopmentMembership;
  readonly assetAttemptId: string;
  readonly sourceOrigin: OriginBindingRecord;
  readonly actualFactory: Function;
  readonly handle: DevelopmentOwnerOriginStage;
  state: "staged" | "committed" | "rolled-back";
}

interface OfferFenceRecord {
  readonly fence: number;
  appendAttempted: boolean;
  sequence?: number;
}

interface OfferRecord {
  readonly offer: string;
  readonly base: DevPublicationId;
  readonly candidate: DevPublicationId;
  candidateBound: boolean;
  admissionClosed: boolean;
  actualNativeAttemptStarted: boolean;
  actualController?: AbortController;
  originalOperation?: Promise<void>;
  operationObserved: boolean;
  operationOutcome?:
    | { readonly state: "fulfilled" }
    | { readonly state: "rejected"; readonly reason: unknown };
  result?: DevelopmentControlObservationPayload & { readonly kind: "offer-result" };
  resultSequence?: number;
  pendingFence?: OfferFenceRecord;
}

interface PhysicalDebtRecord {
  readonly root: RootRecord;
  readonly actualParent: Node;
  readonly actualNode: Node;
  readonly memberships: Set<MembershipRecord>;
  readonly obligations: Set<ActualObligation>;
  cause?: unknown;
  ended: boolean;
}

interface RetirementRecord {
  readonly proof: DevelopmentMemberRetirementProof;
  readonly member: MemberRecord;
  readonly membership: MembershipRecord;
  state: "ready-unsent" | "enqueued";
  sequence?: number;
}

const roots = new WeakMap<object, RootRecord>();
const rootDisposals = new WeakMap<object, RootDisposalRecord>();
const rootStartupLifecycles = new WeakMap<object, RootStartupLifecycleRecord>();
const retainedRootEndDebts = new Set<RootRecord>();
const members = new WeakMap<object, MemberRecord>();
const attempts = new WeakMap<object, AttemptRecord>();
const acquisitions = new WeakMap<object, AcquisitionRecord>();
const acquisitionByResource = new WeakMap<object, DevelopmentAcquisition>();
const releases = new WeakMap<object, ReleaseRecord>();
const useBindings = new WeakMap<object, UseBindingRecord>();
const moduleUsePortBindings = new WeakMap<object, UseBindingRecord>();
const developmentOwnerMembers = new WeakMap<object, DevelopmentMemberRetention>();
const ownerOriginStages = new WeakMap<object, OwnerOriginStageRecord>();
const importTickets = new WeakMap<object, ImportRecord>();
const executionSpans = new WeakMap<object, ExecutionSpanRecord>();
const originBindings = new WeakMap<object, OriginBindingRecord>();
const initialOwnerFunctionOrigins = new WeakMap<MembershipRecord, DevelopmentOriginBinding>();
const retirementProofs = new WeakMap<object, RetirementRecord>();
const physicalDebts = new WeakMap<object, PhysicalDebtRecord>();
const iteratorSteps = new WeakMap<object, IteratorStepRecord>();
const pendingChildTokens = new WeakMap<object, PendingChildRecord>();
const activeDevelopmentDefinitionFactories: DevelopmentDefinitionFactoryScopeRecord[] = [];
const activeDevelopmentOwnerFactories: DevelopmentOwnerExecutionScopeRecord[] = [];

function rootRecord(root: DevelopmentRetentionRoot): RootRecord {
  const record = roots.get(root);

  if (!record) throw new TypeError("Development retention requires the original document root");

  return record;
}

function rootDisposalRecord(handle: DevelopmentRootDisposal): RootDisposalRecord {
  const record = rootDisposals.get(handle);

  if (!record) throw new TypeError("Development disposal requires its original Runtime issuer");

  return record;
}

function rootStartupLifecycleRecord(
  handle: DevelopmentRootStartupLifecycle,
): RootStartupLifecycleRecord {
  const record = rootStartupLifecycles.get(handle);

  if (!record) throw new TypeError("Development startup cleanup requires its original core issuer");

  return record;
}

function retainedRootOwner(root: RootRecord, actualOwner: object): MemberRecord | undefined {
  const handle = root.memberHandles.get(actualOwner);
  const member = handle && members.get(handle);

  if (!member || member.root !== root || member.ownerKind !== "owner") return undefined;

  if (member.actualReceiver === actualOwner)
    return root.receivers.get(actualOwner) === member ? member : undefined;

  if (member.actualReceiver === undefined && member.ended && !root.receivers.has(actualOwner))
    return member;

  return undefined;
}

function memberRecord(member: DevelopmentMemberRetention): MemberRecord {
  const record = members.get(member);

  if (!record) throw new TypeError("Development retention requires the original Runtime receiver");

  return record;
}

function attemptRecord(attempt: DevelopmentAttemptRetention): AttemptRecord {
  const record = attempts.get(attempt);

  if (!record)
    throw new TypeError("Development retention requires the original controller attempt");

  return record;
}

function acquisitionRecord(acquisition: DevelopmentAcquisition): AcquisitionRecord {
  const record = acquisitions.get(acquisition);

  if (!record) throw new TypeError("Development retention requires the original acquisition");

  return record;
}

function releaseRecord(release: DevelopmentResourceRelease): ReleaseRecord {
  const record = releases.get(release);

  if (!record) throw new TypeError("Development retention requires the original release operation");

  return record;
}

function originRecord(root: RootRecord, assetAttemptId: string): OriginRecord {
  let origin = root.origins.get(assetAttemptId);

  if (!origin) {
    origin = {
      assetAttemptId,
      siteIds: new Set(),
      memberships: new Set(),
      obligations: new Set(),
    };
    root.origins.set(assetAttemptId, origin);
  }

  return origin;
}

function membershipKey(identity: DevelopmentMembership): string {
  if (identity.kind === "initial") return `initial\u0000${identity.assetAttemptId}`;

  return `offer\u0000${identity.offer}`;
}

function sameMembershipIdentity(
  left: DevelopmentMembership,
  right: DevelopmentMembership,
): boolean {
  if (left.kind !== right.kind) return false;

  if (left.kind === "initial" && right.kind === "initial")
    return (
      left.assetAttemptId === right.assetAttemptId &&
      samePublication(left.installedPublication, right.installedPublication)
    );

  if (left.kind === "offer" && right.kind === "offer")
    return (
      left.offer === right.offer &&
      samePublication(left.base, right.base) &&
      samePublication(left.candidate, right.candidate)
    );

  return false;
}

function identityAssetAttemptId(identity: DevelopmentMembership): string {
  return identity.kind === "initial" ? identity.assetAttemptId : identity.offer;
}

function samePublication(left: DevPublicationId, right: DevPublicationId): boolean {
  return (
    left.epoch === right.epoch &&
    left.sequence === right.sequence &&
    left.buildIdentity === right.buildIdentity
  );
}

function freezeMembership(identity: DevelopmentMembership): DevelopmentMembership {
  if (identity.kind === "initial")
    return Object.freeze({
      kind: "initial",
      installedPublication: Object.freeze({ ...identity.installedPublication }),
      assetAttemptId: identity.assetAttemptId,
    });

  return Object.freeze({
    kind: "offer",
    offer: identity.offer,
    base: Object.freeze({ ...identity.base }),
    candidate: Object.freeze({ ...identity.candidate }),
  });
}

function addManifest(
  root: RootRecord,
  value: readonly NativeImportSiteRow[],
): Map<string, NativeImportSiteRow> | undefined {
  const decoded = decodeNativeImportSites(value);

  if (!decoded) return undefined;

  const result = new Map<string, NativeImportSiteRow>();

  for (const row of decoded) {
    const prior = root.nativeSites.get(row.siteId);

    if (prior && (prior.href !== row.href || prior.assetAttemptId !== row.assetAttemptId))
      return undefined;

    root.nativeSites.set(row.siteId, prior ?? row);
    originRecord(root, row.assetAttemptId).siteIds.add(row.siteId);
    result.set(row.siteId, prior ?? row);
  }

  return result;
}

function markObservationDebt(
  root: RootRecord,
  membership: MembershipRecord | undefined,
  actual: unknown,
  cause: unknown,
  unsourcedMember?: MemberRecord,
): void {
  const debt = Object.freeze({ actual, cause });

  if (membership) membership.observationDebt.add(debt);
  else {
    root.rootObservationDebt.add(debt);
    if (unsourcedMember?.root === root) unsourcedMember.observationDebt.add(debt);
  }
}

function observeNativePromise<T>(
  root: RootRecord,
  membership: MembershipRecord | undefined,
  original: Promise<T>,
  onFulfilled: (value: T) => void,
  onRejected: (reason: unknown) => void,
  recordSubscriptionFailure = true,
): boolean {
  try {
    const chained = nativeReflectApply(nativePromiseThen, original, [
      (value: T) => {
        try {
          onFulfilled(value);
        } catch (cause) {
          markObservationDebt(root, membership, original, cause);
        }
      },
      (reason: unknown) => {
        try {
          onRejected(reason);
        } catch (cause) {
          markObservationDebt(root, membership, original, cause);
        }
      },
    ]) as Promise<unknown>;

    nativeReflectApply(nativePromiseThen, chained, [
      undefined,
      (cause: unknown) => {
        markObservationDebt(root, membership, original, cause);
      },
    ]);

    return true;
  } catch (cause) {
    if (recordSubscriptionFailure) markObservationDebt(root, membership, original, cause);
    return false;
  }
}

function attachObligation(
  root: RootRecord,
  actual: object,
  kind: ActualObligation["kind"],
  origins: readonly OriginRecord[],
  memberships: readonly MembershipRecord[],
  custodian: object,
): ActualObligation {
  const obligation: ActualObligation = {
    root,
    actual,
    kind,
    origins: Object.freeze([...new Set(origins)]),
    memberships: new Set(memberships),
    state: "pending",
    detached: false,
    originalFailures: [],
    physicalDebt: new Set(),
    observationDebt: new Set(),
    custodian,
  };

  for (const origin of obligation.origins) origin.obligations.add(obligation);
  for (const membership of obligation.memberships) membership.obligations.add(obligation);
  root.rootObligations.add(obligation);

  return obligation;
}

function detachObligation(obligation: ActualObligation): void {
  if (obligation.detached) return;

  obligation.state = "ended";
  obligation.detached = true;

  for (const origin of obligation.origins) origin.obligations.delete(obligation);
  for (const membership of obligation.memberships) membership.obligations.delete(obligation);

  for (const debt of obligation.physicalDebt) {
    debt.obligations.delete(obligation);

    if (debt.ended) for (const membership of debt.memberships) membership.physicalDebt.delete(debt);
  }

  obligation.physicalDebt.clear();

  obligation.root.rootObligations.delete(obligation);
}

function appendOrRecordDebt(
  root: RootRecord,
  payload: DevelopmentControlObservationPayload,
  membership?: MembershipRecord,
  actual?: unknown,
): number | undefined {
  const sequence = appendDevelopmentControlObservation(root.control, payload);

  if (sequence === undefined)
    markObservationDebt(
      root,
      membership,
      actual ?? payload,
      new Error("Control observation admission failed"),
    );

  return sequence;
}

function tryAppendDevelopmentOfferFence(root: RootRecord, offer: OfferRecord): void {
  const pendingFence = offer.pendingFence;

  if (
    !pendingFence ||
    pendingFence.appendAttempted ||
    pendingFence.sequence !== undefined ||
    !offer.result ||
    offer.resultSequence === undefined ||
    (offer.actualNativeAttemptStarted && !offer.originalOperation) ||
    (offer.originalOperation !== undefined && !offer.operationObserved)
  )
    return;

  if (offer.result.fence !== undefined) {
    pendingFence.appendAttempted = true;
    markObservationDebt(
      root,
      undefined,
      offer.result,
      new TypeError("A fenced offer result cannot replace its immutable original result"),
    );
    return;
  }

  const payload = Object.freeze({
    kind: "offer-result" as const,
    offer: offer.result.offer,
    base: offer.result.base,
    candidate: offer.result.candidate,
    decision: offer.result.decision,
    installedPublication: offer.result.installedPublication,
    fence: pendingFence.fence,
  });

  pendingFence.appendAttempted = true;
  const sequence = appendOrRecordDebt(root, payload, undefined, offer.result);

  if (sequence !== undefined) pendingFence.sequence = sequence;
}

function hasUnresolvedOfferThatMayChangePublication(
  root: RootRecord,
  excluded: OfferRecord,
): boolean {
  for (const offer of root.offers.values())
    if (offer !== excluded && offer.actualNativeAttemptStarted && !offer.result) return true;

  return false;
}

function memberHasUnresolvedObligations(membership: MembershipRecord): boolean {
  for (const obligation of membership.obligations)
    if (
      obligation.state !== "ended" ||
      obligation.physicalDebt.size ||
      obligation.observationDebt.size
    )
      return true;

  for (const debt of membership.physicalDebt) if (!debt.ended) return true;

  return false;
}

function finishAttemptRetention(record: AttemptRecord): void {
  if (!record.terminalObserved || record.acquisitions.size > 0) return;

  detachObligation(record.obligation);
  record.member.attempts.delete(record);
  record.membership.attempts.delete(record);
  maybeIssueRetirementProof(record.member, record.membership);
}

function maybeIssueRetirementProof(member: MemberRecord, membership: MembershipRecord): void {
  if (
    membership.retirement ||
    !membership.gateClosed ||
    membership.incomplete ||
    membership.physicalDebt.size > 0 ||
    membership.observationDebt.size > 0 ||
    member.observationDebt.size > 0 ||
    memberHasUnresolvedObligations(membership)
  )
    return;

  const ownerRetirement = membership.ownerRetirement;
  const ownerFinalTransition = membership.ownerFinalTransition;
  const joined =
    member.ownerKind === "owner"
      ? !!ownerRetirement &&
        ownerFinalTransition?.operation === ownerRetirement.operation &&
        ownerFinalTransition.cachedJoin === ownerRetirement.cachedJoin &&
        membership.ownerCachedJoinObserved &&
        membership.actualJoinObserved
      : membership.identity.kind === "offer"
        ? membership.actualJoinObserved && membership.attempts.size === 0
        : member.controllerCloseObserved && membership.actualJoinObserved;

  if (!joined) return;

  const proof = Object.freeze({}) as DevelopmentMemberRetirementProof;
  const retirement: RetirementRecord = { proof, member, membership, state: "ready-unsent" };

  membership.retirement = retirement;
  retirementProofs.set(proof, retirement);
  consumeDevelopmentMemberRetirementProof(proof);
}

function tryRootEnd(root: RootRecord): void {
  if (
    root.rootEnded ||
    !root.admissionClosed ||
    !root.lifecycleObserved ||
    root.lifecycleIncomplete
  )
    return;

  if (root.rootObservationDebt.size || root.rootObligations.size) return;
  if ([...root.physicalDebtRecords].some((debt) => !debt.ended)) return;

  for (const member of root.membersById.values()) {
    if (member.observationDebt.size) return;

    for (const membership of member.memberships.values())
      if (
        membership.observationDebt.size ||
        membership.physicalDebt.size ||
        !membership.retirement ||
        membership.retirement.state === "ready-unsent"
      )
        return;
  }

  for (const offer of root.offers.values()) {
    if (
      !offer.result ||
      offer.resultSequence === undefined ||
      (offer.actualNativeAttemptStarted && !offer.originalOperation) ||
      (offer.originalOperation !== undefined && !offer.operationObserved) ||
      (offer.pendingFence && offer.pendingFence.sequence === undefined)
    )
      return;
  }

  for (const imported of root.imports.values())
    if (imported.state !== "ended" || imported.observationDebt.size) return;

  const installedPublication = root.everMounted ? root.installedPublication : null;

  if (root.everMounted && !installedPublication) return;

  const sequence = appendOrRecordDebt(root, {
    kind: "root-ended",
    initialAssetAttemptId: root.initialAssetAttemptId,
    installedPublication,
  });

  if (sequence === undefined) {
    root.rootEndProof = "ready-unsent";
    return;
  }

  root.rootEnded = true;
  root.rootEndProof = "enqueued";
  root.rootEndSequence = sequence;
  sealDevelopmentControlSource(root.control);
}

function membershipFor(member: MemberRecord, assetAttemptId: string): MembershipRecord | undefined {
  return member.memberships.get(assetAttemptId);
}

function importedSettlement(
  imported: ImportRecord,
  outcome: "fulfilled" | "rejected",
  cause?: unknown,
): void {
  if (imported.observed) return;

  imported.observed = true;
  imported.outcome = outcome;
  imported.originalCause = cause;
  imported.state = "ended";

  const sequence = appendOrRecordDebt(
    imported.root,
    {
      kind: "import-settled",
      assetAttemptId: imported.site.assetAttemptId,
      importId: imported.importId,
      outcome,
    },
    imported.sourceMembership,
    imported.actual,
  );

  if (sequence === undefined) {
    imported.state = "incomplete";
    imported.observationDebt.add(
      cause ?? new Error("Import settlement observation was not admitted"),
    );
    for (const membership of imported.memberships) membership.observationDebt.add(imported.actual);
    imported.root.rootObservationDebt.add(imported.actual);
  } else {
    detachObligation(imported);

    for (const span of imported.sourceSpan ? [imported.sourceSpan] : []) {
      span.childImports.delete(imported);
      if (span.ended && span.childImports.size === 0) detachObligation(span);
    }
  }

  if (imported.sourceMembership)
    maybeIssueRetirementProof(imported.sourceMembership.member, imported.sourceMembership);

  tryRootEnd(imported.root);
}

/** Create the document graph before any Owner or authored module exists. */
export function createDevelopmentRetentionRoot(
  document: Document,
  control: DevelopmentControlSession,
  input: RootInput,
): DevelopmentRetentionRoot {
  if (
    !document ||
    !control ||
    !input.root ||
    input.root !== input.root.trim() ||
    readDevelopmentControlRoot(control) !== input.root ||
    !input.initialAssetAttemptId
  )
    throw new TypeError("Development retention requires the original served HTML binding");

  const rootHandle = Object.freeze({}) as DevelopmentRetentionRoot;
  const root: RootRecord = {
    handle: rootHandle,
    document,
    control,
    root: input.root,
    initialAssetAttemptId: input.initialAssetAttemptId,
    initialPublication: Object.freeze({ ...input.initialPublication }),
    origins: new Map(),
    nativeSites: new Map(),
    receivers: new WeakMap(),
    memberHandles: new WeakMap(),
    membersById: new Map(),
    attempts: new WeakMap(),
    imports: new Map(),
    useBindings: new WeakMap(),
    startupPermits: new WeakMap(),
    executionSpans: new WeakMap(),
    pendingChildren: new Map(),
    importTickets: new WeakMap(),
    acquisitions: new WeakMap(),
    releases: new WeakMap(),
    physicalDebts: new WeakMap(),
    physicalDebtRecords: new Set(),
    slotAcquisitions: new WeakMap(),
    rootObligations: new Set(),
    rootObservationDebt: new Set(),
    offers: new Map(),
    candidateSites: new WeakMap(),
    receiverIds: new Set(),
    importIds: new Set(),
    nextReceiverId: 0,
    nextImportId: 0,
    receiverIdsExhausted: false,
    importIdsExhausted: false,
    admissionClosed: false,
    lifecycleObserved: false,
    lifecycleIncomplete: false,
    lifecycleFailures: [],
    everMounted: false,
    installedPublication: null,
    rootEnded: false,
  };

  roots.set(rootHandle, root);
  originRecord(root, input.initialAssetAttemptId);

  const manifest = addManifest(root, input.nativeImportSites);

  if (!manifest)
    root.rootObservationDebt.add(
      new Error("Initial native-site manifest is incomplete or ambiguous"),
    );

  return rootHandle;
}

/** Bind the exact authentic final-site rows to the root before a module factory can run. */
export function createDevelopmentStartupUseBinding(
  rootHandle: DevelopmentRetentionRoot,
  actualBootProducer: object,
  assetAttemptId: string,
  nativeImportSites: readonly NativeImportSiteRow[],
): DevelopmentModuleUseBinding {
  const root = rootRecord(rootHandle);
  const sites = addManifest(root, nativeImportSites);
  const handle = Object.freeze({}) as DevelopmentModuleUseBinding;
  const binding: UseBindingRecord = {
    root,
    actualProducer: actualBootProducer,
    sourceAssetAttemptId: assetAttemptId,
    sites: sites ?? new Map(),
    startup: true,
  };

  if (!actualBootProducer || !root.origins.has(assetAttemptId) || !sites) {
    root.rootObservationDebt.add(
      new Error("Initial startup use binding is not tied to its admitted root manifest"),
    );
  }

  useBindings.set(handle, binding);
  return handle;
}

/** Register one original Owner or controller and its exact first membership. */
export function registerDevelopmentReceiver(
  rootHandle: DevelopmentRetentionRoot,
  receiver: object,
  ownerKind: DevelopmentOwnerKind,
  identity: DevelopmentMembership,
): DevelopmentMemberRetention {
  const root = rootRecord(rootHandle);

  if (!receiver || root.admissionClosed || root.rootEnded)
    throw new TypeError("Development receiver admission is closed");

  if (root.receivers.has(receiver))
    throw new TypeError("This actual Runtime receiver is already registered");

  if (ownerKind === "owner" && developmentOwnerMembers.has(receiver))
    throw new TypeError("This actual Owner is already registered under another retention root");

  const frozenIdentity = freezeMembership(identity);
  const assetAttemptId = identityAssetAttemptId(frozenIdentity);
  const origin = originRecord(root, assetAttemptId);
  let ownerId: number | undefined;

  if (!root.receiverIdsExhausted && root.nextReceiverId < Number.MAX_SAFE_INTEGER) {
    ownerId = ++root.nextReceiverId;
    root.receiverIds.add(ownerId);
  } else {
    root.receiverIdsExhausted = true;
  }

  const handle = Object.freeze({}) as DevelopmentMemberRetention;
  const member: MemberRecord = {
    root,
    actualReceiver: receiver,
    ownerId,
    ownerKind,
    memberships: new Map(),
    attempts: new Set(),
    observationDebt: new Set(),
    admissionClosed: false,
    controllerCloseStarted: false,
    controllerCloseObserved: false,
    controllerCloseMemberships: Object.freeze([]),
    controllerCloseFailures: [],
    controllerDispositionIncomplete: false,
    ended: false,
  };
  const key = membershipKey(frozenIdentity);
  const membership: MembershipRecord = {
    member,
    origin,
    identity: frozenIdentity,
    tupleKey: key,
    obligations: new Set(),
    physicalDebt: new Set(),
    observationDebt: new Set(),
    attempts: new Set(),
    gateClosed: false,
    actualJoinObserved: false,
    ownerCachedJoinObserved: false,
    incomplete: false,
  };

  member.memberships.set(assetAttemptId, membership);
  origin.memberships.add(membership);
  members.set(handle, member);
  root.receivers.set(receiver, member);
  root.memberHandles.set(receiver, handle);
  if (ownerKind === "owner") developmentOwnerMembers.set(receiver, handle);

  if (ownerId !== undefined) {
    root.membersById.set(ownerId, member);
    const sequence = appendOrRecordDebt(
      root,
      {
        kind: "owner-register",
        ownerId,
        ownerKind,
        membership: frozenIdentity,
      },
      membership,
      receiver,
    );

    if (sequence === undefined) member.observationDebt.add(receiver);
  } else {
    member.observationDebt.add(new RangeError("Root-scoped receiver IDs are exhausted"));
    root.rootObservationDebt.add(receiver);
  }

  return handle;
}

/** Read the source binding active while the actual generated factory registers definitions. */
export function readCurrentDevelopmentOriginBinding(): DevelopmentOriginBinding | undefined {
  const scope = activeDevelopmentDefinitionFactories.at(-1);

  return scope && !scope.closed ? scope.originBinding : undefined;
}

/** Read one exact source only inside its synchronous generated body call. */
function activeDevelopmentOwnerExecutionScope(
  actualOwner: object,
): DevelopmentOwnerExecutionScopeRecord | undefined {
  const scope = activeDevelopmentOwnerFactories.at(-1);

  if (
    !scope ||
    scope.closed ||
    scope.actualOwner !== actualOwner ||
    scope.member.actualReceiver !== actualOwner ||
    developmentOwnerMembers.get(actualOwner) !== scope.memberHandle
  )
    return undefined;

  return scope;
}

function currentDevelopmentOwnerExecutionScope(
  actualOwner: object,
): DevelopmentOwnerExecutionScopeRecord | undefined {
  const scope = activeDevelopmentOwnerExecutionScope(actualOwner);

  if (!scope || scope.member.root.receivers.get(actualOwner) !== scope.member) return undefined;

  return scope;
}

function pushDevelopmentOwnerExecutionScope<Result>(
  scope: DevelopmentOwnerExecutionScopeRecord,
  actualCallable: Function,
  actualReceiver: unknown,
  actualArguments: readonly unknown[],
): Result {
  activeDevelopmentOwnerFactories.push(scope);

  try {
    return nativeReflectApply(
      actualCallable,
      actualReceiver,
      Array.from(actualArguments),
    ) as Result;
  } finally {
    scope.closed = true;
    const index = activeDevelopmentOwnerFactories.lastIndexOf(scope);

    if (index !== -1) activeDevelopmentOwnerFactories.splice(index, 1);
  }
}

function createInitialOwnerFunctionOrigin(
  member: MemberRecord,
  membership: MembershipRecord,
): DevelopmentOriginBinding {
  let originBinding = initialOwnerFunctionOrigins.get(membership);

  if (originBinding) return originBinding;

  originBinding = Object.freeze({}) as DevelopmentOriginBinding;
  const origin: OriginBindingRecord = {
    root: member.root,
    origins: Object.freeze([membership.origin]),
    sourceMembership: membership,
    originBinding,
  };

  originBindings.set(originBinding, origin);
  initialOwnerFunctionOrigins.set(membership, originBinding);

  return originBinding;
}

function markOwnerFunctionScopeDebt(
  member: MemberRecord,
  actualOperation: object,
  cause: unknown,
  membership?: MembershipRecord,
): void {
  try {
    markObservationDebt(member.root, membership, actualOperation, cause);
  } catch {
    // Bookkeeping failures must not replace the original callable behavior.
  }
}

/** Read one exact source only inside its synchronous generated body call. */
export function readCurrentDevelopmentOwnerExecutionOrigin(
  actualOwner: object,
): { readonly membership: DevelopmentMembership; readonly assetAttemptId: string } | undefined {
  const scope = currentDevelopmentOwnerExecutionScope(actualOwner);

  if (!scope || scope.sourceSuppressed || !scope.membership || !scope.assetAttemptId)
    return undefined;

  return Object.freeze({
    membership: scope.membership.identity,
    assetAttemptId: scope.assetAttemptId,
  });
}

/** Read the exact Definition and source token only inside an authenticated synchronous callable scope. */
export function readCurrentDevelopmentOwnerFunctionCreationContext(
  actualOwner: object,
): DevelopmentOwnerFunctionCreationContext | undefined {
  const scope = currentDevelopmentOwnerExecutionScope(actualOwner);

  if (!scope || !scope.creationContext) return undefined;

  if (!scope.definition || !scope.originBinding || !scope.membership || !scope.assetAttemptId) {
    markOwnerFunctionScopeDebt(
      scope.member,
      scope.actualCallable,
      new TypeError("Callable creation context lost its exact Definition or source binding"),
      scope.membership,
    );
    return undefined;
  }

  const origin = originBindings.get(scope.originBinding);
  const source = readDevelopmentOriginMembership(scope.member.root.handle, scope.originBinding);

  if (
    scope.sourceSuppressed &&
    origin?.sourceAttempt !== undefined &&
    (origin.sourceAttempt.terminalObserved ||
      origin.sourceAttempt.membership.gateClosed ||
      scope.member.admissionClosed ||
      scope.member.root.admissionClosed ||
      scope.member.root.rootEnded)
  ) {
    markOwnerFunctionScopeDebt(
      scope.member,
      scope.actualCallable,
      new TypeError("Candidate callable creation outlived its live source admission"),
      scope.membership,
    );
    return undefined;
  }

  if (
    !origin ||
    origin.root !== scope.member.root ||
    !source ||
    source.assetAttemptId !== scope.assetAttemptId ||
    membershipKey(source.membership) !== membershipKey(scope.membership.identity)
  )
    return undefined;

  return Object.freeze({
    definition: scope.definition,
    origin: scope.originBinding,
    assetAttemptId: scope.assetAttemptId,
    membership: scope.membership.identity,
  });
}

/** Whether this Owner must not inherit a source during the current synchronous callable scope. */
export function isDevelopmentOwnerSourceSuppressed(actualOwner: object): boolean {
  for (let index = activeDevelopmentOwnerFactories.length - 1; index >= 0; index--) {
    const scope = activeDevelopmentOwnerFactories[index]!;

    if (scope.closed || scope.actualOwner !== actualOwner) continue;

    return scope.sourceSuppressed;
  }

  return false;
}

/** Invoke one actual component factory with its exact synchronous Owner source. */
export function invokeDevelopmentOwnerComponentFactory<Result>(
  actualOwner: object,
  originHandle: DevelopmentOriginBinding | undefined,
  actualFactory: Function,
  actualReceiver: unknown,
  actualArguments: readonly unknown[],
): Result {
  const memberHandle = developmentOwnerMembers.get(actualOwner);
  const member = memberHandle && memberRecord(memberHandle);
  let membership: MembershipRecord | undefined;
  let assetAttemptId: string | undefined;

  if (
    member &&
    member.ownerKind === "owner" &&
    member.actualReceiver === actualOwner &&
    member.root.receivers.get(actualOwner) === member
  ) {
    if (originHandle) {
      const source = readDevelopmentOriginMembership(member.root.handle, originHandle);
      const admitted = source && membershipFor(member, source.assetAttemptId);

      if (
        source &&
        admitted &&
        membershipKey(admitted.identity) === membershipKey(source.membership)
      ) {
        membership = admitted;
        assetAttemptId = source.assetAttemptId;
      }
    } else if (!isDevelopmentOwnerSourceSuppressed(actualOwner) && member.memberships.size === 1) {
      const only = member.memberships.entries().next().value as
        | [string, MembershipRecord]
        | undefined;

      if (
        only &&
        only[0] === member.root.initialAssetAttemptId &&
        only[1].identity.kind === "initial"
      ) {
        assetAttemptId = only[0];
        membership = only[1];
        originHandle = createInitialOwnerFunctionOrigin(member, only[1]);
      }
    }
  }

  if (!memberHandle || !member || !membership || !assetAttemptId) {
    const cause = new TypeError(
      "Component factory call lacks one exact admitted Owner source membership",
    );

    if (member) markOwnerFunctionScopeDebt(member, actualFactory, cause);
    else {
      const origin = originHandle && originBindings.get(originHandle);

      if (origin) markObservationDebt(origin.root, origin.sourceMembership, actualFactory, cause);
    }

    if (memberHandle && member) {
      const scope: DevelopmentOwnerExecutionScopeRecord = {
        actualOwner,
        memberHandle,
        member,
        actualCallable: actualFactory,
        creationContext: false,
        sourceSuppressed: true,
        closed: false,
      };

      return pushDevelopmentOwnerExecutionScope(
        scope,
        actualFactory,
        actualReceiver,
        actualArguments,
      );
    }

    return nativeReflectApply(actualFactory, actualReceiver, Array.from(actualArguments)) as Result;
  }

  const scope: DevelopmentOwnerExecutionScopeRecord = {
    actualOwner,
    memberHandle,
    member,
    membership,
    assetAttemptId,
    actualCallable: actualFactory,
    ...(typeof actualReceiver === "object" && actualReceiver !== null
      ? { definition: actualReceiver }
      : {}),
    ...(originHandle ? { originBinding: originHandle } : {}),
    creationContext:
      typeof actualReceiver === "object" && actualReceiver !== null && originHandle !== undefined,
    sourceSuppressed: false,
    closed: false,
  };

  return pushDevelopmentOwnerExecutionScope(scope, actualFactory, actualReceiver, actualArguments);
}

function isDevelopmentDefinitionFactoryOrigin(
  origin: OriginBindingRecord | undefined,
): origin is DevelopmentDefinitionFactoryOriginRecord {
  if (!origin || !origin.definitionFactoryScope) return false;

  const actualFactory = nativeObjectGetOwnPropertyDescriptor(origin, "actualFactory");

  return (
    actualFactory !== undefined &&
    "value" in actualFactory &&
    typeof actualFactory.value === "function"
  );
}

/** Invoke one exact candidate rebind only inside a creation-only, acquisition-suppressed scope. */
export function invokeDevelopmentOwnerRebind<Result>(
  actualOwner: object,
  actualCandidate: object,
  actualDefinition: object,
  originHandle: DevelopmentOriginBinding,
  actualRebind: Function,
  actualReceiver: unknown,
  actualArguments: readonly unknown[],
): Result {
  const memberHandle = developmentOwnerMembers.get(actualOwner);
  const member = memberHandle && memberRecord(memberHandle);
  const origin = originBindings.get(originHandle);
  const attempt = origin?.sourceAttempt;
  const source = member && readDevelopmentOriginMembership(member.root.handle, originHandle);

  if (
    memberHandle &&
    member &&
    member.root.receivers.get(actualOwner) === member &&
    member.actualReceiver === actualOwner &&
    member.ownerKind === "owner" &&
    isDevelopmentDefinitionFactoryOrigin(origin) &&
    origin.root === member.root &&
    origin.definitionFactoryScope.binding === origin.binding &&
    origin.definitionFactoryScope.actualFactory === origin.actualFactory &&
    attempt &&
    attempt.actualCandidate === actualCandidate &&
    !attempt.terminalObserved &&
    !attempt.membership.gateClosed &&
    !member.admissionClosed &&
    !member.root.admissionClosed &&
    !member.root.rootEnded &&
    origin.sourceAttempt === attempt &&
    origin.sourceMembership === attempt.membership &&
    source &&
    source.assetAttemptId === attempt.membership.origin.assetAttemptId &&
    membershipKey(source.membership) === membershipKey(attempt.membership.identity) &&
    typeof actualDefinition === "object" &&
    actualDefinition !== null &&
    typeof actualRebind === "function"
  ) {
    const scope: DevelopmentOwnerExecutionScopeRecord = {
      actualOwner,
      memberHandle,
      member,
      membership: attempt.membership,
      assetAttemptId: attempt.membership.origin.assetAttemptId,
      actualCallable: actualRebind,
      definition: actualDefinition,
      originBinding: originHandle,
      creationContext: true,
      sourceSuppressed: true,
      closed: false,
    };

    return pushDevelopmentOwnerExecutionScope(scope, actualRebind, actualReceiver, actualArguments);
  }

  const cause = new TypeError(
    "Candidate rebind lacks its exact live Owner, Definition, or source origin",
  );

  if (member) markOwnerFunctionScopeDebt(member, actualRebind, cause);
  else if (origin) markObservationDebt(origin.root, origin.sourceMembership, actualRebind, cause);

  if (memberHandle && member) {
    const scope: DevelopmentOwnerExecutionScopeRecord = {
      actualOwner,
      memberHandle,
      member,
      actualCallable: actualRebind,
      creationContext: false,
      sourceSuppressed: true,
      closed: false,
    };

    return pushDevelopmentOwnerExecutionScope(scope, actualRebind, actualReceiver, actualArguments);
  }

  return nativeReflectApply(actualRebind, actualReceiver, Array.from(actualArguments)) as Result;
}

/** Invoke a known function or a source-less barrier without changing its native call behavior. */
export function invokeDevelopmentOwnerCallbackWithOrigin<Result>(
  actualOwner: object,
  actualDefinition: object | undefined,
  originHandle: DevelopmentOriginBinding | undefined,
  actualCallable: Function,
  actualReceiver: unknown,
  actualArguments: readonly unknown[],
): Result {
  const memberHandle = developmentOwnerMembers.get(actualOwner);
  const member = memberHandle && memberRecord(memberHandle);
  const origin = originHandle && originBindings.get(originHandle);
  const source =
    member && originHandle
      ? readDevelopmentOriginMembership(member.root.handle, originHandle)
      : undefined;
  const membership = source && member ? membershipFor(member, source.assetAttemptId) : undefined;

  if (
    memberHandle &&
    member &&
    originHandle &&
    origin &&
    source &&
    membership &&
    member.ownerKind === "owner" &&
    member.actualReceiver === actualOwner &&
    member.root.receivers.get(actualOwner) === member &&
    origin.root === member.root &&
    membershipKey(membership.identity) === membershipKey(source.membership) &&
    typeof actualDefinition === "object" &&
    actualDefinition !== null
  ) {
    const scope: DevelopmentOwnerExecutionScopeRecord = {
      actualOwner,
      memberHandle,
      member,
      membership,
      assetAttemptId: source.assetAttemptId,
      actualCallable,
      definition: actualDefinition,
      originBinding: originHandle,
      creationContext: true,
      sourceSuppressed: false,
      closed: false,
    };

    return pushDevelopmentOwnerExecutionScope(
      scope,
      actualCallable,
      actualReceiver,
      actualArguments,
    );
  }

  if (!memberHandle || !member)
    return nativeReflectApply(
      actualCallable,
      actualReceiver,
      Array.from(actualArguments),
    ) as Result;

  const cause = new TypeError(
    "Owner callback lacks its exact registered Definition and source origin",
  );

  markOwnerFunctionScopeDebt(member, actualCallable, cause, membership);
  const scope: DevelopmentOwnerExecutionScopeRecord = {
    actualOwner,
    memberHandle,
    member,
    actualCallable,
    creationContext: false,
    sourceSuppressed: true,
    closed: false,
  };

  return pushDevelopmentOwnerExecutionScope(scope, actualCallable, actualReceiver, actualArguments);
}

/** Invoke one registered Owner callback with the source retained by its exact scheduler work. */
export function invokeDevelopmentOwnerCallback<Result>(
  actualOwner: object,
  sourceAssetAttemptId: string | undefined,
  actualCallable: Function,
  actualReceiver: unknown,
  actualArguments: readonly unknown[],
): Result {
  const memberHandle = developmentOwnerMembers.get(actualOwner);
  const member = memberHandle && memberRecord(memberHandle);
  const membership =
    member && sourceAssetAttemptId ? membershipFor(member, sourceAssetAttemptId) : undefined;

  if (
    !memberHandle ||
    !member ||
    !sourceAssetAttemptId ||
    member.ownerKind !== "owner" ||
    member.actualReceiver !== actualOwner ||
    member.root.receivers.get(actualOwner) !== member ||
    !membership
  ) {
    const cause = new TypeError(
      "Owner callback invocation lacks its exact retained source membership",
    );

    try {
      if (member) markObservationDebt(member.root, undefined, actualCallable, cause);
    } catch {
      // A source-observation failure must not replace the original callback result.
    }

    if (memberHandle && member) {
      const scope: DevelopmentOwnerExecutionScopeRecord = {
        actualOwner,
        memberHandle,
        member,
        actualCallable,
        creationContext: false,
        sourceSuppressed: true,
        closed: false,
      };

      return pushDevelopmentOwnerExecutionScope(
        scope,
        actualCallable,
        actualReceiver,
        actualArguments,
      );
    }

    return nativeReflectApply(
      actualCallable,
      actualReceiver,
      Array.from(actualArguments),
    ) as Result;
  }

  const scope: DevelopmentOwnerExecutionScopeRecord = {
    actualOwner,
    memberHandle,
    member,
    membership,
    assetAttemptId: sourceAssetAttemptId,
    actualCallable,
    creationContext: false,
    sourceSuppressed: false,
    closed: false,
  };

  return pushDevelopmentOwnerExecutionScope(scope, actualCallable, actualReceiver, actualArguments);
}

function activeDevelopmentDefinitionFactoryScope(
  port: DevelopmentModuleUsePort,
  binding: UseBindingRecord,
): DevelopmentDefinitionFactoryScopeRecord | undefined {
  for (let index = activeDevelopmentDefinitionFactories.length - 1; index >= 0; index--) {
    const scope = activeDevelopmentDefinitionFactories[index]!;

    if (!scope.closed && scope.port === port && scope.binding === binding) return scope;
  }

  return undefined;
}

function removeDevelopmentDefinitionFactorySpan(
  scope: DevelopmentDefinitionFactoryScopeRecord | undefined,
  span: ExecutionSpanRecord,
): void {
  if (!scope) return;
  const index = scope.activeSpans.lastIndexOf(span);

  if (index !== -1) scope.activeSpans.splice(index, 1);
}

/** Invoke the exact imported candidate definitions factory inside a synchronous source scope. */
export function invokeDevelopmentDefinitionsFactory<Result>(
  actualPort: DevelopmentModuleUsePort,
  actualReceiver: object,
  actualFactory: Function,
  actualArguments: readonly unknown[],
): Result {
  const binding = moduleUsePortBindings.get(actualPort);

  if (
    !binding ||
    !actualReceiver ||
    typeof actualFactory !== "function" ||
    !Array.isArray(actualArguments) ||
    !actualArguments.some((argument) => argument === actualPort)
  ) {
    const cause = new TypeError(
      "Definitions factory call requires its exact issued module-use port and callable",
    );

    if (binding) markObservationDebt(binding.root, binding.membership, actualFactory, cause);
    throw cause;
  }

  const originBinding = Object.freeze({}) as DevelopmentOriginBinding;
  const scope: DevelopmentDefinitionFactoryScopeRecord = {
    port: actualPort,
    binding,
    actualFactory,
    originBinding,
    activeSpans: [],
    closed: false,
  };
  const factoryOrigin: DevelopmentDefinitionFactoryOriginRecord = {
    root: binding.root,
    binding,
    origins: Object.freeze([originRecord(binding.root, binding.sourceAssetAttemptId)]),
    sourceMembership: binding.membership,
    sourceAttempt: binding.attempt,
    originBinding,
    actualFactory,
    definitionFactoryScope: scope,
  };

  originBindings.set(originBinding, factoryOrigin);
  activeDevelopmentDefinitionFactories.push(scope);
  let result: Result;

  try {
    result = nativeReflectApply(
      actualFactory,
      actualReceiver,
      Array.from(actualArguments),
    ) as Result;
  } finally {
    scope.closed = true;
    const index = activeDevelopmentDefinitionFactories.lastIndexOf(scope);

    if (index !== -1) activeDevelopmentDefinitionFactories.splice(index, 1);

    if (scope.activeSpans.length) {
      const cause = new TypeError(
        "Definitions factory returned while generated source spans remained active",
      );

      for (const span of scope.activeSpans)
        markObservationDebt(binding.root, span.sourceMembership, actualFactory, cause);

      scope.activeSpans.length = 0;
    }
  }

  return result;
}

/** Read the exact original document root authenticated by a definition-origin token. */
export function readDevelopmentOriginRoot(
  originHandle: DevelopmentOriginBinding,
): DevelopmentRetentionRoot | undefined {
  return originBindings.get(originHandle)?.root.handle;
}

/** Read the exact publication membership retained by an authentic definition origin. */
export function readDevelopmentOriginMembership(
  rootHandle: DevelopmentRetentionRoot,
  originHandle: DevelopmentOriginBinding,
): { readonly membership: DevelopmentMembership; readonly assetAttemptId: string } | undefined {
  const root = rootRecord(rootHandle);
  const span = originBindings.get(originHandle);

  if (!span || span.root !== root || !span.origins.length) return undefined;

  const membership =
    span.sourceMembership?.identity ??
    (span.origins.some((origin) => origin.assetAttemptId === root.initialAssetAttemptId)
      ? {
          kind: "initial" as const,
          installedPublication: root.initialPublication,
          assetAttemptId: root.initialAssetAttemptId,
        }
      : undefined);
  const assetAttemptId = membership && identityAssetAttemptId(membership);

  if (
    !membership ||
    !assetAttemptId ||
    !span.origins.some((origin) => origin.assetAttemptId === assetAttemptId)
  )
    return undefined;

  return Object.freeze({ membership, assetAttemptId });
}

/** Register a real Owner under the exact generated-definition origin that created it. */
export function registerDevelopmentOwnerFromOrigin(
  rootHandle: DevelopmentRetentionRoot,
  actualOwner: object,
  originHandle: DevelopmentOriginBinding,
): DevelopmentMemberRetention {
  const root = rootRecord(rootHandle);
  const span = originBindings.get(originHandle);

  if (!span || span.root !== root || !actualOwner)
    throw new TypeError("Owner registration requires its original generated definition origin");

  const origin = readDevelopmentOriginMembership(rootHandle, originHandle);

  if (!origin)
    throw new TypeError("Generated Owner origin lacks one exact admitted publication membership");

  const existingHandle = developmentOwnerMembers.get(actualOwner);

  if (existingHandle) {
    const existing = memberRecord(existingHandle);

    if (
      existing.root !== root ||
      existing.ownerKind !== "owner" ||
      existing.actualReceiver !== actualOwner ||
      !registerDevelopmentMembership(existingHandle, origin.membership)
    )
      throw new TypeError(
        "Generated Owner origin cannot extend a different or closed Owner membership",
      );

    return existingHandle;
  }

  return registerDevelopmentReceiver(rootHandle, actualOwner, "owner", origin.membership);
}

/** Add one exact generated origin to an already registered actual Owner receiver. */
export function registerDevelopmentOwnerMembershipFromOrigin(
  memberHandle: DevelopmentMemberRetention,
  originHandle: DevelopmentOriginBinding,
): { readonly membership: DevelopmentMembership; readonly assetAttemptId: string } {
  const member = memberRecord(memberHandle);
  const source = readDevelopmentOriginMembership(member.root.handle, originHandle);

  if (
    member.ownerKind !== "owner" ||
    !member.actualReceiver ||
    developmentOwnerMembers.get(member.actualReceiver) !== memberHandle ||
    !source ||
    !registerDevelopmentMembership(memberHandle, source.membership)
  )
    throw new TypeError(
      "Owner origin does not add one exact membership to the original Owner receiver",
    );

  return source;
}

/** Stage an exact candidate definition origin without adding it to a live Owner. */
export function stageDevelopmentOwnerOrigin(
  actualOwner: object,
  actualCandidate: object,
  originHandle: DevelopmentOriginBinding,
): DevelopmentOwnerOriginStage {
  const memberHandle = developmentOwnerMembers.get(actualOwner);
  const member = memberHandle && memberRecord(memberHandle);
  const sourceOrigin = originBindings.get(originHandle);
  const attempt = sourceOrigin?.sourceAttempt;
  const source = member && readDevelopmentOriginMembership(member.root.handle, originHandle);

  if (
    !memberHandle ||
    !member ||
    member.root.receivers.get(actualOwner) !== member ||
    member.actualReceiver !== actualOwner ||
    member.ownerKind !== "owner" ||
    !sourceOrigin ||
    sourceOrigin.root !== member.root ||
    !sourceOrigin.definitionFactoryScope ||
    sourceOrigin.definitionFactoryScope.binding !== sourceOrigin.binding ||
    !attempt ||
    attempt.actualCandidate !== actualCandidate ||
    attempt.terminalObserved ||
    attempt.membership.gateClosed ||
    member.admissionClosed ||
    member.root.admissionClosed ||
    member.root.rootEnded ||
    sourceOrigin.sourceMembership !== attempt.membership ||
    !source ||
    typeof sourceOrigin.definitionFactoryScope.actualFactory !== "function" ||
    source.assetAttemptId !== attempt.membership.origin.assetAttemptId ||
    membershipKey(source.membership) !== membershipKey(attempt.membership.identity)
  ) {
    const cause = new TypeError(
      "Candidate Owner origin does not match its live attempt and exact generated factory",
    );

    if (member) markObservationDebt(member.root, undefined, actualOwner, cause);
    throw cause;
  }

  const handle = Object.freeze({}) as DevelopmentOwnerOriginStage;

  ownerOriginStages.set(handle, {
    root: member.root,
    actualOwner,
    actualCandidate,
    memberHandle,
    member,
    attempt,
    identity: source.membership,
    assetAttemptId: source.assetAttemptId,
    sourceOrigin,
    actualFactory: sourceOrigin.definitionFactoryScope.actualFactory,
    handle,
    state: "staged",
  });

  return handle;
}

/** Commit a same-root set of staged Owner origins with one contiguous control admission. */
export function commitDevelopmentOwnerOriginsRecord(
  handles: readonly DevelopmentOwnerOriginStage[],
  publishPrepared: () => void,
): boolean {
  if (!Array.isArray(handles) || handles.length === 0 || typeof publishPrepared !== "function")
    return false;

  const stages: OwnerOriginStageRecord[] = [];
  const seenHandles = new Set<DevelopmentOwnerOriginStage>();
  const nextMemberMemberships = new Map<MemberRecord, Map<string, MembershipRecord>>();
  const nextOriginMemberships = new Map<OriginRecord, Set<MembershipRecord>>();
  const memberAssignments: {
    readonly member: MemberRecord;
    readonly memberships: Map<string, MembershipRecord>;
  }[] = [];
  const originAssignments: {
    readonly origin: OriginRecord;
    readonly memberships: Set<MembershipRecord>;
  }[] = [];
  const payloads: DevelopmentControlObservationPayload[] = [];
  let batchRoot: RootRecord | undefined;
  let batchCandidate: object | undefined;

  const recordStageDebt = (cause: unknown): void => {
    for (const stage of stages)
      markObservationDebt(stage.root, stage.attempt.membership, stage.actualOwner, cause);
  };

  for (const handle of handles) {
    const stage = ownerOriginStages.get(handle);

    if (!stage || stage.handle !== handle || stage.state !== "staged")
      throw new TypeError("Owner origin commit requires exact unconsumed candidate stages");

    if (seenHandles.has(handle)) continue;
    seenHandles.add(handle);

    if (batchRoot && (stage.root !== batchRoot || stage.actualCandidate !== batchCandidate)) {
      stages.push(stage);
      return false;
    }

    batchRoot ??= stage.root;
    batchCandidate ??= stage.actualCandidate;

    if (
      developmentOwnerMembers.get(stage.actualOwner) !== stage.memberHandle ||
      stage.root.receivers.get(stage.actualOwner) !== stage.member ||
      stage.member.actualReceiver !== stage.actualOwner ||
      stage.member.ownerKind !== "owner" ||
      stage.attempt.actualCandidate !== stage.actualCandidate ||
      stage.attempt.terminalObserved ||
      stage.attempt.membership.gateClosed ||
      stage.member.admissionClosed ||
      stage.root.admissionClosed ||
      stage.root.rootEnded
    ) {
      stages.push(stage);
      return false;
    }

    if (
      stage.member.ownerId === undefined ||
      stage.sourceOrigin.root !== stage.root ||
      stage.sourceOrigin.sourceAttempt !== stage.attempt ||
      stage.sourceOrigin.sourceMembership !== stage.attempt.membership ||
      stage.sourceOrigin.definitionFactoryScope?.binding !== stage.sourceOrigin.binding ||
      stage.sourceOrigin.definitionFactoryScope?.actualFactory !== stage.actualFactory ||
      stage.root.origins.get(stage.assetAttemptId) !== stage.attempt.membership.origin ||
      stage.assetAttemptId !== stage.attempt.membership.origin.assetAttemptId ||
      !sameMembershipIdentity(stage.identity, stage.attempt.membership.identity)
    ) {
      const cause = new TypeError(
        "Staged Owner origin lost its exact live candidate or receiver before commit",
      );

      stages.push(stage);
      recordStageDebt(cause);
      throw cause;
    }

    stages.push(stage);

    const memberBatch = nextMemberMemberships.get(stage.member);
    const existing =
      memberBatch?.get(stage.assetAttemptId) ?? stage.member.memberships.get(stage.assetAttemptId);

    if (existing) {
      if (!sameMembershipIdentity(existing.identity, stage.identity)) {
        const cause = new TypeError(
          "Staged Owner origin conflicts with an existing exact membership",
        );

        recordStageDebt(cause);
        throw cause;
      }

      continue;
    }

    const membership: MembershipRecord = {
      member: stage.member,
      origin: stage.attempt.membership.origin,
      identity: stage.identity,
      tupleKey: membershipKey(stage.identity),
      obligations: new Set(),
      physicalDebt: new Set(),
      observationDebt: new Set(),
      attempts: new Set(),
      gateClosed: false,
      actualJoinObserved: false,
      ownerCachedJoinObserved: false,
      incomplete: false,
    };
    let preparedMemberMap = memberBatch;

    if (!preparedMemberMap) {
      preparedMemberMap = new Map(stage.member.memberships);
      nextMemberMemberships.set(stage.member, preparedMemberMap);
    }

    preparedMemberMap.set(stage.assetAttemptId, membership);

    let preparedOriginSet = nextOriginMemberships.get(membership.origin);

    if (!preparedOriginSet) {
      preparedOriginSet = new Set(membership.origin.memberships);
      nextOriginMemberships.set(membership.origin, preparedOriginSet);
    }

    preparedOriginSet.add(membership);
    payloads.push({
      kind: "owner-membership",
      ownerId: stage.member.ownerId!,
      ownerKind: stage.member.ownerKind,
      membership: stage.identity,
    });
  }

  const root = batchRoot;

  if (!root) return false;

  for (const [member, memberships] of nextMemberMemberships)
    memberAssignments.push({ member, memberships });

  for (const [origin, memberships] of nextOriginMemberships)
    originAssignments.push({ origin, memberships });

  let admitted: readonly number[] | undefined;

  try {
    admitted = appendDevelopmentControlObservationBatch(root.control, payloads, () => {
      for (let index = 0; index < memberAssignments.length; index++) {
        const assignment = memberAssignments[index]!;

        assignment.member.memberships = assignment.memberships;
      }

      for (let index = 0; index < originAssignments.length; index++) {
        const assignment = originAssignments[index]!;

        assignment.origin.memberships = assignment.memberships;
      }

      for (let index = 0; index < stages.length; index++) {
        const stage = stages[index]!;

        stage.state = "committed";
        ownerOriginStages.delete(stage.handle);
      }

      publishPrepared();
    });
  } catch (cause) {
    recordStageDebt(cause);
    throw cause;
  }

  if (!admitted) {
    return false;
  }

  return true;
}

/** Admit one staged membership through the same batch path used by CodeLease publication. */
export function commitDevelopmentOwnerOrigin(handle: DevelopmentOwnerOriginStage): {
  readonly membership: DevelopmentMembership;
  readonly assetAttemptId: string;
} {
  const stage = ownerOriginStages.get(handle);

  if (!stage || stage.handle !== handle || stage.state !== "staged")
    throw new TypeError("Owner origin commit requires its exact unconsumed candidate stage");

  const result = Object.freeze({
    membership: stage.identity,
    assetAttemptId: stage.assetAttemptId,
  });

  if (!commitDevelopmentOwnerOriginsRecord([handle], () => {}))
    throw new TypeError("Staged Owner origin could not join its exact candidate membership");

  return result;
}

/** Forget an uncommitted candidate association when its actual code lease is released. */
export function rollbackDevelopmentOwnerOrigin(handle: DevelopmentOwnerOriginStage): void {
  const stage = ownerOriginStages.get(handle);

  if (!stage || stage.handle !== handle) return;
  if (stage.state === "rolled-back") return;

  if (stage.state !== "staged")
    throw new TypeError("A committed Owner origin cannot be rolled back with a failed CodeLease");

  stage.state = "rolled-back";
  ownerOriginStages.delete(handle);
}

/** Read the exact Runtime-issued handle for an already registered receiver. */
export function readDevelopmentMemberRetention(
  rootHandle: DevelopmentRetentionRoot,
  actualReceiver: object,
): DevelopmentMemberRetention | undefined {
  const root = rootRecord(rootHandle);
  const member = root.receivers.get(actualReceiver);

  if (!member || member.root !== root) return undefined;

  return root.memberHandles.get(actualReceiver);
}

/** Extend one real receiver with one exact original offer membership. */
export function registerDevelopmentMembership(
  handle: DevelopmentMemberRetention,
  identity: DevelopmentMembership,
): boolean {
  const member = memberRecord(handle);
  const root = member.root;

  if (member.admissionClosed || root.admissionClosed || root.rootEnded || !member.ownerId)
    return false;

  const frozenIdentity = freezeMembership(identity);
  const assetAttemptId = identityAssetAttemptId(frozenIdentity);
  const key = membershipKey(frozenIdentity);
  const existing = member.memberships.get(assetAttemptId);

  if (existing) return existing.tupleKey === key;

  const origin = root.origins.get(assetAttemptId);

  if (!origin) {
    member.observationDebt.add(
      Object.freeze({
        actual: member.actualReceiver ?? identity,
        cause: new TypeError("Owner membership requires its exact admitted source origin"),
      }),
    );
    return false;
  }

  const membership: MembershipRecord = {
    member,
    origin,
    identity: frozenIdentity,
    tupleKey: key,
    obligations: new Set(),
    physicalDebt: new Set(),
    observationDebt: new Set(),
    attempts: new Set(),
    gateClosed: false,
    actualJoinObserved: false,
    ownerCachedJoinObserved: false,
    incomplete: false,
  };
  const payload: DevelopmentControlObservationPayload = {
    kind: "owner-membership",
    ownerId: member.ownerId,
    ownerKind: member.ownerKind,
    membership: frozenIdentity,
  };
  const nextMemberships = new Map(member.memberships);

  nextMemberships.set(assetAttemptId, membership);
  const nextOriginMemberships = new Set(origin.memberships);

  nextOriginMemberships.add(membership);
  let sequence: number | undefined;

  try {
    sequence = appendDevelopmentControlObservation(root.control, payload);
  } catch (cause) {
    member.observationDebt.add(Object.freeze({ actual: member.actualReceiver ?? payload, cause }));
    throw cause;
  }

  if (sequence === undefined) {
    member.observationDebt.add(
      Object.freeze({
        actual: member.actualReceiver ?? payload,
        cause: new Error("Control observation admission failed"),
      }),
    );
    return false;
  }

  member.memberships = nextMemberships;
  origin.memberships = nextOriginMemberships;

  return true;
}

/** Bind one actual decoded candidate object to its authentic native-site rows. */
export function bindDevelopmentCandidateNativeSites(
  rootHandle: DevelopmentRetentionRoot,
  actualCandidate: object,
  rootId: string,
  offer: string,
  base: DevPublicationId,
  candidate: DevPublicationId,
  nativeImportSites: readonly NativeImportSiteRow[],
): boolean {
  const root = rootRecord(rootHandle);

  if (!actualCandidate || rootId !== root.root || !offer || root.admissionClosed || root.rootEnded)
    return false;

  const prior = root.offers.get(offer);

  if (
    prior &&
    (!samePublication(prior.base, base) ||
      !samePublication(prior.candidate, candidate) ||
      prior.admissionClosed)
  )
    return false;

  const sites = addManifest(root, nativeImportSites);

  if (!sites) return false;

  if (!prior)
    root.offers.set(offer, {
      offer,
      base: Object.freeze({ ...base }),
      candidate: Object.freeze({ ...candidate }),
      candidateBound: true,
      admissionClosed: false,
      actualNativeAttemptStarted: false,
      operationObserved: false,
    });

  root.candidateSites.set(actualCandidate, Object.freeze([...sites.values()]));

  return true;
}

export function readDevelopmentOfferOperationDisposition(
  rootHandle: DevelopmentRetentionRoot,
  offer: string,
  base: DevPublicationId,
  candidate: DevPublicationId,
): "absent" | "retained" | "closed" | "conflict" {
  const actualOffer = rootRecord(rootHandle).offers.get(offer);

  if (!actualOffer) return "absent";

  if (
    !samePublication(actualOffer.base, base) ||
    !samePublication(actualOffer.candidate, candidate)
  )
    return "conflict";

  return actualOffer.admissionClosed ? "closed" : "retained";
}

/** Close only one exact membership's future source entries. */
export function closeDevelopmentMembership(
  handle: DevelopmentMemberRetention,
  assetAttemptId: string,
): void {
  const member = memberRecord(handle);
  const membership = membershipFor(member, assetAttemptId);

  if (!membership)
    throw new TypeError("Development membership is not registered for this receiver");

  if (member.ownerKind === "owner" && !membership.ownerRetirement) {
    markObservationDebt(
      member.root,
      membership,
      member.actualReceiver ?? handle,
      new TypeError("Owner membership closed without its actual retirement operation"),
    );
    membership.incomplete = true;
  }

  membership.gateClosed = true;
  maybeIssueRetirementProof(member, membership);
}

/** Close a controller's future admissions before its actual cached close join settles. */
export function closeDevelopmentControllerAdmission(handle: DevelopmentMemberRetention): void {
  const member = memberRecord(handle);

  if (member.ownerKind !== "compatible-controller")
    throw new TypeError("Controller admission close requires an actual compatible controller");

  member.admissionClosed = true;
  const memberships = [...member.memberships.values()];

  for (const membership of memberships) membership.gateClosed = true;

  if (member.controllerCloseStarted) return;

  member.controllerCloseStarted = true;
  const pendingMemberships = memberships.filter((membership) => !membership.retirement);

  member.controllerCloseMemberships = Object.freeze(pendingMemberships);

  for (const membership of pendingMemberships) {
    if (member.ownerId === undefined) {
      markObservationDebt(
        member.root,
        membership,
        member.actualReceiver ?? handle,
        new RangeError("Controller ID was not admitted"),
      );
    } else {
      appendOrRecordDebt(
        member.root,
        {
          kind: "cleanup-disposition",
          ownerId: member.ownerId,
          assetAttemptId: membership.origin.assetAttemptId,
          ownerKind: member.ownerKind,
          disposition: "pending",
        },
        membership,
        member.actualReceiver,
      );
    }
  }
}

/** Install the actual controller close Promise observer; terminalization is not enough. */
export function observeDevelopmentControllerClose(
  handle: DevelopmentMemberRetention,
  actualCachedClose: Promise<unknown>,
  readDisposition: () => { readonly state: "settled" | "incomplete" },
): void {
  const member = memberRecord(handle);

  if (member.ownerKind !== "compatible-controller")
    throw new TypeError("Controller close observation requires an actual compatible controller");

  closeDevelopmentControllerAdmission(handle);
  const membership = member.memberships.values().next().value as MembershipRecord | undefined;

  if (!membership) {
    member.observationDebt.add(actualCachedClose);
    return;
  }

  const closeObligation = attachObligation(
    member.root,
    actualCachedClose,
    "controller-close",
    [membership.origin],
    [membership],
    member.actualReceiver!,
  );

  closeObligation.actualPromise = actualCachedClose;

  const observe = (failure?: unknown): void => {
    try {
      const disposition = readDisposition();

      member.controllerCloseObserved = true;
      member.controllerDispositionIncomplete = disposition.state === "incomplete";
      detachObligation(closeObligation);

      for (const current of member.controllerCloseMemberships) {
        current.actualJoinObserved = true;
        if (member.controllerDispositionIncomplete) current.incomplete = true;

        if (member.ownerId === undefined) {
          markObservationDebt(
            member.root,
            current,
            actualCachedClose,
            new RangeError("Controller ID was not admitted"),
          );
        } else {
          appendOrRecordDebt(
            member.root,
            {
              kind: "cleanup-disposition",
              ownerId: member.ownerId,
              assetAttemptId: current.origin.assetAttemptId,
              ownerKind: member.ownerKind,
              disposition: disposition.state,
            },
            current,
            actualCachedClose,
          );
        }

        maybeIssueRetirementProof(member, current);
      }

      if (failure !== undefined) member.controllerCloseFailures.push(failure);
    } catch (cause) {
      member.observationDebt.add(Object.freeze({ actualCachedClose, cause }));

      for (const current of member.memberships.values())
        current.observationDebt.add(actualCachedClose);
    } finally {
      detachObligation(closeObligation);
    }
  };

  observeNativePromise(
    member.root,
    membership,
    actualCachedClose,
    () => observe(),
    (cause) => observe(cause),
  );
}

/** Bind an actual offer-created UpdateAttempt, its original signal, and exact member. */
export function beginDevelopmentControllerAttempt(
  handle: DevelopmentMemberRetention,
  actualAttempt: object,
  actualCandidate: object,
  signal: AbortSignal,
  rootId: string,
  offer: string,
  base: DevPublicationId,
  candidate: DevPublicationId,
): DevelopmentAttemptRetention {
  const member = memberRecord(handle);
  const root = member.root;
  const assetAttemptId = offer;
  const identity: DevelopmentMembership = { kind: "offer", offer, base, candidate };

  if (rootId !== root.root || !actualCandidate || !root.candidateSites.has(actualCandidate))
    throw new TypeError(
      "Compatible attempt crossed its actual HTML root or admitted candidate object",
    );

  const knownOffer = root.offers.get(offer);

  if (
    !knownOffer ||
    !samePublication(knownOffer.base, base) ||
    !samePublication(knownOffer.candidate, candidate)
  )
    throw new TypeError("Compatible attempt has no exact admitted V6 offer binding");

  if (!actualAttempt)
    throw new TypeError("Compatible attempt requires its actual controller attempt");

  knownOffer.actualNativeAttemptStarted = true;

  if (knownOffer.admissionClosed)
    throw new TypeError("Compatible offer admission was permanently closed before preparation");

  if (!registerDevelopmentMembership(handle, identity))
    throw new Error("The exact candidate membership could not be admitted before preparation");

  const membership = membershipFor(member, assetAttemptId);

  if (!membership || !signal || member.admissionClosed || signal.aborted)
    throw new TypeError("Compatible attempt is not admitted by its original controller and signal");

  if (root.attempts.has(actualAttempt))
    throw new TypeError("This actual update attempt is already retained");

  const obligation = attachObligation(
    root,
    actualAttempt,
    "definitions",
    [membership.origin],
    [membership],
    member.actualReceiver!,
  );
  const record: AttemptRecord = {
    root,
    member,
    actualAttempt,
    actualCandidate,
    signal,
    membership,
    acquisitions: new Set(),
    obligation,
    terminalObserved: false,
  };
  const handleRecord = Object.freeze({}) as DevelopmentAttemptRetention;

  member.attempts.add(record);
  membership.attempts.add(record);
  root.attempts.set(actualAttempt, record);
  attempts.set(handleRecord, record);

  return handleRecord;
}

/** Preserve the true terminal receipt without ending this attempt's retained resources. */
export function recordDevelopmentAttemptTerminalization(
  handle: DevelopmentAttemptRetention,
  actualReceipt: object,
): void {
  const record = attemptRecord(handle);

  if (!actualReceipt) {
    markObservationDebt(
      record.root,
      record.membership,
      record.actualAttempt,
      new TypeError("Missing original attempt receipt"),
    );
    return;
  }

  let outcome: unknown;

  try {
    const descriptor = Object.getOwnPropertyDescriptor(actualReceipt, "outcome");

    if (!descriptor || !Object.prototype.hasOwnProperty.call(descriptor, "value"))
      throw new TypeError("Terminal receipt lacks its actual outcome field");

    outcome = descriptor.value;
  } catch (cause) {
    markObservationDebt(record.root, record.membership, record.actualAttempt, cause);
    return;
  }

  if (outcome !== "applied" && outcome !== "rejected") {
    markObservationDebt(
      record.root,
      record.membership,
      record.actualAttempt,
      new TypeError("Terminal receipt has an unsupported outcome"),
    );
    return;
  }

  record.terminalization = actualReceipt;
  record.terminalOutcome = outcome;

  if (outcome === "rejected") record.membership.gateClosed = true;
}

/** Observe the original cached terminal Promise after the terminalizer has settled it. */
export function observeDevelopmentAttemptTerminal(
  handle: DevelopmentAttemptRetention,
  actualTerminalPromise: Promise<unknown>,
): void {
  const record = attemptRecord(handle);

  record.obligation.actualPromise = actualTerminalPromise;

  observeNativePromise(
    record.root,
    record.membership,
    actualTerminalPromise,
    (receipt) => {
      record.terminalObserved = true;

      if (record.terminalization !== receipt) {
        markObservationDebt(
          record.root,
          record.membership,
          record.actualAttempt,
          new TypeError("Terminal Promise settled without its actual terminalization fact"),
        );
        record.membership.incomplete = true;
      } else {
        record.membership.actualJoinObserved = true;
      }

      finishAttemptRetention(record);
    },
    (cause) => {
      record.terminalObserved = true;
      record.terminalObservationDebt = cause;
      record.membership.incomplete = true;
      record.membership.actualJoinObserved = true;
      finishAttemptRetention(record);
    },
  );
}

/** Bind the actual Owner operation before closing its membership or invoking cleanup. */
export function beginDevelopmentOwnerRetirement(
  handle: DevelopmentMemberRetention,
  assetAttemptId: string,
  actualOperation: object,
  actualCachedJoin: Promise<unknown>,
): void {
  const member = memberRecord(handle);
  const membership = membershipFor(member, assetAttemptId);

  if (!membership || member.ownerKind !== "owner" || !actualOperation || !actualCachedJoin) {
    markObservationDebt(
      member.root,
      membership,
      actualOperation ?? handle,
      new TypeError(
        "Owner retirement requires its actual operation, cached join, and exact membership",
      ),
    );
    if (membership) membership.incomplete = true;

    return;
  }

  if (membership.ownerRetirement) {
    if (
      membership.ownerRetirement.operation === actualOperation &&
      membership.ownerRetirement.cachedJoin === actualCachedJoin
    )
      return;

    markObservationDebt(
      member.root,
      membership,
      actualOperation,
      new TypeError("Owner membership was bound to a different retirement operation"),
    );
    membership.incomplete = true;

    return;
  }

  if (membership.retirement) {
    markObservationDebt(
      member.root,
      membership,
      actualOperation,
      new TypeError("Owner retirement began after its membership proof was issued"),
    );
    membership.incomplete = true;

    return;
  }

  const obligation = attachObligation(
    member.root,
    actualOperation,
    "owner-cleanup",
    [membership.origin],
    [membership],
    member.actualReceiver ?? actualOperation,
  );

  obligation.actualPromise = actualCachedJoin;
  membership.ownerRetirement = {
    operation: actualOperation,
    cachedJoin: actualCachedJoin,
    obligation,
  };
  member.admissionClosed = true;
  membership.gateClosed = true;

  if (member.ownerId === undefined) {
    markObservationDebt(
      member.root,
      membership,
      actualOperation,
      new RangeError("Owner ID was not admitted"),
    );
  } else {
    appendOrRecordDebt(
      member.root,
      {
        kind: "cleanup-disposition",
        ownerId: member.ownerId,
        assetAttemptId,
        ownerKind: member.ownerKind,
        disposition: "pending",
      },
      membership,
      actualOperation,
    );
  }
}

/** Record the actual Owner final transition after its cached operation fixes the result. */
export function recordDevelopmentOwnerFinalTransition(
  handle: DevelopmentMemberRetention,
  assetAttemptId: string,
  actualOperation: object,
  actualCachedJoin: Promise<unknown>,
  outcome: DevelopmentOwnerFinalOutcome,
): void {
  const member = memberRecord(handle);
  const membership = membershipFor(member, assetAttemptId);
  const retirement = membership?.ownerRetirement;

  if (
    !membership ||
    member.ownerKind !== "owner" ||
    !actualOperation ||
    !actualCachedJoin ||
    !retirement ||
    retirement.operation !== actualOperation ||
    retirement.cachedJoin !== actualCachedJoin ||
    membership.ownerFinalTransition ||
    membership.retirement
  )
    throw new TypeError("Owner final transition requires its exact started retirement operation");

  const finalOutcome =
    outcome.state === "settled"
      ? Object.freeze({ state: "settled" as const, failures: Object.freeze([...outcome.failures]) })
      : Object.freeze({ state: "incomplete" as const, cause: outcome.cause });

  membership.ownerFinalTransition = Object.freeze({
    operation: actualOperation,
    cachedJoin: actualCachedJoin,
    outcome: finalOutcome,
  });
  member.admissionClosed = true;
  membership.gateClosed = true;

  if (outcome.state === "incomplete") membership.incomplete = true;

  if (member.ownerId === undefined) {
    markObservationDebt(
      member.root,
      membership,
      actualOperation,
      new RangeError("Owner ID was not admitted"),
    );
  } else {
    appendOrRecordDebt(
      member.root,
      {
        kind: "cleanup-disposition",
        ownerId: member.ownerId,
        assetAttemptId,
        ownerKind: member.ownerKind,
        disposition: outcome.state,
      },
      membership,
      actualOperation,
    );
  }

  maybeIssueRetirementProof(member, membership);
}

/** Record settlement from the Owner issuer after it invokes the original native Promise resolver. */
export function observeDevelopmentOwnerJoin(
  handle: DevelopmentMemberRetention,
  assetAttemptId: string,
  actualOperation: object,
  actualCachedJoin: Promise<unknown>,
): void {
  const member = memberRecord(handle);
  const membership = membershipFor(member, assetAttemptId);

  const retirement = membership?.ownerRetirement;
  const finalTransition = membership?.ownerFinalTransition;

  if (
    !membership ||
    member.ownerKind !== "owner" ||
    !retirement ||
    membership.ownerCachedJoinObserved ||
    retirement.operation !== actualOperation ||
    retirement.cachedJoin !== actualCachedJoin ||
    !finalTransition ||
    finalTransition.operation !== actualOperation ||
    finalTransition.cachedJoin !== actualCachedJoin
  )
    throw new TypeError(
      "Owner settlement witness requires its exact started and finalized operation",
    );

  membership.ownerCachedJoinObserved = true;
  membership.actualJoinObserved = true;
  detachObligation(retirement.obligation);
  maybeIssueRetirementProof(member, membership);
  tryRootEnd(member.root);
}

/** Prepare a private use binding for a real Owner's exact asset membership. */
export function createDevelopmentMemberUseBinding(
  memberHandle: DevelopmentMemberRetention,
  actualProducer: object,
  assetAttemptId: string,
  nativeImportSites: readonly NativeImportSiteRow[],
): DevelopmentModuleUseBinding {
  const member = memberRecord(memberHandle);
  const membership = membershipFor(member, assetAttemptId);
  const sites = addManifest(member.root, nativeImportSites);
  const handle = Object.freeze({}) as DevelopmentModuleUseBinding;

  if (!membership || !sites || !actualProducer) {
    markObservationDebt(
      member.root,
      membership,
      actualProducer,
      new TypeError("Use binding lacks its actual member or site map"),
    );
    useBindings.set(handle, {
      root: member.root,
      actualProducer: actualProducer ?? member.actualReceiver,
      sourceAssetAttemptId: assetAttemptId,
      membership,
      sites: new Map(),
      startup: false,
    });
    return handle;
  }

  useBindings.set(handle, {
    root: member.root,
    actualProducer,
    sourceAssetAttemptId: assetAttemptId,
    membership,
    sites,
    startup: false,
  });

  return handle;
}

/** Bind one retained attempt to the exact decoded offer and its admitted final-site map. */
export function createDevelopmentAttemptUseBinding(
  attemptHandle: DevelopmentAttemptRetention,
  actualProducer: object,
): DevelopmentModuleUseBinding {
  const attempt = attemptRecord(attemptHandle);
  const root = attempt.root;
  const candidateSites = root.candidateSites.get(attempt.actualCandidate);
  const handle = Object.freeze({}) as DevelopmentModuleUseBinding;

  if (
    !candidateSites ||
    !actualProducer ||
    attempt.terminalObserved ||
    attempt.membership.gateClosed
  ) {
    markObservationDebt(
      root,
      attempt.membership,
      actualProducer,
      new TypeError("Attempt use binding lacks its admitted candidate or live source"),
    );
    useBindings.set(handle, {
      root,
      actualProducer: actualProducer ?? attempt.actualAttempt,
      sourceAssetAttemptId: attempt.membership.origin.assetAttemptId,
      membership: attempt.membership,
      attempt,
      sites: new Map(),
      startup: false,
    });
    return handle;
  }

  const sites = new Map<string, NativeImportSiteRow>();

  for (const site of candidateSites) {
    if (root.nativeSites.get(site.siteId) !== site) {
      markObservationDebt(
        root,
        attempt.membership,
        actualProducer,
        new TypeError("Attempt site does not belong to the admitted candidate manifest"),
      );
      useBindings.set(handle, {
        root,
        actualProducer,
        sourceAssetAttemptId: attempt.membership.origin.assetAttemptId,
        membership: attempt.membership,
        attempt,
        sites: new Map(),
        startup: false,
      });
      return handle;
    }

    sites.set(site.siteId, site);
  }

  useBindings.set(handle, {
    root,
    actualProducer,
    sourceAssetAttemptId: attempt.membership.origin.assetAttemptId,
    membership: attempt.membership,
    attempt,
    sites,
    startup: false,
  });

  return handle;
}

/** Create an opaque root-scoped permit for an actual startup or loader import. */
export function createDevelopmentStartupOrLoaderPermit(
  bindingHandle: DevelopmentModuleUseBinding,
): DevelopmentStartupOrLoaderPermit {
  const binding = useBindings.get(bindingHandle);

  if (!binding)
    throw new TypeError("Startup or loader permit requires an original Runtime use binding");

  const permit = Object.freeze({}) as DevelopmentStartupOrLoaderPermit;

  binding.root.startupPermits.set(permit, binding);

  return permit;
}

function requireDevelopmentModuleUseBinding(
  bindingHandle: DevelopmentModuleUseBinding,
): UseBindingRecord {
  const binding = useBindings.get(bindingHandle);

  if (!binding) throw new TypeError("Module-use port requires an actual Runtime-issued binding");

  return binding;
}

/** Create the exact private compiler port tied to this actual source, member, and manifest. */
export function createDevelopmentModuleUsePort(
  bindingHandle: DevelopmentModuleUseBinding,
): DevelopmentModuleUsePort {
  const binding = requireDevelopmentModuleUseBinding(bindingHandle);

  const root = binding.root;
  let issuedPort: DevelopmentModuleUsePort | undefined;

  const createSpan = (actualCallable: Function): DevelopmentExecutionSpan => {
    const membership = binding.membership;
    const span = Object.freeze({}) as DevelopmentExecutionSpan;
    const originBinding = Object.freeze({}) as DevelopmentOriginBinding;
    const obligation = attachObligation(
      root,
      span,
      "execution",
      [originRecord(root, binding.sourceAssetAttemptId)],
      membership ? [membership] : [],
      binding.attempt?.actualAttempt ?? membership?.member.actualReceiver ?? binding.actualProducer,
    );
    const record: ExecutionSpanRecord = Object.assign(obligation, {
      binding,
      originBinding,
      callable: actualCallable,
      sourceMembership: membership,
      sourceAttempt: binding.attempt,
      startup: binding.startup,
      ended: false,
      childImports: new Set<ImportRecord>(),
    });

    root.executionSpans.set(span, record);
    executionSpans.set(span, record);
    originBindings.set(originBinding, record);

    return span;
  };

  const removePendingChild = (pending: PendingChildRecord): void => {
    const siblings = root.pendingChildren.get(pending.actualCallee);
    const index = siblings?.lastIndexOf(pending) ?? -1;

    if (index !== -1) siblings!.splice(index, 1);
    if (siblings?.length === 0) root.pendingChildren.delete(pending.actualCallee);
  };

  const currentPendingChild = (actualCallable: Function): PendingChildRecord | undefined => {
    const siblings = root.pendingChildren.get(actualCallable);

    while (siblings?.length) {
      const pending = siblings[siblings.length - 1]!;

      if (pending.state === "pending") return pending;

      siblings.pop();
    }

    if (siblings?.length === 0) root.pendingChildren.delete(actualCallable);

    return undefined;
  };

  function enter(actualCallable: Function): DevelopmentExecutionSpan;
  function enter(parentSpan: object, actualCallee: Function): DevelopmentPendingChildToken;
  function enter(actualCallableOrParent: Function | object, actualCallee?: Function): object {
    if (arguments.length === 2) {
      const parentSpan = root.executionSpans.get(actualCallableOrParent);

      if (
        typeof actualCallee !== "function" ||
        !parentSpan ||
        parentSpan.ended ||
        parentSpan.binding !== binding ||
        parentSpan.actual !== actualCallableOrParent
      ) {
        markObservationDebt(
          root,
          binding.membership,
          actualCallableOrParent,
          new TypeError(
            "Qualified child reservation requires this port's exact live parent span and callee",
          ),
        );
        throw new TypeError(
          "Qualified child reservation requires this port's exact live parent span and callee",
        );
      }

      const token = Object.freeze({}) as DevelopmentPendingChildToken;
      const membership = parentSpan.sourceMembership;
      const origin = originRecord(root, parentSpan.binding.sourceAssetAttemptId);
      const obligation = attachObligation(
        root,
        token,
        "pending-child",
        [origin],
        membership ? [membership] : [],
        parentSpan.sourceAttempt?.actualAttempt ??
          membership?.member.actualReceiver ??
          parentSpan.binding.actualProducer,
      );
      const pending: PendingChildRecord = {
        root,
        token,
        parent: parentSpan,
        actualCallee,
        issuedBy: binding,
        obligation,
        state: "pending",
        leaveObserved: false,
      };
      const siblings = root.pendingChildren.get(actualCallee) ?? [];

      siblings.push(pending);
      root.pendingChildren.set(actualCallee, siblings);
      pendingChildTokens.set(token, pending);

      return token;
    }

    const actualCallable = actualCallableOrParent as Function;
    const membership = binding.membership;

    if (typeof actualCallable !== "function") {
      markObservationDebt(
        root,
        membership,
        actualCallable,
        new TypeError("Generated callable entry requires its actual function"),
      );
      throw new TypeError("Generated callable entry requires its actual function");
    }

    const pending = currentPendingChild(actualCallable);

    if (
      pending &&
      (pending.root !== root ||
        pending.parent.ended ||
        root.executionSpans.get(pending.parent.actual) !== pending.parent)
    ) {
      pending.state = "cancelled";
      removePendingChild(pending);
      detachObligation(pending.obligation);
      markObservationDebt(
        root,
        pending.parent.sourceMembership,
        pending.token,
        new TypeError("Qualified child reservation lost its exact active parent span"),
      );
      throw new TypeError("Qualified child reservation lost its exact active parent span");
    }

    if (!pending && (root.admissionClosed || (membership && membership.gateClosed))) {
      markObservationDebt(
        root,
        membership,
        actualCallable,
        new TypeError("Generated callable entered after its actual source gate closed"),
      );
      throw new TypeError("Generated callable is outside its retained source generation");
    }

    const span = createSpan(actualCallable);
    const spanRecord = root.executionSpans.get(span);
    const factoryScope = issuedPort && activeDevelopmentDefinitionFactoryScope(issuedPort, binding);

    if (factoryScope && spanRecord) {
      factoryScope.activeSpans.push(spanRecord);
      spanRecord.definitionFactoryScope = factoryScope;
    }

    if (pending) {
      pending.state = "consumed";
      removePendingChild(pending);
      detachObligation(pending.obligation);
    }

    return span;
  }

  function leave(actualSpan: object, actualEnd: object): void;
  function leave(pendingChild: object): void;
  function leave(actualSpanOrChild: object, actualEnd?: object): void {
    if (arguments.length === 1) {
      const pending = pendingChildTokens.get(actualSpanOrChild);

      if (
        !pending ||
        pending.root !== root ||
        pending.issuedBy !== binding ||
        pending.token !== actualSpanOrChild
      ) {
        markObservationDebt(
          root,
          binding.membership,
          actualSpanOrChild,
          new TypeError("Pending child cancellation requires this root's exact issued token"),
        );
        throw new TypeError("Pending child cancellation requires this root's exact issued token");
      }

      if (pending.state === "consumed") return;

      if (pending.state !== "pending" || pending.leaveObserved) {
        markObservationDebt(
          root,
          pending.parent.sourceMembership,
          pending.token,
          new TypeError("Pending child token was already cancelled or reused"),
        );
        throw new TypeError("Pending child token was already cancelled or reused");
      }

      pending.leaveObserved = true;
      pending.state = "cancelled";
      removePendingChild(pending);
      detachObligation(pending.obligation);

      if (pending.parent.sourceMembership)
        maybeIssueRetirementProof(
          pending.parent.sourceMembership.member,
          pending.parent.sourceMembership,
        );

      tryRootEnd(root);

      return;
    }

    const span = root.executionSpans.get(actualSpanOrChild);

    if (
      !span ||
      span.ended ||
      span.binding !== binding ||
      span.sourceMembership !== binding.membership ||
      span.sourceAttempt !== binding.attempt ||
      span.startup !== binding.startup ||
      actualEnd === undefined
    ) {
      markObservationDebt(
        root,
        binding.membership,
        actualSpanOrChild,
        new TypeError("Execution end does not match its issued span"),
      );
      throw new TypeError("Execution end does not match its issued span");
    }

    span.ended = true;
    span.actualEnd = actualEnd;
    removeDevelopmentDefinitionFactorySpan(span.definitionFactoryScope, span);

    if (span.childImports.size === 0) detachObligation(span);

    if (span.sourceMembership)
      maybeIssueRetirementProof(span.sourceMembership.member, span.sourceMembership);

    tryRootEnd(root);
  }

  const reserve = (actualSpanOrPermit: object, siteId: string): object => {
    let span: ExecutionSpanRecord | undefined;
    let startupBinding: UseBindingRecord | undefined;

    if (typeof siteId !== "string" || !/^[0-9a-f]{64}$/.test(siteId))
      throw new TypeError("Native import requires one exact admitted 64-character site identity");

    if (root.executionSpans.has(actualSpanOrPermit)) {
      span = root.executionSpans.get(actualSpanOrPermit);

      if (
        !span ||
        span.ended ||
        span.sourceMembership !== binding.membership ||
        span.sourceAttempt !== binding.attempt
      )
        throw new TypeError("Native import span does not belong to this issued module-use port");
    } else {
      startupBinding = root.startupPermits.get(actualSpanOrPermit);

      if (!startupBinding || startupBinding !== binding)
        throw new TypeError("Native import requires this root's actual startup or loader permit");

      if (
        root.admissionClosed ||
        (binding.membership && binding.membership.gateClosed) ||
        (binding.attempt && binding.attempt.member.admissionClosed)
      ) {
        markObservationDebt(
          root,
          binding.membership,
          binding.actualProducer,
          new TypeError("Loader import started after its actual source admission closed"),
        );
        throw new TypeError("Loader import started after its actual source admission closed");
      }
    }

    const site = binding.sites.get(siteId);

    if (!site || root.nativeSites.get(siteId) !== site) {
      markObservationDebt(
        root,
        binding.membership,
        actualSpanOrPermit,
        new TypeError("Native import site is absent from the authenticated final manifest"),
      );
      throw new TypeError("Native import site is absent from the authenticated final manifest");
    }

    if (root.importIdsExhausted || root.nextImportId >= Number.MAX_SAFE_INTEGER) {
      root.importIdsExhausted = true;
      markObservationDebt(
        root,
        binding.membership,
        actualSpanOrPermit,
        new RangeError("Root-scoped native import IDs are exhausted"),
      );
      throw new RangeError("Root-scoped native import IDs are exhausted");
    }

    const importId = root.nextImportId + 1;
    const startObservation: DevelopmentControlObservationPayload = {
      kind: "import-started",
      assetAttemptId: site.assetAttemptId,
      importId,
      siteId: site.siteId,
      href: site.href,
    };

    if (!canAdmitDevelopmentControlObservation(root.control, startObservation)) {
      markObservationDebt(
        root,
        binding.membership,
        actualSpanOrPermit,
        new RangeError("Native import observation or canonical ACK exceeds its byte budget"),
      );
      throw new RangeError("Native import refused before its observation sequence or callout");
    }

    root.nextImportId = importId;
    root.importIds.add(importId);

    const sequence = appendDevelopmentControlObservation(root.control, startObservation);

    if (sequence === undefined) {
      markObservationDebt(
        root,
        binding.membership,
        actualSpanOrPermit,
        new Error("Native import start observation could not be admitted"),
      );
      throw new Error("Native import was refused before its callout");
    }

    const ticket = Object.freeze({}) as DevelopmentImportTicket;
    const memberships = binding.membership ? [binding.membership] : [];
    const imported: ImportRecord = Object.assign(
      attachObligation(
        root,
        ticket,
        "native-import",
        [originRecord(root, site.assetAttemptId)],
        memberships,
        binding.attempt?.actualAttempt ??
          binding.membership?.member.actualReceiver ??
          binding.actualProducer,
      ),
      {
        importId,
        site,
        sourceMembership: binding.membership,
        sourceAttempt: binding.attempt,
        sourceSpan: span,
        startup: binding.startup,
        observed: false,
        observerInstalled: false,
      },
    );

    root.imports.set(importId, imported);
    root.importTickets.set(ticket, imported);
    importTickets.set(ticket, imported);

    if (span) span.childImports.add(imported);

    return ticket;
  };

  const observe = (ticket: object, original: Promise<unknown>): void => {
    const imported = root.importTickets.get(ticket);

    if (
      !imported ||
      imported.sourceMembership !== binding.membership ||
      imported.sourceAttempt !== binding.attempt ||
      imported.observed ||
      imported.observerInstalled ||
      !original
    ) {
      markObservationDebt(
        root,
        binding.membership,
        ticket,
        new TypeError("Native import observation does not match its issued ticket"),
      );
      throw new TypeError("Native import observation does not match its issued ticket");
    }

    imported.observerInstalled = true;
    imported.actualPromise = original;
    const subscribed = observeNativePromise(
      root,
      imported.sourceMembership,
      original,
      () => importedSettlement(imported, "fulfilled"),
      (cause) => importedSettlement(imported, "rejected", cause),
    );

    if (!subscribed) imported.observationDebt.add(original);
  };

  const threw = (ticket: object, originalCause: unknown): void => {
    const imported = root.importTickets.get(ticket);

    if (
      !imported ||
      imported.sourceMembership !== binding.membership ||
      imported.sourceAttempt !== binding.attempt ||
      imported.observed ||
      imported.observerInstalled
    ) {
      markObservationDebt(
        root,
        binding.membership,
        ticket,
        new TypeError("Native import throw does not match its issued ticket"),
      );
      throw new TypeError("Native import throw does not match its issued ticket");
    }

    imported.observerInstalled = true;
    importedSettlement(imported, "rejected", originalCause);
  };

  issuedPort = Object.freeze({ enter, leave, reserve, observe, threw });
  moduleUsePortBindings.set(issuedPort, binding);

  return issuedPort;
}

function makeAcquisition(
  root: RootRecord,
  member: MemberRecord,
  attempt: AttemptRecord | undefined,
  kind: DevelopmentAcquisitionKind,
  actualCall: object,
  origins: readonly OriginRecord[],
  memberships: readonly MembershipRecord[],
): DevelopmentAcquisition {
  if (!actualCall || !origins.length || !memberships.length)
    throw new TypeError(
      "Acquisition requires its actual call, source origins, and retained memberships",
    );

  const handle = Object.freeze({}) as DevelopmentAcquisition;
  // Release and transfer must use the same object registered in the obligation sets.
  const acquisition: AcquisitionRecord = Object.assign(
    attachObligation(
      root,
      actualCall,
      kind,
      origins,
      memberships,
      attempt?.actualAttempt ?? member.actualReceiver!,
    ),
    { handle, member, attempt, acquisitionKind: kind, actualCall },
  );

  attempt?.acquisitions.add(acquisition);
  acquisitions.set(handle, acquisition);

  return handle;
}

/** Reserve one actual controller-owned acquisition before its original call. */
export function beginDevelopmentAttemptAcquisition(
  attemptHandle: DevelopmentAttemptRetention,
  kind: DevelopmentAcquisitionKind,
  actualCall: object,
  originAssetAttemptIds?: readonly string[],
): DevelopmentAcquisition {
  const attempt = attemptRecord(attemptHandle);
  const admittedOrigins = originAssetAttemptIds ?? [attempt.membership.origin.assetAttemptId];

  if (!admittedOrigins.length)
    throw new TypeError("Controller acquisition requires at least one actual origin");

  const origins = admittedOrigins.map((assetAttemptId) => {
    const origin = attempt.root.origins.get(assetAttemptId);

    if (!origin)
      throw new TypeError("Controller acquisition origin is not part of this actual root");

    return origin;
  });

  return makeAcquisition(attempt.root, attempt.member, attempt, kind, actualCall, origins, [
    attempt.membership,
  ]);
}

/** Reserve an Owner-originated capture, slot, work item, late task, or lease before its call. */
export function beginDevelopmentMemberAcquisition(
  memberHandle: DevelopmentMemberRetention,
  assetAttemptId: string,
  kind: DevelopmentAcquisitionKind,
  actualCall: object,
  originAssetAttemptIds: readonly string[] = [assetAttemptId],
): DevelopmentAcquisition {
  const member = memberRecord(memberHandle);
  const sourceMembership = membershipFor(member, assetAttemptId);

  if (member.actualReceiver && isDevelopmentOwnerSourceSuppressed(member.actualReceiver)) {
    const cause = new TypeError(
      "Owner acquisition is suppressed inside a source-less callback scope",
    );

    markOwnerFunctionScopeDebt(member, actualCall, cause);
    throw cause;
  }

  if (
    !sourceMembership ||
    !member.actualReceiver ||
    member.admissionClosed ||
    sourceMembership.gateClosed ||
    !actualCall
  )
    throw new TypeError("Owner acquisition requires its live original membership and call");

  const memberships = originAssetAttemptIds.map((originId) => {
    const membership = membershipFor(member, originId);

    if (!membership || membership.gateClosed)
      throw new TypeError("Owner acquisition origin lacks its live exact membership");

    return membership;
  });
  const origins = memberships.map((membership) => membership.origin);

  return makeAcquisition(member.root, member, undefined, kind, actualCall, origins, memberships);
}

function finishAcquisition(acquisition: AcquisitionRecord): void {
  acquisition.attempt?.acquisitions.delete(acquisition);

  if (acquisition.slot) {
    const slot = acquisition.root.slotAcquisitions.get(acquisition.slot);

    slot?.delete(acquisition.handle);

    if (slot?.size === 0) acquisition.root.slotAcquisitions.delete(acquisition.slot);
    acquisition.slot = undefined;
  }

  for (const membership of acquisition.memberships)
    maybeIssueRetirementProof(membership.member, membership);

  if (acquisition.attempt) finishAttemptRetention(acquisition.attempt);

  tryRootEnd(acquisition.root);
}

const completedWorkKinds = new Set<DevelopmentAcquisitionKind>([
  "work",
  "late-task",
  "effect-cleanup",
]);

/** Observe the same native Promise returned by an actual acquisition or owned task. */
export function observeDevelopmentAcquisition(
  handle: DevelopmentAcquisition,
  original: Promise<unknown>,
): void {
  const acquisition = acquisitionRecord(handle);
  const membership = acquisition.memberships.values().next().value as MembershipRecord | undefined;

  acquisition.actualPromise = original;

  observeAcquisitionPromise(acquisition, membership, original, true);
}

function observeAcquisitionPromise(
  acquisition: AcquisitionRecord,
  membership: MembershipRecord | undefined,
  original: Promise<unknown>,
  recordSubscriptionFailure: boolean,
): boolean {
  acquisition.actualPromise = original;

  return observeNativePromise(
    acquisition.root,
    membership,
    original,
    (resource) => {
      if (completedWorkKinds.has(acquisition.acquisitionKind)) {
        acquisition.originalFailures = [];
        detachObligation(acquisition);
        finishAcquisition(acquisition);
        return;
      }

      if ((typeof resource !== "object" || resource === null) && typeof resource !== "function") {
        acquisition.state = "incomplete";
        for (const current of acquisition.memberships) current.incomplete = true;
        return;
      }

      const actualResource = resource as object;
      const existing = acquisitionByResource.get(actualResource);

      if (existing && existing !== acquisition.handle) {
        acquisition.state = "incomplete";
        for (const current of acquisition.memberships) current.incomplete = true;
        return;
      }

      acquisition.actualResource = actualResource;
      acquisition.state = "live";
      acquisitionByResource.set(actualResource, acquisition.handle);
    },
    (cause) => {
      acquisition.originalFailures = Object.freeze([cause]);
      detachObligation(acquisition);
      finishAcquisition(acquisition);
    },
    recordSubscriptionFailure,
  );
}

/** Observe a cleanup result only when the captured native Promise intrinsic accepts it. */
export function observeDevelopmentWorkResultIfNativePromise(
  handle: DevelopmentAcquisition,
  actualResult: unknown,
): boolean {
  const acquisition = acquisitionRecord(handle);

  if (!completedWorkKinds.has(acquisition.acquisitionKind) || acquisition.state !== "pending")
    throw new TypeError(
      "Optional native Promise observation requires its original pending work call",
    );

  if (
    (typeof actualResult !== "object" || actualResult === null) &&
    typeof actualResult !== "function"
  )
    return false;

  const membership = acquisition.memberships.values().next().value as MembershipRecord | undefined;
  const observed = observeAcquisitionPromise(
    acquisition,
    membership,
    actualResult as Promise<unknown>,
    false,
  );

  if (observed) return true;

  let hasNativePromisePrototype = false;

  try {
    hasNativePromisePrototype = nativeReflectApply(
      nativeFunctionHasInstance,
      nativePromiseConstructor,
      [actualResult],
    ) as boolean;
  } catch (cause) {
    markObservationDebt(acquisition.root, membership, actualResult, cause);

    return true;
  }

  if (!hasNativePromisePrototype) return false;

  markObservationDebt(
    acquisition.root,
    membership,
    actualResult,
    new TypeError("The native Promise reaction could not be installed"),
  );

  return true;
}

/** Observe the original Promise returned by a controller acquisition call. */
export function observeDevelopmentAttemptAcquisition(
  handle: DevelopmentAcquisition,
  original: Promise<object>,
): void {
  observeDevelopmentAcquisition(handle, original);
}

/** Record the exact object returned synchronously by a real acquisition call. */
export function recordDevelopmentSynchronousAcquisition(
  handle: DevelopmentAcquisition,
  actualResource: object,
): void {
  const acquisition = acquisitionRecord(handle);

  if (!actualResource || acquisition.state !== "pending")
    throw new TypeError(
      "Synchronous acquisition requires its original pending call and returned object",
    );

  const existing = acquisitionByResource.get(actualResource);

  if (existing && existing !== handle)
    throw new TypeError("The actual resource object already has an independent live acquisition");

  acquisition.actualResource = actualResource;
  acquisition.state = "live";
  acquisitionByResource.set(actualResource, handle);
}

/** Bind the exact source call before advancing one captured native generator. */
export function beginDevelopmentIteratorStep(
  handle: DevelopmentAcquisition,
  actualIterator: object,
  actualCall: Function,
): DevelopmentIteratorStep {
  const acquisition = acquisitionRecord(handle);

  if (
    acquisition.acquisitionKind !== "capture" ||
    acquisition.state !== "live" ||
    acquisition.actualResource !== actualIterator ||
    acquisitionByResource.get(actualIterator) !== handle ||
    acquisition.releaseInFlight ||
    typeof actualCall !== "function" ||
    acquisition.iteratorStepInFlight
  )
    throw new TypeError(
      "Iterator step requires the exact live captured generator and one original method call",
    );

  const step = Object.freeze({}) as DevelopmentIteratorStep;

  acquisition.iteratorStepInFlight = step;
  iteratorSteps.set(step, { acquisition, iterator: actualIterator, actualCall });

  return step;
}

/** Observe one exact generator result and release its capture only for `done: true`. */
export function observeDevelopmentIteratorStep(
  handle: DevelopmentAcquisition,
  actualIterator: object,
  stepHandle: DevelopmentIteratorStep,
  actualResult: unknown,
): boolean {
  const acquisition = acquisitionRecord(handle);
  const step = iteratorSteps.get(stepHandle);

  if (
    !step ||
    step.acquisition !== acquisition ||
    step.iterator !== actualIterator ||
    acquisition.iteratorStepInFlight !== stepHandle ||
    acquisition.state !== "live" ||
    acquisition.actualResource !== actualIterator ||
    acquisitionByResource.get(actualIterator) !== handle
  )
    throw new TypeError(
      "Iterator completion requires its exact captured resource and returned step",
    );

  const done =
    actualResult && (typeof actualResult === "object" || typeof actualResult === "function")
      ? Object.getOwnPropertyDescriptor(actualResult, "done")
      : undefined;

  iteratorSteps.delete(stepHandle);
  acquisition.iteratorStepInFlight = undefined;

  if (
    !done ||
    !Object.prototype.hasOwnProperty.call(done, "value") ||
    typeof done.value !== "boolean"
  ) {
    markObservationDebt(
      acquisition.root,
      acquisition.memberships.values().next().value as MembershipRecord | undefined,
      actualResult,
      new TypeError("Native generator step lacks its own boolean completion result"),
    );
    throw new TypeError("Native generator step lacks its own boolean completion result");
  }

  if (!done.value) return false;

  acquisition.originalFailures = [];
  acquisitionByResource.delete(actualIterator);
  detachObligation(acquisition);
  finishAcquisition(acquisition);

  return true;
}

/** Observe an uncaught throw from one exact native generator step as iterator completion. */
export function completeDevelopmentIteratorCaptureAfterThrow(
  handle: DevelopmentAcquisition,
  actualIterator: object,
  stepHandle: DevelopmentIteratorStep,
  originalCause: unknown,
): void {
  const acquisition = acquisitionRecord(handle);
  const step = iteratorSteps.get(stepHandle);

  if (
    !step ||
    step.acquisition !== acquisition ||
    step.iterator !== actualIterator ||
    acquisition.iteratorStepInFlight !== stepHandle ||
    acquisition.state !== "live" ||
    acquisition.actualResource !== actualIterator ||
    acquisitionByResource.get(actualIterator) !== handle
  )
    throw new TypeError(
      "Iterator throw completion requires its exact captured resource and source call",
    );

  iteratorSteps.delete(stepHandle);
  acquisition.iteratorStepInFlight = undefined;
  acquisition.originalFailures = Object.freeze([originalCause]);
  acquisitionByResource.delete(actualIterator);
  detachObligation(acquisition);
  finishAcquisition(acquisition);
}

/** Preserve a synchronous acquisition call that threw its original failure. */
export function failDevelopmentSynchronousAcquisition(
  handle: DevelopmentAcquisition,
  originalCause: unknown,
): void {
  const acquisition = acquisitionRecord(handle);

  if (acquisition.state !== "pending")
    throw new TypeError("Synchronous acquisition failure requires its actual pending call");

  acquisition.originalFailures = Object.freeze([originalCause]);
  detachObligation(acquisition);
  finishAcquisition(acquisition);
}

/** Complete an actual synchronous work callback that returned without a retained resource. */
export function completeDevelopmentSynchronousWork(handle: DevelopmentAcquisition): void {
  const acquisition = acquisitionRecord(handle);

  if (!completedWorkKinds.has(acquisition.acquisitionKind) || acquisition.state !== "pending")
    throw new TypeError("Synchronous work completion requires its actual pending task call");

  detachObligation(acquisition);
  finishAcquisition(acquisition);
}

/** Preserve the original synchronous work failure after the actual call returned by throwing. */
export function failDevelopmentSynchronousWork(
  handle: DevelopmentAcquisition,
  originalCause: unknown,
): void {
  const acquisition = acquisitionRecord(handle);

  if (!completedWorkKinds.has(acquisition.acquisitionKind) || acquisition.state !== "pending")
    throw new TypeError("Synchronous work failure requires its actual pending task call");

  acquisition.originalFailures = Object.freeze([originalCause]);
  detachObligation(acquisition);
  finishAcquisition(acquisition);
}

/** Begin release of the exact original staged resource before invoking cleanup. */
export function beginDevelopmentResourceRelease(
  acquisitionHandle: DevelopmentAcquisition,
  actualReleaseCall: object,
): DevelopmentResourceRelease {
  const acquisition = acquisitionRecord(acquisitionHandle);

  if (!acquisition.actualResource || acquisition.state !== "live" || acquisition.releaseInFlight)
    throw new TypeError("Resource release requires one live original acquisition");

  const handle = Object.freeze({}) as DevelopmentResourceRelease;
  const obligation = attachObligation(
    acquisition.root,
    actualReleaseCall,
    acquisition.acquisitionKind,
    acquisition.origins,
    [...acquisition.memberships],
    acquisition.custodian,
  );
  const release: ReleaseRecord = {
    acquisition,
    actualCall: actualReleaseCall,
    obligation,
    observed: false,
  };

  acquisition.releaseInFlight = release;
  releases.set(handle, release);

  return handle;
}

/** Resolve a genuine resource object through its retained Runtime slot before release. */
export function beginDevelopmentResourceReleaseForResource(
  rootHandle: DevelopmentRetentionRoot,
  actualResource: object,
  actualReleaseCall: object,
): DevelopmentResourceRelease {
  const root = rootRecord(rootHandle);
  const acquisitionHandle = acquisitionByResource.get(actualResource);
  const acquisition = acquisitionHandle ? acquisitionRecord(acquisitionHandle) : undefined;

  if (
    !acquisitionHandle ||
    !acquisition ||
    acquisition.root !== root ||
    acquisition.actualResource !== actualResource
  )
    throw new TypeError("Resource release requires the exact original retained Runtime object");

  return beginDevelopmentResourceRelease(acquisitionHandle, actualReleaseCall);
}

/** Begin release obligations for the exact acquisitions owned by one Runtime slot. */
export function beginDevelopmentResourceReleaseForSlot(
  rootHandle: DevelopmentRetentionRoot,
  actualSlot: object,
  actualReleaseCall: object,
): readonly DevelopmentResourceRelease[] {
  const root = rootRecord(rootHandle);
  const retained = root.slotAcquisitions.get(actualSlot);

  if (!retained) return Object.freeze([]);

  for (const handle of retained) {
    const acquisition = acquisitionRecord(handle);

    if (!acquisition.actualResource || acquisition.state !== "live" || acquisition.releaseInFlight)
      throw new TypeError("Runtime slot release requires every exact retained resource to be live");
  }

  return Object.freeze(
    [...retained].map((handle) => beginDevelopmentResourceRelease(handle, actualReleaseCall)),
  );
}

/** Observe the actual resource-release Promise; rejection preserves its original cause and debt. */
export function observeDevelopmentResourceRelease(
  handle: DevelopmentResourceRelease,
  original: Promise<unknown>,
): void {
  const release = releaseRecord(handle);
  const acquisition = release.acquisition;

  release.obligation.actualPromise = original;

  const primaryMembership = acquisition.memberships.values().next().value as
    | MembershipRecord
    | undefined;

  observeNativePromise(
    acquisition.root,
    primaryMembership,
    original,
    () => {
      release.observed = true;
      acquisition.releaseInFlight = undefined;
      acquisition.state = "ended";
      acquisition.originalFailures = [];

      if (acquisition.actualResource && acquisitionByResource.get(acquisition.actualResource))
        acquisitionByResource.delete(acquisition.actualResource);

      detachObligation(release.obligation);
      detachObligation(acquisition);
      finishAcquisition(acquisition);
    },
    (cause) => {
      release.observed = true;
      acquisition.releaseInFlight = undefined;
      acquisition.state = "incomplete";
      acquisition.originalFailures = Object.freeze([cause]);
      release.obligation.state = "incomplete";
      release.obligation.originalFailures = Object.freeze([cause]);
      for (const membership of acquisition.memberships) membership.incomplete = true;
    },
  );
}

/** Finish a real synchronous release only after its exact removal returned successfully. */
export function completeDevelopmentSynchronousResourceRelease(
  handle: DevelopmentResourceRelease,
): void {
  const release = releaseRecord(handle);
  const acquisition = release.acquisition;

  if (release.observed || acquisition.state !== "live" || acquisition.releaseInFlight !== release)
    throw new TypeError("Synchronous release completion requires its exact live resource call");

  release.observed = true;
  acquisition.releaseInFlight = undefined;
  acquisition.state = "ended";
  acquisition.originalFailures = [];

  if (acquisition.actualResource && acquisitionByResource.get(acquisition.actualResource))
    acquisitionByResource.delete(acquisition.actualResource);

  detachObligation(release.obligation);
  detachObligation(acquisition);
  finishAcquisition(acquisition);
}

/** Preserve a real synchronous release failure and leave its physical/resource debt live. */
export function failDevelopmentSynchronousResourceRelease(
  handle: DevelopmentResourceRelease,
  originalCause: unknown,
): void {
  const release = releaseRecord(handle);
  const acquisition = release.acquisition;

  if (release.observed || acquisition.state !== "live" || acquisition.releaseInFlight !== release)
    throw new TypeError("Synchronous release failure requires its exact live resource call");

  release.observed = true;
  acquisition.releaseInFlight = undefined;
  acquisition.state = "incomplete";
  acquisition.originalFailures = Object.freeze([originalCause]);
  release.obligation.state = "incomplete";
  release.obligation.originalFailures = Object.freeze([originalCause]);

  for (const membership of acquisition.memberships) membership.incomplete = true;
}

function moveAcquisitionToSlot(
  acquisition: AcquisitionRecord,
  slot: object,
  custodian: object,
  target?: MembershipRecord,
): void {
  const previousMemberships = [...acquisition.memberships];

  for (const membership of previousMemberships) membership.obligations.delete(acquisition);

  acquisition.memberships.clear();

  if (target) {
    acquisition.memberships.add(target);
    target.obligations.add(acquisition);
  }

  acquisition.custodian = custodian;

  const { slotAcquisitions } = acquisition.root;

  if (acquisition.slot && acquisition.slot !== slot) {
    const previous = slotAcquisitions.get(acquisition.slot);

    previous?.delete(acquisition.handle);
    if (previous?.size === 0) slotAcquisitions.delete(acquisition.slot);
  }

  acquisition.slot = slot;
  const retained = slotAcquisitions.get(slot) ?? new Set<DevelopmentAcquisition>();

  retained.add(acquisition.handle);
  slotAcquisitions.set(slot, retained);

  if (acquisition.attempt) {
    acquisition.attempt.acquisitions.delete(acquisition);
    finishAttemptRetention(acquisition.attempt);
  }

  // A closed source may have been waiting on this handoff alone.
  for (const membership of previousMemberships)
    if (membership !== target) maybeIssueRetirementProof(membership.member, membership);
}

/** Transfer a real returned object to a real root slot or receiving Runtime member. */
export function transferDevelopmentAcquisition(
  acquisitionHandle: DevelopmentAcquisition,
  targetMemberHandle: DevelopmentMemberRetention,
  assetAttemptId: string,
  actualTargetSlot: object,
): void {
  const acquisition = acquisitionRecord(acquisitionHandle);
  const target = memberRecord(targetMemberHandle);
  const targetMembership = membershipFor(target, assetAttemptId);

  if (
    !acquisition.actualResource ||
    acquisition.state !== "live" ||
    acquisition.releaseInFlight ||
    acquisitionByResource.get(acquisition.actualResource) !== acquisitionHandle ||
    !actualTargetSlot ||
    !targetMembership ||
    targetMembership.gateClosed ||
    target.admissionClosed ||
    !target.actualReceiver ||
    target.root !== acquisition.root
  )
    throw new TypeError(
      "Resource transfer requires the actual returned object and receiving slot membership",
    );

  moveAcquisitionToSlot(acquisition, actualTargetSlot, target.actualReceiver, targetMembership);
}

/** Transfer one live source acquisition into its exact published document-owned slot. */
export function transferDevelopmentAcquisitionToRootSlot(
  acquisitionHandle: DevelopmentAcquisition,
  actualRootSlot: object,
): void {
  const acquisition = acquisitionRecord(acquisitionHandle);

  try {
    transferDevelopmentAcquisitionToRootSlotActual(acquisitionHandle, acquisition, actualRootSlot);
  } catch (cause) {
    const membership = acquisition.memberships.values().next().value as
      | MembershipRecord
      | undefined;

    markObservationDebt(acquisition.root, membership, actualRootSlot ?? acquisitionHandle, cause);
    throw cause;
  }
}

function transferDevelopmentAcquisitionToRootSlotActual(
  acquisitionHandle: DevelopmentAcquisition,
  acquisition: AcquisitionRecord,
  actualRootSlot: object,
): void {
  if (
    !actualRootSlot ||
    !acquisition.actualResource ||
    acquisition.state !== "live" ||
    acquisition.releaseInFlight ||
    acquisitionByResource.get(acquisition.actualResource) !== acquisitionHandle
  )
    throw new TypeError("Root-slot transfer requires the exact live original acquired resource");

  if (acquisition.custodian === acquisition.root.document && acquisition.memberships.size === 0) {
    const retained = acquisition.root.slotAcquisitions.get(actualRootSlot);

    if (acquisition.slot !== actualRootSlot || !retained?.has(acquisitionHandle))
      throw new TypeError("A root-owned acquisition cannot be transferred to a conflicting slot");

    return;
  }

  if (acquisition.attempt) {
    if (
      acquisition.custodian !== acquisition.attempt.actualAttempt ||
      acquisition.attempt.root !== acquisition.root
    )
      throw new TypeError("Attempt acquisition has a conflicting actual custodian");
  } else {
    const currentMember = acquisition.root.receivers.get(acquisition.custodian);

    if (!currentMember || currentMember.root !== acquisition.root)
      throw new TypeError("Root-slot transfer crossed the original Runtime receiver graph");
  }

  if (
    [...acquisition.memberships].some(
      (membership) =>
        membership.member.root !== acquisition.root || !membership.obligations.has(acquisition),
    )
  )
    throw new TypeError("Root-slot transfer lost its exact source membership obligation");

  moveAcquisitionToSlot(acquisition, actualRootSlot, acquisition.root.document);
}

/** Reserve exact native parent/node removal debt before the physical callout. */
export function beginDevelopmentPhysicalRemoval(
  memberHandle: DevelopmentMemberRetention,
  assetAttemptId: string,
  actualParent: Node,
  actualNode: Node,
  relatedAcquisitions: readonly DevelopmentAcquisition[] = [],
): object {
  const member = memberRecord(memberHandle);
  const membership = membershipFor(member, assetAttemptId);

  if (!membership || !actualParent || !actualNode)
    throw new TypeError(
      "Physical removal debt requires the exact actual style nodes and membership",
    );

  return beginPhysicalRemovalForMemberships(
    member.root,
    [membership],
    actualParent,
    actualNode,
    relatedAcquisitions,
  );
}

/** Reserve physical debt against the exact attempt membership before creating/removing its native node. */
export function beginDevelopmentPhysicalRemovalForAttempt(
  attemptHandle: DevelopmentAttemptRetention,
  actualParent: Node,
  actualNode: Node,
  relatedAcquisitions: readonly DevelopmentAcquisition[] = [],
): object {
  const attempt = attemptRecord(attemptHandle);

  return beginPhysicalRemovalForMemberships(
    attempt.root,
    [attempt.membership],
    actualParent,
    actualNode,
    relatedAcquisitions,
    [attempt.obligation],
  );
}

/** Reserve physical debt against each exact origin of one retained native resource. */
export function beginDevelopmentPhysicalRemovalForAcquisition(
  acquisitionHandle: DevelopmentAcquisition,
  actualParent: Node,
  actualNode: Node,
  relatedAcquisitions: readonly DevelopmentAcquisition[] = [],
): object {
  const acquisition = acquisitionRecord(acquisitionHandle);

  if (acquisition.state === "ended")
    throw new TypeError("Physical removal debt requires a live original acquisition");

  if (
    acquisition.memberships.size === 0 &&
    (acquisition.custodian !== acquisition.root.document ||
      !acquisition.slot ||
      !acquisition.root.slotAcquisitions.get(acquisition.slot)?.has(acquisitionHandle))
  )
    throw new TypeError("A root-owned physical resource requires its exact published root slot");

  return beginPhysicalRemovalForMemberships(
    acquisition.root,
    [...acquisition.memberships],
    actualParent,
    actualNode,
    [acquisitionHandle, ...relatedAcquisitions],
  );
}

function beginPhysicalRemovalForMemberships(
  root: RootRecord,
  memberships: readonly MembershipRecord[],
  actualParent: Node,
  actualNode: Node,
  relatedAcquisitions: readonly DevelopmentAcquisition[],
  relatedObligations: readonly ActualObligation[] = [],
): object {
  const acquisitionsToAttach = relatedAcquisitions.map(acquisitionRecord);

  if (
    (!memberships.length && !relatedObligations.length && !acquisitionsToAttach.length) ||
    !actualParent ||
    !actualNode
  )
    throw new TypeError("Physical removal debt requires exact source memberships and native nodes");

  if (
    memberships.some((membership) => membership.member.root !== root) ||
    relatedObligations.some(
      (obligation) => obligation.root !== root || obligation.state === "ended",
    ) ||
    acquisitionsToAttach.some(
      (acquisition) => acquisition.root !== root || acquisition.state === "ended",
    )
  )
    throw new TypeError("Physical removal debt cannot cross its actual retained resource graph");

  const token = Object.freeze({});
  const debt: PhysicalDebtRecord = {
    root,
    actualParent,
    actualNode,
    memberships: new Set(memberships),
    obligations: new Set(relatedObligations),
    ended: false,
  };

  for (const membership of memberships) membership.physicalDebt.add(debt);

  for (const obligation of relatedObligations) {
    obligation.physicalDebt.add(debt);

    for (const membership of obligation.memberships) {
      debt.memberships.add(membership);
      membership.physicalDebt.add(debt);
    }
  }

  for (const acquisition of acquisitionsToAttach) {
    debt.obligations.add(acquisition);
    acquisition.physicalDebt.add(debt);

    for (const membership of acquisition.memberships) {
      debt.memberships.add(membership);
      membership.physicalDebt.add(debt);
    }
  }

  physicalDebts.set(token, debt);
  root.physicalDebts.set(token, debt);
  root.physicalDebtRecords.add(debt);

  return token;
}

/** Clear physical debt only after successful removal of those exact native nodes. */
export function completeDevelopmentPhysicalRemoval(token: object): void {
  const debt = physicalDebts.get(token);

  if (!debt || debt.ended)
    throw new TypeError("Physical removal completion requires its actual debt token");

  debt.ended = true;
  debt.root.physicalDebtRecords.delete(debt);

  for (const membership of debt.memberships) {
    membership.physicalDebt.delete(debt);
    maybeIssueRetirementProof(membership.member, membership);
  }

  for (const obligation of debt.obligations) obligation.physicalDebt.delete(debt);

  for (const obligation of debt.obligations)
    obligation.memberships.forEach((membership) => {
      maybeIssueRetirementProof(membership.member, membership);
    });

  tryRootEnd(debt.root);
}

/** Preserve original native removal failures independently from registry or cleanup results. */
export function failDevelopmentPhysicalRemoval(token: object, originalCause: unknown): void {
  const debt = physicalDebts.get(token);

  if (!debt || debt.ended)
    throw new TypeError("Physical removal failure requires its actual debt token");

  debt.cause = originalCause;

  for (const membership of debt.memberships) membership.incomplete = true;
}

/** Add an exact unsatisfied observation fact without promoting a diagnostic into completion. */
export function recordDevelopmentObservationDebt(
  memberHandle: DevelopmentMemberRetention | undefined,
  rootHandle: DevelopmentRetentionRoot,
  assetAttemptId: string | undefined,
  actualOperation: object,
  originalCause: unknown,
): void {
  const root = rootRecord(rootHandle);
  const member = memberHandle ? memberRecord(memberHandle) : undefined;
  const membership = member && assetAttemptId ? membershipFor(member, assetAttemptId) : undefined;

  markObservationDebt(
    root,
    membership,
    actualOperation,
    originalCause,
    assetAttemptId === undefined ? member : undefined,
  );
}

/** Read one member's local state without treating an ACK as resource release. */
export function readDevelopmentMemberRetirementState(
  handle: DevelopmentMemberRetention,
  assetAttemptId: string,
): DevelopmentRetirementDelivery {
  const member = memberRecord(handle);
  const membership = membershipFor(member, assetAttemptId);
  const retirement = membership?.retirement;

  if (!membership || !retirement) return { state: "live" };

  if (retirement.state === "ready-unsent")
    return { state: "ready-unsent", proof: retirement.proof };

  const sequence = retirement.sequence;

  if (sequence === undefined) return { state: "live" };

  if (readDevelopmentControlAcknowledgedThrough(member.root.control) >= sequence)
    return { state: "acknowledged", sequence };

  return { state: "enqueued", sequence };
}

/** Consume one ready local proof into the contiguous log; a failed admission stays ready-unsent. */
export function consumeDevelopmentMemberRetirementProof(
  proof: DevelopmentMemberRetirementProof,
): number | undefined {
  const retirement = retirementProofs.get(proof);

  if (!retirement)
    throw new TypeError("Membership retirement requires the exact Runtime-issued proof");

  if (retirement.state === "enqueued") return retirement.sequence;

  const { member, membership } = retirement;

  if (
    !membership.gateClosed ||
    member.observationDebt.size ||
    membership.observationDebt.size ||
    membership.physicalDebt.size ||
    memberHasUnresolvedObligations(membership)
  )
    return undefined;

  const ownerId = member.ownerId;

  if (ownerId === undefined) return undefined;

  const sequence = appendDevelopmentControlObservation(member.root.control, {
    kind: "membership-retired",
    ownerId,
    ownerKind: member.ownerKind,
    assetAttemptId: membership.origin.assetAttemptId,
  });

  if (sequence === undefined) return undefined;

  retirement.state = "enqueued";
  retirement.sequence = sequence;
  membership.ownerRetirement = undefined;
  membership.ownerFinalTransition = undefined;

  const allEnded = [...member.memberships.values()].every(
    (current) => current.retirement?.state === "enqueued",
  );

  if (allEnded && member.admissionClosed) {
    member.ended = true;
    const receiver = member.actualReceiver;

    if (receiver) member.root.receivers.delete(receiver);

    member.actualReceiver = undefined;
  }

  tryRootEnd(member.root);

  return sequence;
}

/** Record the authentic initial mount from the actual root-mounted boundary. */
export function recordDevelopmentRootMounted(
  rootHandle: DevelopmentRetentionRoot,
  installedPublication: DevPublicationId,
  assetAttemptId: string,
): number | undefined {
  const root = rootRecord(rootHandle);

  if (root.everMounted || assetAttemptId !== root.initialAssetAttemptId || root.rootEnded)
    return undefined;

  root.everMounted = true;
  root.installedPublication = Object.freeze({ ...installedPublication });

  const sequence = appendOrRecordDebt(root, {
    kind: "root-mounted",
    installedPublication: Object.freeze({ ...installedPublication }),
    assetAttemptId,
  });

  return sequence;
}

/** Record one actual offer result at the commit/fence ordering boundary. */
export function recordDevelopmentOfferResult(
  rootHandle: DevelopmentRetentionRoot,
  offer: string,
  base: DevPublicationId,
  candidate: DevPublicationId,
  decision: "installed" | "will-not-install",
  installedPublication: DevPublicationId,
  fence?: number,
): number | undefined {
  const root = rootRecord(rootHandle);
  const actualOffer = root.offers.get(offer);

  if (
    !actualOffer ||
    !samePublication(actualOffer.base, base) ||
    !samePublication(actualOffer.candidate, candidate) ||
    (fence !== undefined &&
      (!Number.isSafeInteger(fence) ||
        fence <= 0 ||
        !actualOffer.admissionClosed ||
        actualOffer.pendingFence?.fence !== fence))
  )
    return undefined;

  if (actualOffer.result) {
    if (fence !== undefined) tryAppendDevelopmentOfferFence(root, actualOffer);
    return fence === undefined ? undefined : actualOffer.pendingFence?.sequence;
  }

  const payload = Object.freeze({
    kind: "offer-result" as const,
    offer,
    base: Object.freeze({ ...base }),
    candidate: Object.freeze({ ...candidate }),
    decision,
    installedPublication: Object.freeze({ ...installedPublication }),
  });

  actualOffer.result = payload;

  if (decision === "installed") root.installedPublication = payload.installedPublication;

  const sequence = appendOrRecordDebt(root, payload);

  if (sequence === undefined) return undefined;

  actualOffer.resultSequence = sequence;

  if (decision === "will-not-install") {
    const origin = root.origins.get(offer);

    for (const membership of origin?.memberships ?? []) {
      if (
        membership.member.ownerKind !== "compatible-controller" ||
        membership.identity.kind !== "offer"
      )
        continue;

      membership.gateClosed = true;
      maybeIssueRetirementProof(membership.member, membership);
    }
  }

  tryAppendDevelopmentOfferFence(root, actualOffer);
  tryRootEnd(root);

  return sequence;
}

export function observeDevelopmentOfferOperation(
  rootHandle: DevelopmentRetentionRoot,
  offer: string,
  base: DevPublicationId,
  candidate: DevPublicationId,
  actualController: AbortController,
  originalOperation: Promise<void>,
): void {
  const root = rootRecord(rootHandle);
  const actualOffer = root.offers.get(offer);

  if (
    !actualOffer ||
    !actualOffer.candidateBound ||
    !samePublication(actualOffer.base, base) ||
    !samePublication(actualOffer.candidate, candidate)
  ) {
    markObservationDebt(
      root,
      undefined,
      originalOperation,
      new TypeError("Offer operation lacks its exact admitted V6 offer binding"),
    );
    return;
  }

  let nativePromise = false;

  try {
    nativePromise = nativeReflectApply(nativeFunctionHasInstance, nativePromiseConstructor, [
      originalOperation,
    ]) as boolean;
  } catch (cause) {
    markObservationDebt(root, undefined, originalOperation, cause);
    return;
  }

  if (!nativePromise) {
    markObservationDebt(
      root,
      undefined,
      originalOperation,
      new TypeError("Offer operation must be its original native Promise"),
    );
    return;
  }

  if (actualOffer.originalOperation) {
    if (
      actualOffer.originalOperation === originalOperation &&
      actualOffer.actualController === actualController
    )
      return;

    markObservationDebt(
      root,
      undefined,
      originalOperation,
      new TypeError("Offer operation or controller conflicts with its retained original"),
    );
    return;
  }

  if (actualOffer.actualController && actualOffer.actualController !== actualController) {
    markObservationDebt(
      root,
      undefined,
      originalOperation,
      new TypeError("Offer controller conflicts with its retained original"),
    );
    return;
  }

  actualOffer.actualController ??= actualController;
  actualOffer.originalOperation = originalOperation;

  observeNativePromise(
    root,
    undefined,
    originalOperation,
    () => {
      actualOffer.operationObserved = true;
      actualOffer.operationOutcome = { state: "fulfilled" };
      tryAppendDevelopmentOfferFence(root, actualOffer);
      tryRootEnd(root);
    },
    (reason) => {
      actualOffer.operationObserved = true;
      actualOffer.operationOutcome = { state: "rejected", reason };
      tryAppendDevelopmentOfferFence(root, actualOffer);
      tryRootEnd(root);
    },
  );
}

export function revokeDevelopmentOffer(
  rootHandle: DevelopmentRetentionRoot,
  offer: string,
  base: DevPublicationId,
  candidate: DevPublicationId,
  fence: number,
  reason: unknown,
  actualCurrentController?: AbortController,
): void {
  const root = rootRecord(rootHandle);

  if (!offer || !Number.isSafeInteger(fence) || fence <= 0) {
    markObservationDebt(
      root,
      undefined,
      offer,
      new TypeError("Offer revoke requires its exact positive V6 fence"),
    );
    return;
  }

  let actualOffer = root.offers.get(offer);

  if (
    actualOffer &&
    (!samePublication(actualOffer.base, base) || !samePublication(actualOffer.candidate, candidate))
  ) {
    markObservationDebt(
      root,
      undefined,
      actualOffer,
      new TypeError("Offer revoke conflicts with its retained publication tuple"),
    );
    return;
  }

  if (!actualOffer) {
    if (root.rootEnded) return;

    actualOffer = {
      offer,
      base: Object.freeze({ ...base }),
      candidate: Object.freeze({ ...candidate }),
      candidateBound: false,
      admissionClosed: true,
      actualNativeAttemptStarted: false,
      operationObserved: false,
    };
    root.offers.set(offer, actualOffer);
  } else {
    actualOffer.admissionClosed = true;
  }

  if (actualOffer.pendingFence && actualOffer.pendingFence.fence !== fence) {
    markObservationDebt(
      root,
      undefined,
      actualOffer,
      new TypeError("Offer already retains a different permanent revoke fence"),
    );
    return;
  }

  if (!actualOffer.pendingFence) actualOffer.pendingFence = { fence, appendAttempted: false };

  let controllerConflict = false;

  if (
    actualCurrentController &&
    actualOffer.actualController &&
    actualOffer.actualController !== actualCurrentController
  ) {
    controllerConflict = true;
    markObservationDebt(
      root,
      undefined,
      actualOffer,
      new TypeError("Current revoke controller conflicts with the retained offer controller"),
    );
  } else if (actualCurrentController) {
    actualOffer.actualController ??= actualCurrentController;
  }

  if (!controllerConflict && actualOffer.actualController?.signal.aborted === false) {
    try {
      actualOffer.actualController.abort(reason);
    } catch (cause) {
      markObservationDebt(root, undefined, actualOffer, cause);
    }
  }

  if (
    !actualOffer.result &&
    !actualOffer.actualNativeAttemptStarted &&
    !actualOffer.originalOperation &&
    !actualOffer.actualController
  ) {
    const installedPublication = root.installedPublication;

    if (
      !controllerConflict &&
      root.everMounted &&
      installedPublication &&
      samePublication(installedPublication, base) &&
      !hasUnresolvedOfferThatMayChangePublication(root, actualOffer)
    ) {
      recordDevelopmentOfferResult(
        rootHandle,
        offer,
        base,
        candidate,
        "will-not-install",
        installedPublication,
      );
    } else {
      markObservationDebt(
        root,
        undefined,
        actualOffer,
        new TypeError("An unstarted offer lacks an uncontested actual installed-publication fact"),
      );
    }
  }

  tryAppendDevelopmentOfferFence(root, actualOffer);
  tryRootEnd(root);
}

function retainRootDisposalFailure(root: RootRecord, actual: unknown, cause: unknown): void {
  root.lifecycleIncomplete = true;
  root.lifecycleFailures = Object.freeze([...root.lifecycleFailures, cause]);
  root.rootObservationDebt.add(Object.freeze({ actual, cause }));
}

/** Bind the real wrapper operation before its first alias, admission gate, or cleanup callback. */
export function beginDevelopmentRootDisposal(
  rootHandle: DevelopmentRetentionRoot,
  actualOperation: object,
  actualCachedJoin: Promise<void>,
  actualOwner: object,
  actualApplication: object,
  actualDisconnect: Function,
): DevelopmentRootDisposal {
  const root = rootRecord(rootHandle);

  const nativePromise = nativeReflectApply(nativeFunctionHasInstance, nativePromiseConstructor, [
    actualCachedJoin,
  ]) as boolean;

  const ownerMember = retainedRootOwner(root, actualOwner);

  if (
    !nativePromise ||
    (typeof actualOperation !== "object" && typeof actualOperation !== "function") ||
    actualOperation === null ||
    (typeof actualOwner !== "object" && typeof actualOwner !== "function") ||
    actualOwner === null ||
    !ownerMember ||
    ownerMember.ownerKind !== "owner" ||
    (typeof actualApplication !== "object" && typeof actualApplication !== "function") ||
    actualApplication === null ||
    typeof actualDisconnect !== "function" ||
    root.applicationDisposal
  ) {
    const cause = new TypeError("Development root disposal requires its one actual native issuer");

    throw cause;
  }

  const handle = Object.freeze({}) as DevelopmentRootDisposal;
  const obligation = attachObligation(root, actualOperation, "owner-cleanup", [], [], actualOwner);

  obligation.actualPromise = actualCachedJoin;
  const disposal: RootDisposalRecord = {
    handle,
    root,
    operation: actualOperation,
    cachedJoin: actualCachedJoin,
    owner: actualOwner,
    application: actualApplication,
    disconnect: actualDisconnect,
    obligation,
    finalTransitionRecorded: false,
    settlementObserved: false,
  };

  root.applicationDisposal = disposal;
  rootDisposals.set(handle, disposal);

  return handle;
}

/** Preserve a failed start binding as root debt without replacing the wrapper's outcome. */
export function recordDevelopmentRootDisposalStartFailure(
  rootHandle: DevelopmentRetentionRoot,
  actualOperation: object,
  actualCachedJoin: Promise<unknown>,
  cause: unknown,
): void {
  const root = rootRecord(rootHandle);

  retainRootDisposalFailure(root, actualOperation ?? actualCachedJoin, cause);
}

/** Record whether source admission actually closed before any disposal callback ran. */
export function recordDevelopmentRootAdmissionOutcome(
  handle: DevelopmentRootDisposal,
  outcome: { readonly state: "closed" } | { readonly state: "failed"; readonly cause: unknown },
): void {
  const disposal = rootDisposalRecord(handle);

  if (disposal.admissionOutcome)
    throw new TypeError("Root disposal admission outcome is already recorded");

  if (outcome.state === "closed" && disposal.root.admissionClosed) {
    disposal.admissionOutcome = "closed";
    return;
  }

  disposal.admissionOutcome = "failed";
  retainRootDisposalFailure(
    disposal.root,
    disposal.operation,
    outcome.state === "failed" ? outcome.cause : new TypeError("Root admission remained open"),
  );
}

/** Record the actual disconnect call independently from Owner cleanup diagnostics. */
export function recordDevelopmentRootDisconnectOutcome(
  handle: DevelopmentRootDisposal,
  actualDisconnect: Function,
  outcome: { readonly state: "returned" } | { readonly state: "threw"; readonly cause: unknown },
): void {
  const disposal = rootDisposalRecord(handle);

  if (actualDisconnect !== disposal.disconnect || disposal.disconnectOutcome)
    throw new TypeError("Root disposal disconnect outcome requires its one original callback");

  disposal.disconnectOutcome = outcome.state;

  if (outcome.state === "threw")
    retainRootDisposalFailure(disposal.root, actualDisconnect, outcome.cause);
}

/** Bind the exact original application Promise that the wrapper's allSettled will join. */
export function recordDevelopmentRootApplicationJoin(
  handle: DevelopmentRootDisposal,
  actualApplication: object,
  actualApplicationJoin: Promise<void>,
): void {
  const disposal = rootDisposalRecord(handle);

  if (
    actualApplication !== disposal.application ||
    disposal.applicationJoin ||
    disposal.applicationOutcome
  )
    throw new TypeError("Root disposal application join requires its one original call");

  disposal.applicationJoin = actualApplicationJoin;
}

/** Record an actual synchronous application.dispose throw that produced no join. */
export function recordDevelopmentRootApplicationNoJoin(
  handle: DevelopmentRootDisposal,
  actualApplication: object,
  cause: unknown,
): void {
  const disposal = rootDisposalRecord(handle);

  if (
    actualApplication !== disposal.application ||
    disposal.applicationJoin ||
    disposal.applicationOutcome
  )
    throw new TypeError("Root disposal no-join outcome requires its original application");

  disposal.applicationOutcome = "no-join";
  disposal.applicationFailure = cause;
  retainRootDisposalFailure(disposal.root, actualApplication, cause);
}

/** Record the exact result that allSettled observed for the original application join. */
export function recordDevelopmentRootApplicationSettlement(
  handle: DevelopmentRootDisposal,
  actualApplication: object,
  actualApplicationJoin: Promise<void>,
  outcome:
    | { readonly state: "fulfilled" }
    | { readonly state: "rejected"; readonly cause: unknown },
): void {
  const disposal = rootDisposalRecord(handle);

  if (
    actualApplication !== disposal.application ||
    actualApplicationJoin !== disposal.applicationJoin ||
    disposal.applicationOutcome
  )
    throw new TypeError("Root disposal application settlement requires its exact joined Promise");

  disposal.applicationOutcome = outcome.state;

  if (outcome.state === "rejected") disposal.applicationFailure = outcome.cause;
}

/** Record wrapper outcome before invoking the cached Promise's original resolver. */
export function recordDevelopmentRootDisposalFinalTransition(
  handle: DevelopmentRootDisposal,
  actualOwner: object,
  outcome:
    | { readonly state: "fulfilled" }
    | { readonly state: "rejected"; readonly cause: unknown },
  finalInstalledPublication: DevPublicationId | null | undefined,
  ownerDisposition: DevelopmentOwnerCleanupDisposition | undefined,
): void {
  const disposal = rootDisposalRecord(handle);
  const root = disposal.root;

  if (
    actualOwner !== disposal.owner ||
    disposal.finalTransitionRecorded ||
    !disposal.admissionOutcome ||
    !disposal.disconnectOutcome ||
    !disposal.applicationOutcome
  ) {
    throw new TypeError("Root disposal final transition requires its original completed outcomes");
  }

  disposal.wrapperOutcome = outcome.state;
  disposal.wrapperFailure = outcome.state === "rejected" ? outcome.cause : undefined;
  disposal.finalInstalledPublication =
    finalInstalledPublication === undefined
      ? undefined
      : finalInstalledPublication === null
        ? null
        : Object.freeze({ ...finalInstalledPublication });
  disposal.ownerDisposition = ownerDisposition?.state;
  disposal.finalTransitionRecorded = true;

  if (
    disposal.admissionOutcome !== "closed" ||
    disposal.disconnectOutcome !== "returned" ||
    disposal.applicationOutcome === "no-join" ||
    ownerDisposition?.state !== "settled" ||
    finalInstalledPublication === undefined
  ) {
    retainRootDisposalFailure(
      root,
      disposal.operation,
      ownerDisposition?.state === "settled"
        ? new TypeError("Root disposal ended with unresolved source lifecycle work")
        : new TypeError("Root disposal has no settled authenticated Owner disposition"),
    );
  }

  if (outcome.state === "rejected")
    root.lifecycleFailures = Object.freeze([...root.lifecycleFailures, outcome.cause]);

  if (disposal.applicationOutcome === "rejected" && disposal.applicationFailure !== undefined)
    root.lifecycleFailures = Object.freeze([
      ...root.lifecycleFailures,
      disposal.applicationFailure,
    ]);
}

/** Preserve a retention reader or hook failure without changing the public join. */
export function recordDevelopmentRootDisposalObservationFailure(
  handle: DevelopmentRootDisposal,
  actual: unknown,
  cause: unknown,
): void {
  const disposal = rootDisposalRecord(handle);

  retainRootDisposalFailure(disposal.root, actual, cause);
}

/** Witness settlement only after the original native resolver has been invoked. */
export function observeDevelopmentRootDisposalSettlement(handle: DevelopmentRootDisposal): void {
  const disposal = rootDisposalRecord(handle);
  const root = disposal.root;

  if (
    !disposal.finalTransitionRecorded ||
    disposal.settlementObserved ||
    disposal.wrapperOutcome === undefined
  )
    throw new TypeError("Root disposal settlement requires its one original resolver transition");

  disposal.settlementObserved = true;
  root.lifecycleObserved = true;
  root.installedPublication = root.everMounted
    ? (disposal.finalInstalledPublication ?? null)
    : null;
  detachObligation(disposal.obligation);
  tryRootEnd(root);
}

/** Bind one managed core invocation before its startup resources can be created. */
export function createDevelopmentRootStartupLifecycle(
  rootHandle: DevelopmentRetentionRoot,
  actualCoreOperation: object,
  actualCloseAdmissions: Function,
  actualDisconnect: Function,
  actualControlSession: DevelopmentControlSession,
): DevelopmentRootStartupLifecycle {
  const root = rootRecord(rootHandle);

  if (
    (typeof actualCoreOperation !== "object" && typeof actualCoreOperation !== "function") ||
    actualCoreOperation === null ||
    typeof actualCloseAdmissions !== "function" ||
    typeof actualDisconnect !== "function" ||
    actualControlSession !== root.control ||
    root.startupLifecycle ||
    root.lifecycleObserved
  ) {
    const cause = new TypeError(
      "Development startup lifecycle requires its one actual core operation",
    );

    retainRootDisposalFailure(root, actualCoreOperation, cause);
    throw cause;
  }

  const handle = Object.freeze({}) as DevelopmentRootStartupLifecycle;
  const record: RootStartupLifecycleRecord = {
    handle,
    root,
    operation: actualCoreOperation,
    closeAdmissions: actualCloseAdmissions,
    disconnect: actualDisconnect,
    control: actualControlSession,
    resources: {
      navigation: { state: "not-attempted" },
      router: { state: "not-attempted" },
      history: { state: "not-attempted" },
      connection: { state: "not-attempted" },
    },
    owner: { state: "not-attempted" },
    coreEntry: "not-entered",
    originalFailureRecorded: false,
    state: "active",
  };

  root.startupLifecycle = record;
  rootStartupLifecycles.set(handle, record);

  return handle;
}

/** Mark the exact core call only when its real application invocation begins. */
export function recordDevelopmentRootStartupCoreEntered(
  handle: DevelopmentRootStartupLifecycle,
  actualCoreOperation: object,
): void {
  const record = rootStartupLifecycleRecord(handle);

  if (
    record.state !== "active" ||
    record.operation !== actualCoreOperation ||
    record.coreEntry !== "not-entered" ||
    record.originalFailureRecorded ||
    record.corePromise
  ) {
    const cause = new TypeError(
      "Development startup core entry requires its original unstarted call",
    );

    retainRootDisposalFailure(record.root, actualCoreOperation, cause);
    throw cause;
  }

  record.coreEntry = "entered";
}

/** Record an actual pre-core failure without inventing a core Promise or Owner. */
export function recordDevelopmentRootStartupNeverEntered(
  handle: DevelopmentRootStartupLifecycle,
  actualCoreOperation: object,
  originalFailure: unknown,
): void {
  const record = rootStartupLifecycleRecord(handle);

  if (
    record.state !== "active" ||
    record.operation !== actualCoreOperation ||
    record.coreEntry !== "not-entered" ||
    record.corePromise ||
    record.originalFailureRecorded ||
    record.owner.state !== "not-attempted"
  ) {
    const cause = new TypeError(
      "Development startup never-entered state requires its original pre-core failure",
    );

    retainRootDisposalFailure(record.root, actualCoreOperation, cause);
    throw cause;
  }

  record.coreEntry = "never-entered";
  record.originalFailureRecorded = true;
  record.originalFailure = originalFailure;
}

/** Finish local pre-core cleanup while preserving any undelivered root-end debt. */
export function observeDevelopmentRootStartupNeverEntered(
  handle: DevelopmentRootStartupLifecycle,
  actualCoreOperation: object,
  actualControlSession: DevelopmentControlSession,
): void {
  const record = rootStartupLifecycleRecord(handle);
  const root = record.root;

  const controlState =
    actualControlSession === record.control
      ? readDevelopmentControlSessionState(actualControlSession)
      : undefined;

  if (
    record.state !== "active" ||
    record.operation !== actualCoreOperation ||
    record.coreEntry !== "never-entered" ||
    record.corePromise ||
    record.control !== actualControlSession ||
    !startupCleanupIsComplete(record) ||
    !controlState ||
    controlState.state === "sender-ended" ||
    controlState.state === "document-ended" ||
    root.lifecycleObserved
  ) {
    root.lifecycleIncomplete = true;
    root.rootObservationDebt.add(
      Object.freeze({
        actual: actualCoreOperation,
        cause: new Error(
          "Pre-core lifecycle observation requires its live original control session and released startup resources",
        ),
      }),
    );
    return;
  }

  root.lifecycleObserved = true;
  root.installedPublication = null;
  tryRootEnd(root);
}

/** Join the exact sender shutdown after the local pre-core root-end attempt. */
export function finishDevelopmentRootStartupNeverEntered(
  handle: DevelopmentRootStartupLifecycle,
  actualCoreOperation: object,
  actualControlSession: DevelopmentControlSession,
): void {
  const record = rootStartupLifecycleRecord(handle);
  const root = record.root;
  const controlState =
    actualControlSession === record.control
      ? readDevelopmentControlSessionState(actualControlSession)
      : undefined;

  if (
    record.state !== "active" ||
    record.operation !== actualCoreOperation ||
    record.coreEntry !== "never-entered" ||
    record.corePromise ||
    record.control !== actualControlSession ||
    !root.lifecycleObserved ||
    !controlState ||
    (controlState.state !== "sender-ended" && controlState.state !== "document-ended") ||
    controlState.pagehideAttached ||
    controlState.pendingOperations !== 0
  ) {
    root.lifecycleIncomplete = true;
    root.rootObservationDebt.add(
      Object.freeze({
        actual: actualCoreOperation,
        cause: new Error(
          "Pre-core sender shutdown retains a listener, native operation, or observation debt",
        ),
      }),
    );
    retainedRootEndDebts.add(root);
    record.state = "failed";
    return;
  }

  record.state = "failed";

  if (
    root.rootEndProof !== "enqueued" ||
    root.rootEndSequence === undefined ||
    readDevelopmentControlAcknowledgedThrough(actualControlSession) < root.rootEndSequence
  ) {
    root.rootObservationDebt.add(
      Object.freeze({
        actual: actualControlSession,
        cause: new Error(
          "Pre-core root-ended observation remains unsent or unacknowledged after sender shutdown",
        ),
      }),
    );
    retainedRootEndDebts.add(root);
  } else if (root.startupLifecycle === record) {
    root.startupLifecycle = undefined;
  }
}

/** Bind the actual native Promise returned by this exact core invocation. */
export function bindDevelopmentRootStartupLifecyclePromise(
  handle: DevelopmentRootStartupLifecycle,
  actualCorePromise: Promise<unknown>,
): void {
  const record = rootStartupLifecycleRecord(handle);

  let nativePromise = false;

  try {
    nativePromise = nativeReflectApply(nativeFunctionHasInstance, nativePromiseConstructor, [
      actualCorePromise,
    ]) as boolean;
  } catch (cause) {
    retainRootDisposalFailure(record.root, actualCorePromise, cause);
    return;
  }

  if (
    record.state !== "active" ||
    record.coreEntry !== "entered" ||
    record.corePromise ||
    !nativePromise
  ) {
    retainRootDisposalFailure(
      record.root,
      actualCorePromise,
      new TypeError("Development startup Promise does not match its actual core invocation"),
    );
    return;
  }

  record.corePromise = actualCorePromise;
}

/** Retain the original startup diagnostic before the core issuer begins cleanup. */
export function recordDevelopmentRootStartupFailure(
  handle: DevelopmentRootStartupLifecycle,
  originalFailure: unknown,
): void {
  const record = rootStartupLifecycleRecord(handle);

  if (record.state !== "active" || record.originalFailureRecorded) {
    retainRootDisposalFailure(record.root, record.operation, originalFailure);
    return;
  }

  record.originalFailureRecorded = true;
  record.originalFailure = originalFailure;
}

/** Record the result of the exact admission-close call issued for this startup. */
export function recordDevelopmentRootStartupAdmissionOutcome(
  handle: DevelopmentRootStartupLifecycle,
  actualCloseAdmissions: Function,
  outcome: DevelopmentStartupCleanupAttempt,
): void {
  const record = rootStartupLifecycleRecord(handle);

  if (
    record.state !== "active" ||
    record.closeAdmissions !== actualCloseAdmissions ||
    record.admissionOutcome
  ) {
    retainRootDisposalFailure(
      record.root,
      actualCloseAdmissions,
      new TypeError("Startup admission closure requires its original application call"),
    );
    return;
  }

  record.admissionOutcome = outcome;

  if (outcome.state === "threw")
    retainRootDisposalFailure(record.root, actualCloseAdmissions, outcome.cause);
  else if (!record.root.admissionClosed)
    retainRootDisposalFailure(
      record.root,
      actualCloseAdmissions,
      new TypeError("Startup admission closure returned before root admission closed"),
    );
}

/** Record the result of the exact application disconnect call issued for this startup. */
export function recordDevelopmentRootStartupDisconnectOutcome(
  handle: DevelopmentRootStartupLifecycle,
  actualDisconnect: Function,
  outcome: DevelopmentStartupCleanupAttempt,
): void {
  const record = rootStartupLifecycleRecord(handle);

  if (
    record.state !== "active" ||
    record.disconnect !== actualDisconnect ||
    record.disconnectOutcome
  ) {
    retainRootDisposalFailure(
      record.root,
      actualDisconnect,
      new TypeError("Startup disconnect requires its original application call"),
    );
    return;
  }

  record.disconnectOutcome = outcome;

  if (outcome.state === "threw")
    retainRootDisposalFailure(record.root, actualDisconnect, outcome.cause);
}

/** Record one actual navigation, router, or history resource creation. */
export function recordDevelopmentRootStartupResourceCreated(
  handle: DevelopmentRootStartupLifecycle,
  kind: DevelopmentStartupResourceKind,
  actualResource: object,
): void {
  const record = rootStartupLifecycleRecord(handle);
  const resource = record.resources[kind];

  if (
    record.state !== "active" ||
    resource.state !== "not-attempted" ||
    (typeof actualResource !== "object" && typeof actualResource !== "function") ||
    actualResource === null
  ) {
    retainRootDisposalFailure(
      record.root,
      actualResource,
      new TypeError("Development startup resource creation was repeated or unauthentic"),
    );
    return;
  }

  resource.state = "created";
  resource.actual = actualResource;
}

/** Preserve a resource-constructor throw, which may have followed partial acquisition. */
export function recordDevelopmentRootStartupResourceCreationFailure(
  handle: DevelopmentRootStartupLifecycle,
  kind: DevelopmentStartupResourceKind,
  cause: unknown,
): void {
  const record = rootStartupLifecycleRecord(handle);
  const resource = record.resources[kind];

  if (record.state !== "active" || resource.state !== "not-attempted") {
    retainRootDisposalFailure(record.root, record.operation, cause);
    return;
  }

  resource.state = "creation-failed";
  resource.cause = cause;
}

/** Record the exact cleanup call for a previously returned resource. */
export function recordDevelopmentRootStartupResourceRelease(
  handle: DevelopmentRootStartupLifecycle,
  kind: DevelopmentStartupResourceKind,
  actualResource: object,
  outcome: DevelopmentStartupCleanupAttempt,
): void {
  const record = rootStartupLifecycleRecord(handle);
  const resource = record.resources[kind];

  if (
    record.state !== "active" ||
    resource.state !== "created" ||
    resource.actual !== actualResource
  ) {
    retainRootDisposalFailure(
      record.root,
      actualResource,
      new TypeError("Development startup release requires its original resource"),
    );
    return;
  }

  resource.state = outcome.state === "returned" ? "released" : "release-failed";
  if (outcome.state === "threw") resource.cause = outcome.cause;
}

/** Record the actual Runtime root Owner returned by createRuntimeRoot. */
export function recordDevelopmentRootStartupOwnerCreated(
  handle: DevelopmentRootStartupLifecycle,
  actualOwner: object,
): void {
  const record = rootStartupLifecycleRecord(handle);

  if (
    record.state !== "active" ||
    record.owner.state !== "not-attempted" ||
    (typeof actualOwner !== "object" && typeof actualOwner !== "function") ||
    actualOwner === null
  ) {
    retainRootDisposalFailure(
      record.root,
      actualOwner,
      new TypeError("Development startup Owner creation was repeated or unauthentic"),
    );
    return;
  }

  record.owner.state = "created";
  record.owner.actualOwner = actualOwner;
}

/** Preserve a createRuntimeRoot throw separately from a never-attempted Owner. */
export function recordDevelopmentRootStartupOwnerCreationFailure(
  handle: DevelopmentRootStartupLifecycle,
  cause: unknown,
): void {
  const record = rootStartupLifecycleRecord(handle);

  if (record.state !== "active" || record.owner.state !== "not-attempted") {
    retainRootDisposalFailure(record.root, record.operation, cause);
    return;
  }

  record.owner.state = "creation-failed";
  record.owner.creationFailure = cause;
}

/** Record the synchronous Owner cleanup call independently from its actual Promise. */
export function recordDevelopmentRootStartupOwnerSyncDisposal(
  handle: DevelopmentRootStartupLifecycle,
  actualOwner: object,
  outcome: DevelopmentStartupCleanupAttempt,
): void {
  const record = rootStartupLifecycleRecord(handle);

  if (
    record.state !== "active" ||
    record.owner.state !== "created" ||
    record.owner.actualOwner !== actualOwner ||
    record.owner.synchronousDisposal
  ) {
    retainRootDisposalFailure(
      record.root,
      actualOwner,
      new TypeError("Development startup synchronous Owner cleanup requires its original Owner"),
    );
    return;
  }

  record.owner.synchronousDisposal = outcome;
}

/** Bind the original Owner cleanup Promise before the startup issuer awaits it. */
export function recordDevelopmentRootStartupOwnerJoin(
  handle: DevelopmentRootStartupLifecycle,
  actualOwner: object,
  actualJoin: Promise<void>,
): void {
  const record = rootStartupLifecycleRecord(handle);
  let nativePromise = false;

  try {
    nativePromise = nativeReflectApply(nativeFunctionHasInstance, nativePromiseConstructor, [
      actualJoin,
    ]) as boolean;
  } catch (cause) {
    retainRootDisposalFailure(record.root, actualJoin, cause);
    return;
  }

  if (
    record.state !== "active" ||
    record.owner.state !== "created" ||
    record.owner.actualOwner !== actualOwner ||
    record.owner.actualJoin ||
    !nativePromise
  ) {
    retainRootDisposalFailure(
      record.root,
      actualJoin,
      new TypeError("Development startup Owner join requires its one original native Promise"),
    );
    return;
  }

  record.owner.actualJoin = actualJoin;
}

/** Record an exact awaited Owner join outcome and its authenticated cleanup disposition. */
export function recordDevelopmentRootStartupOwnerJoinSettlement(
  handle: DevelopmentRootStartupLifecycle,
  actualOwner: object,
  actualJoin: Promise<void>,
  outcome:
    | { readonly state: "fulfilled" }
    | { readonly state: "rejected"; readonly cause: unknown },
  disposition: DevelopmentOwnerCleanupDisposition | undefined,
): void {
  const record = rootStartupLifecycleRecord(handle);

  if (
    record.state !== "active" ||
    record.owner.state !== "created" ||
    record.owner.actualOwner !== actualOwner ||
    record.owner.actualJoin !== actualJoin ||
    record.owner.joinOutcome
  ) {
    retainRootDisposalFailure(
      record.root,
      actualJoin,
      new TypeError("Development startup Owner settlement requires its exact cached Promise"),
    );
    return;
  }

  record.owner.joinOutcome = outcome.state;
  if (outcome.state === "rejected") record.owner.joinFailure = outcome.cause;
  record.owner.disposition = disposition;
}

/** Record a synchronous Owner.dispose throw that produced no cached join. */
export function recordDevelopmentRootStartupOwnerNoJoin(
  handle: DevelopmentRootStartupLifecycle,
  actualOwner: object,
  cause: unknown,
  disposition: DevelopmentOwnerCleanupDisposition | undefined,
): void {
  const record = rootStartupLifecycleRecord(handle);

  if (
    record.state !== "active" ||
    record.owner.state !== "created" ||
    record.owner.actualOwner !== actualOwner ||
    record.owner.actualJoin ||
    record.owner.joinOutcome
  ) {
    retainRootDisposalFailure(
      record.root,
      actualOwner,
      new TypeError("Development startup no-join outcome requires its original Owner"),
    );
    return;
  }

  record.owner.joinOutcome = "no-join";
  record.owner.joinFailure = cause;
  record.owner.disposition = disposition;
}

/** Complete a successful core start without retaining its temporary issuer record. */
export function recordDevelopmentRootStartupSucceeded(
  handle: DevelopmentRootStartupLifecycle,
  actualCorePromise: Promise<unknown>,
): void {
  const record = rootStartupLifecycleRecord(handle);

  if (
    record.state !== "active" ||
    record.coreEntry !== "entered" ||
    record.corePromise !== actualCorePromise
  ) {
    retainRootDisposalFailure(
      record.root,
      actualCorePromise,
      new TypeError("Development startup success requires its original core Promise"),
    );
    return;
  }

  if (
    record.originalFailureRecorded ||
    record.admissionOutcome ||
    record.disconnectOutcome ||
    record.owner.state !== "created" ||
    Object.entries(record.resources).some(([kind, resource]) =>
      kind === "connection"
        ? resource.state !== "created" && resource.state !== "released"
        : resource.state !== "created",
    )
  )
    retainRootDisposalFailure(
      record.root,
      actualCorePromise,
      new TypeError("Development startup completed without its actual resource and Owner bindings"),
    );

  record.state = "succeeded";

  if (record.root.startupLifecycle === record) record.root.startupLifecycle = undefined;
}

function startupCleanupIsComplete(record: RootStartupLifecycleRecord): boolean {
  if (
    !record.originalFailureRecorded ||
    record.admissionOutcome?.state !== "returned" ||
    !record.root.admissionClosed ||
    record.disconnectOutcome?.state !== "returned"
  )
    return false;

  if (
    Object.values(record.resources).some(
      (resource) => resource.state !== "not-attempted" && resource.state !== "released",
    )
  )
    return false;

  if (record.owner.state === "not-attempted") return true;

  return (
    record.owner.state === "created" &&
    record.owner.synchronousDisposal !== undefined &&
    record.owner.actualJoin !== undefined &&
    (record.owner.joinOutcome === "fulfilled" || record.owner.joinOutcome === "rejected") &&
    record.owner.disposition?.state === "settled"
  );
}

/** Close root acquisitions, then observe the actual cached lifecycle Promise after finalization. */
export function closeDevelopmentRootAdmissions(rootHandle: DevelopmentRetentionRoot): void {
  const root = rootRecord(rootHandle);

  if (root.rootEnded) return;

  root.admissionClosed = true;
  closeDevelopmentControlProducerAdmission(root.control);

  for (const member of root.membersById.values()) member.admissionClosed = true;
}

/** Observe the original root lifecycle join; its finalizer alone does not end source authority. */
export function observeDevelopmentRootLifecycle(
  rootHandle: DevelopmentRetentionRoot,
  startupHandle: DevelopmentRootStartupLifecycle,
  actualCachedLifecycle: Promise<unknown>,
  finalInstalledPublication: DevPublicationId | null,
): void {
  const root = rootRecord(rootHandle);
  const startup = rootStartupLifecycleRecord(startupHandle);

  if (
    startup.root !== root ||
    startup.state !== "active" ||
    startup.coreEntry !== "entered" ||
    startup.corePromise !== actualCachedLifecycle ||
    !startup.originalFailureRecorded ||
    !root.admissionClosed ||
    root.lifecycleObserved
  ) {
    retainRootDisposalFailure(
      root,
      actualCachedLifecycle,
      new TypeError("Root lifecycle observation requires its actual failed core invocation"),
    );
    return;
  }

  const obligation = attachObligation(
    root,
    actualCachedLifecycle,
    "owner-cleanup",
    [],
    [],
    root.document,
  );

  obligation.actualPromise = actualCachedLifecycle;

  observeNativePromise(
    root,
    undefined,
    actualCachedLifecycle,
    () => {
      startup.state = "failed";
      root.lifecycleObserved = true;
      root.lifecycleIncomplete = true;
      root.lifecycleFailures = Object.freeze([
        ...root.lifecycleFailures,
        new TypeError("Failed development startup core unexpectedly fulfilled"),
      ]);
      root.installedPublication = root.everMounted ? finalInstalledPublication : null;
      root.rootObservationDebt.add(
        Object.freeze({ actual: actualCachedLifecycle, cause: startup.operation }),
      );
      detachObligation(obligation);
      tryRootEnd(root);
    },
    (cause) => {
      startup.state = "failed";
      root.lifecycleObserved = true;
      const diagnostics: unknown[] = [...root.lifecycleFailures];

      if (startup.originalFailureRecorded) diagnostics.push(startup.originalFailure);
      diagnostics.push(cause);

      for (const resource of Object.values(startup.resources))
        if (resource.state === "creation-failed" || resource.state === "release-failed")
          diagnostics.push(resource.cause);

      if (startup.owner.synchronousDisposal?.state === "threw")
        diagnostics.push(startup.owner.synchronousDisposal.cause);

      if (startup.owner.joinOutcome === "rejected" || startup.owner.joinOutcome === "no-join")
        diagnostics.push(startup.owner.joinFailure);

      if (startup.admissionOutcome?.state === "threw")
        diagnostics.push(startup.admissionOutcome.cause);

      if (startup.disconnectOutcome?.state === "threw")
        diagnostics.push(startup.disconnectOutcome.cause);

      root.lifecycleFailures = Object.freeze(diagnostics);
      root.installedPublication = root.everMounted ? finalInstalledPublication : null;

      if (!startupCleanupIsComplete(startup)) {
        root.lifecycleIncomplete = true;
        root.rootObservationDebt.add(
          Object.freeze({
            actual: actualCachedLifecycle,
            cause: new Error(
              "Development startup cleanup retains an unobserved or unreleased resource",
            ),
          }),
        );
      } else if (root.startupLifecycle === startup) root.startupLifecycle = undefined;

      detachObligation(obligation);
      tryRootEnd(root);
    },
  );
}
